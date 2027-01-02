import assert from 'node:assert/strict'
import { checkWriter } from './private-latency.mjs'
import { recordFixture } from './recovery-receipt.mjs'

// Test-only fault injector. Hide a completed response from the caller and
// verify the original physical connection is discarded, without replaying SQL.
function loseResponse(pool, operation) {
  return {
    async connect() {
      const client = await pool.connect()
      return {
        async query(sql, params) {
          const reply = await client.query(sql, params)
          if (sql.includes(operation)) throw new Error('Fixture lost acknowledgment')
          return reply
        },
        release(discard) {
          client.release(discard)
          assert.equal(discard, true)
        },
      }
    },
  }
}

async function checkAccess(worker, run, actor, expected) {
  const client = await worker.connect()
  let discard = true
  try {
    await checkWriter(client, 'gop_worker11')
    const { rows } = await client.query(
      "select gop_stage.request($1,$2,'read','{}') as result", [run, actor],
    )
    const result = rows[0]?.result
    assert.equal(result?.status, expected)
    if (expected === 200) assert.ok(result.entitlement === null)
    discard = false
  } finally {
    client.release(discard)
  }
}

// Begin with an active, independent synthetic purchase at revision one.
// Restore the optional pending job before calling finishCancellation.
export async function interruptCancellation(billing, worker, run, actor, purchaseId) {
  await assert.rejects(
    recordFixture(loseResponse(billing, 'gop_stage.enqueue'), run, actor, purchaseId, 2, true),
    /Fixture lost acknowledgment/,
  )
  await checkAccess(worker, run, actor, 503)
}

export async function finishCancellation(billing, worker, run, actor, purchaseId) {
  await checkAccess(worker, run, actor, 503)
  await assert.rejects(
    recordFixture(loseResponse(billing, 'gop_stage.dispatch'), run, actor, purchaseId, 2, true),
    /Fixture lost acknowledgment/,
  )
  const retries = await Promise.all(Array.from({ length: 8 },
    () => recordFixture(billing, run, actor, purchaseId, 2, true)))
  assert.ok(retries.every(x => x === 'confirmed'))
  assert.equal(await recordFixture(billing, run, actor, purchaseId, 2, false), 'conflict')
  assert.equal(await recordFixture(billing, run, actor, purchaseId, 1, false), 'conflict')
  await checkAccess(worker, run, actor, 200)
}
