// Synthetic fixture only. The caller supplies dedicated, uncached pg.Client
// connections. Closing an open transaction exercises a client disconnect,
// not a server failover. No environment variables or application URLs are read.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const fixture = () => randomUUID().replaceAll('-', '')

async function using(connect, role, fn) {
  const client = await connect(role)
  try {
    const { rows } = await client.query(
      `select current_database() = $1 and current_user = $2 and session_user = current_user
              and not (rolsuper or rolcreaterole or rolcreatedb or rolbypassrls)
              and not pg_is_in_recovery() as allowed
         from pg_roles where rolname = current_user`,
      ['gop_synthetic_ha', role],
    )
    assert.equal(rows[0]?.allowed, true, 'Expected a dedicated synthetic writer and restricted login')
    return await fn(client)
  } finally {
    await client.end()
  }
}

export async function testPurchaseReconnect(connect) {
  const batch = randomUUID()
  const subject = 'fixture-' + fixture()
  const purchase = {
    source: 'card:' + subject + ':' + fixture(), product: 'pro',
    revision: 1, expires: 4102444800, canceled: false,
  }
  const owner = fn => using(connect, 'gop_migrate11', fn)
  const billing = fn => using(connect, 'gop_billing11', fn)
  const enqueue = body => billing(async c => {
    const { rows } = await c.query(
      'select gop_stage.enqueue($1,$2,true,$3) as result', [batch, subject, body],
    )
    return rows[0].result
  })
  const dispatch = (id, interrupt = false) => billing(async c => {
    if (interrupt) await c.query('begin')
    const { rows } = await c.query('select gop_stage.dispatch($1,$2) as result', [batch, id])
    assert.equal(rows[0].result.status, 201)
    // If interrupted, closing the session must roll back this dispatch.
  })
  const access = expected => using(connect, 'gop_worker11', async c => {
    const { rows } = await c.query(
      "select gop_stage.request($1,$2,'export','{}') as result", [batch, subject],
    )
    assert.equal(rows[0].result.status, expected)
  })
  await owner(async c => {
    await c.query('begin')
    await c.query("insert into gop_stage.runs values($1,'active')", [batch])
    await c.query(
      'insert into gop_stage.accounts(run,subject,day,used,grant_mode) values($1,$2,current_date,0,true)',
      [batch, subject],
    )
    await c.query('commit')
  })
  try {
    // Drain both contenders before attempting cleanup if either connection drops.
    const results = await Promise.allSettled([enqueue(purchase), enqueue(purchase)])
    const pair = results.map(result => {
      if (result.status === 'rejected') throw result.reason
      return result.value
    })
    assert.match(pair[0].job, /^[1-9][0-9]*$/)
    assert.equal(pair[0].job, pair[1].job)
    await dispatch(pair[0].job, true)
    // No prior grant exists. Only pending revocations suspend reads with 503.
    await access(403)
    await dispatch(pair[0].job)
    await access(200)
    assert.deepEqual(await enqueue(purchase), { status: 200, duplicate: true })
    const cancellation = { ...purchase, revision: 2, canceled: true }
    const next = await enqueue(cancellation)
    assert.match(next.job, /^[1-9][0-9]*$/)
    await dispatch(next.job, true)
    await access(503)
    await dispatch(next.job)
    await access(403)
    assert.equal((await enqueue(purchase)).status, 409)
    await owner(async c => {
      const { rows } = await c.query(
        'select gop_stage.reconcile_purchases($1,$2) as result',
        [batch, JSON.stringify([{ ...cancellation, subject }])],
      )
      assert.deepEqual(rows[0].result, { missing: 0, changed: 0, unexpected: 0, pending: 0 })
      const jobs = await c.query(
        'select count(*)::int as total from gop_stage.billing_queue where run=$1', [batch],
      )
      assert.equal(jobs.rows[0].total, 2)
    })
  } finally {
    await owner(c => c.query('delete from gop_stage.runs where id=$1', [batch]))
  }
}
