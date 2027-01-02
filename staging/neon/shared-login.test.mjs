import assert from 'node:assert/strict'
import test from 'node:test'
import { checkSharedLogin } from './shared-login.mjs'

const role = 'gop_worker11'
const denial = code => async () => { throw Object.assign(new Error('denied'), { code }) }
const fake = (overrides = {}) => ({
  async query(sql, params) {
    if (params.length === 2) return { rows: [{ allowed: true }] }
    assert.match(sql, /from pg_namespace n\s+where has_schema_privilege\(current_user, n\.oid, 'create'\)/)
    assert.deepEqual(params, ['sdv_synthetic_ha'])
    return { rows: [{ slots: 3, ceiling: 7, sibling: false, ddl: false, schema_create: false,
      inherited: false, tls: true, ...overrides }] }
  },
})

test('the expected runtime can reach only its assigned database', async () => {
  await checkSharedLogin(fake(), role, async (db, user) => {
    assert.equal(db, 'sdv_synthetic_ha')
    assert.equal(user, role)
    return denial('42501')()
  })
  await checkSharedLogin(fake({ slots: 2 }), 'gop_billing11', denial('42501'))
  await assert.rejects(checkSharedLogin(fake(), 'admin', denial('42501')))
})

test('a permissive grant, missing limit or inconclusive probe blocks review', async () => {
  for (const change of [{ sibling: true }, { ddl: true }, { schema_create: true }, { inherited: true },
    { slots: -1 }, { ceiling: -1 }, { tls: false }, { slots: 4 }]) {
    await assert.rejects(checkSharedLogin(fake(change), role, denial('42501')))
  }
  for (const probe of [async () => {}, denial('28P01'), denial('3D000'),
    denial('53300'), denial('ETIMEDOUT')]) {
    await assert.rejects(checkSharedLogin(fake(), role, probe))
  }
})
