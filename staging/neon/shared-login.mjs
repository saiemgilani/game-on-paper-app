// Disposable two-database rehearsal. The caller supplies authenticated
// clients, never connection strings or arbitrary database/role names.
import assert from 'node:assert/strict'
import { checkWriter } from './private-latency.mjs'

const budgets = new Map([['gop_worker11', 3], ['gop_billing11', 2]])

export async function checkSharedLogin(client, role, probeSibling) {
  assert.ok(budgets.has(role), 'Unknown runtime role')
  await checkWriter(client, role)
  const { rows } = await client.query(
    `select r.rolconnlimit as slots, d.datconnlimit as ceiling,
       has_database_privilege(current_user, $1, 'connect,create,temporary') as sibling,
       has_database_privilege(current_user, current_database(), 'create,temporary') as ddl,
       exists (select from pg_namespace n
         where has_schema_privilege(current_user, n.oid, 'create')) as schema_create,
       exists (select from pg_roles p where p.rolname <> current_user
         and pg_has_role(current_user, p.oid, 'MEMBER')) as inherited,
       (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as tls
     from pg_roles r cross join pg_database d
     where r.rolname = current_user and d.datname = current_database()`,
    ['sdv_synthetic_ha'],
  )
  assert.deepEqual(rows, [{
    slots: budgets.get(role), ceiling: 7, sibling: false, ddl: false, schema_create: false, inherited: false, tls: true,
  }], 'Unexpected shared writer privileges or limits')

  // Only a database ACL denial counts. Authentication failures, connection
  // limits, an unknown database or an unrelated transport failure prove nothing.
  await assert.rejects(() => probeSibling('sdv_synthetic_ha', role), { code: '42501' })
}
