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
