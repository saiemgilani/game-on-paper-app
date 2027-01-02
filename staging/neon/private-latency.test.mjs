import { recordFixture } from './recovery-receipt.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { entitlementRead } from './private-latency.mjs'

const actor = 'fixture-' + 'a'.repeat(32)
const id = '10000000-0000-4000-a000-000000000041'
function session(answers) {
  const calls = []
  const releases = []
  const client = {
    async query(sql, params) {
      calls.push([sql, params])
      const answer = answers.shift()
      if (answer instanceof Error) throw answer
      assert.ok(answer, 'Unexpected query')
      return { rows: answer }
    },
    release(discard) { releases.push(discard) },
  }
  return { async connect() { return client }, calls, releases }
}
const allowed = [{ allowed: true }]
const read = p => entitlementRead(p, id, actor, 'pro')

test('wrong target or stale connection is discarded before any application query', async () => {
  for (const result of [[{ allowed: false }], [], new Error('connection lost')]) {
    const p = session([result])
    await assert.rejects(read(p))
    assert.equal(p.calls.length, 1)
    assert.deepEqual(p.releases, [true])
  }
})

test('read current paid and revoked states without carrying over a previous grant', async () => {
  for (const tier of ['pro', null]) {
    const p = session([allowed, [{ result: { status: 200, entitlement: tier ? { tier } : null } }]])
    await entitlementRead(p, id, actor, tier)
    assert.deepEqual(p.releases, [false])
    assert.deepEqual(p.calls[1][1], [id, actor])
  }
})

test('unavailable, missing and stale entitlements are never counted as valid reads', async () => {
  for (const result of [{ status: 503 }, { status: 200 }, { status: 200, entitlement: { tier: 'plus' } }]) {
    const p = session([allowed, [{ result }]])
    await assert.rejects(read(p))
    assert.deepEqual(p.releases, [true])
  }
  const p = session([allowed, [{ result: { status: 200, entitlement: { tier: 'pro' } } }]])
  await assert.rejects(entitlementRead(p, id, actor, null))
  assert.deepEqual(p.releases, [true])
})

const source = 'b'.repeat(32)
const settle = p => recordFixture(p, id, actor, source, 2, true)
test('binds cancellation and dispatches exactly the returned job', async () => {
  for (const [status, expected] of [[201, 'processed'], [200, 'confirmed'],
    [503, 'pending'], [409, 'conflict'], [404, 'denied']]) {
    const p = session([allowed, [{ receipt: { job: '98765432109876543' } }], [{ result: { status } }]])
    assert.equal(await settle(p), expected)
    assert.equal(p.calls[0][1][1], 'gop_billing11')
    assert.equal(p.calls[1][1][2].canceled, true)
    assert.equal(p.calls[1][1][2].revision, 2)
    assert.deepEqual(p.calls[2][1], [id, '98765432109876543'])
    assert.deepEqual(p.releases, [false])
  }
})
test('confirmed delivery and stale events never dispatch again', async () => {
  for (const [receipt, expected] of [[{ status: 200, duplicate: true }, 'confirmed'],
    [{ status: 409 }, 'conflict'], [{ status: 503 }, 'pending']]) {
    const p = session([allowed, [{ receipt }]])
    assert.equal(await settle(p), expected)
    assert.equal(p.calls.length, 2)
  }
})
test('invalid fixture never reaches the pool', async () => {
  const p = session([])
  await assert.rejects(recordFixture(p, id, actor, source, 0, true))
  await assert.rejects(recordFixture(p, id, actor, source, 2, 1))
  await assert.rejects(recordFixture(p, id, 'unverified', source, 1, false))
  assert.equal(p.calls.length, 0)
})
test('ambiguous or lost replies discard the session without retrying', async () => {
  for (const receipt of [{ status: 200 }, { job: '0' }, { job: '1', status: 200 }, { job: '1' }]) {
    const p = session([allowed, [{ receipt }], new Error('disconnect')])
    await assert.rejects(settle(p))
    assert.deepEqual(p.releases, [true])
    assert.ok(p.calls.length <= 3)
  }
})
test('recovery rejects the wrong writer before modifying data', async () => {
  const p = session([[{ allowed: false }]])
  await assert.rejects(settle(p))
  assert.equal(p.calls.length, 1)
  assert.deepEqual(p.releases, [true])
})
