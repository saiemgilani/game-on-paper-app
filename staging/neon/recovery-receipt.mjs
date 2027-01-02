import assert from 'node:assert/strict'
import { checkWriter } from './private-latency.mjs'

// One attempt per call. Re-submit the same normalized observation to recover
// after an unknown commit. The queue owns ordering and delivery identity.
export async function recordFixture(pool, run, actor, purchaseId, revision, canceled) {
  assert.equal(typeof run === 'string' &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(run), true)
  assert.equal(typeof actor === 'string' && /^fixture-[a-f0-9]{32}$/.test(actor), true)
  assert.equal(typeof purchaseId === 'string' && /^[a-f0-9]{32}$/.test(purchaseId), true)
  assert.ok(Number.isSafeInteger(revision) && revision > 0)
  assert.equal(typeof canceled, 'boolean')
  const observation = {
    source: 'card:' + actor + ':' + purchaseId, product: 'pro',
    expires: 4102444800, revision, canceled,
  }
  const client = await pool.connect()
  let discard = true
  try {
    await checkWriter(client, 'gop_billing11')
    const submit = await client.query(
      'select gop_stage.enqueue($1,$2,true,$3) as receipt', [run, actor, observation],
    )
    const verdict = await resolveReceipt(client, run, submit.rows[0]?.receipt)
    discard = false
    return verdict
  } finally {
    client.release(discard)
  }
}

async function resolveReceipt(client, run, receipt) {
  // Dispatch is a second autocommit. A pending cancellation must remain
  // visible to other sessions if the connection drops between operations.
  if (typeof receipt?.job === 'string' && /^[1-9][0-9]*$/.test(receipt.job)) {
    assert.equal(Object.keys(receipt).length, 1)
    const { rows } = await client.query(
      'select gop_stage.dispatch($1,$2) as result', [run, receipt.job],
    )
    const status = rows[0]?.result?.status
    if (status === 201) return 'processed'
    if (status === 200) return 'confirmed'
    return rejection(status)
  }
  if (receipt?.status === 200 && receipt.duplicate === true &&
      Object.keys(receipt).length === 2) return 'confirmed'
  return rejection(receipt?.status)
}

function rejection(status) {
  if (status === 503) return 'pending'
  if (status === 409) return 'conflict'
  if (status === 400 || status === 404) return 'denied'
  throw new Error('Unrecognized queue receipt')
}
