// Offline evidence for one disposable writer drill. Never returns permission
// to deploy. Times must be monotonic milliseconds from a single observer.
import assert from 'node:assert/strict'

export function recoveryWindow(samples) {
  assert.ok(Array.isArray(samples) && samples.length >= 3, 'Insufficient observations')
  let prior = -1
  let lastGood
  let failures = 0
  let gap = 0
  let interrupted = false
  for (const { at, ok } of samples) {
    assert.ok(Number.isSafeInteger(at) && at >= 0 && at >= prior && typeof ok === 'boolean')
    prior = at
    if (!ok) {
      assert.ok(lastGood !== undefined, 'No baseline')
      failures++
      interrupted = true
    } else {
      if (lastGood !== undefined) gap = Math.max(gap, at - lastGood)
      lastGood = at
      interrupted = false
    }
  }
  assert.ok(failures > 0 && !interrupted, 'Need an interruption followed by recovery')
  return { failures, longestGapMs: gap, withinTarget: gap <= 900_000 }
}

function unique(map, key, item) {
  assert.ok(!map.has(key), 'Duplicate evidence')
  map.set(key, item)
}

// Every test purchase has one activation and one subsequent cancellation.
// Compare successful queue effects and final grants, scoped to the test run.
export function reconcileCancellations(actor, expected, deliveries, grants) {
  assert.ok(typeof actor === 'string' && /^fixture-[a-f0-9]{32}$/.test(actor))
  const pending = new Map()
  const terminal = new Set()
  for (const { id, revision } of expected) {
    assert.ok(typeof id === 'string' && /^[a-f0-9]{32}$/.test(id))
    const source = 'card:' + actor + ':' + id
    assert.ok(revision === 1 || (revision === 2 && pending.has(source + ':1')),
      'Expected activation before cancellation')
    unique(pending, source + ':' + revision, revision)
    if (revision === 2) terminal.add(source)
  }
  assert.ok(terminal.size > 0 && pending.size === 2 * terminal.size, 'Incomplete pairs')
  const activated = new Set()
  for (const { subject, body, status } of deliveries) {
    const key = body.source + ':' + body.revision
    assert.ok(subject === actor && status === 201 && pending.has(key) &&
      pending.get(key) === body.revision && Object.keys(body).length === 5 &&
      body.product === 'pro' && body.expires === 4102444800 &&
      body.canceled === (body.revision === 2), 'Unexpected or changed delivery')
    if (body.revision === 1) activated.add(body.source)
    else assert.ok(activated.has(body.source), 'Out-of-order delivery')
    pending.delete(key)
  }
  assert.equal(pending.size, 0, 'Missing delivery')
  for (const grant of grants) {
    assert.ok(grant.subject === actor && grant.product === 'pro' &&
      grant.scope === null && grant.parent === null &&
      grant.canceled === true && grant.revision === 2 &&
      grant.expires === 4102444800 && terminal.delete(grant.source), 'Unexpected grant')
  }
  assert.equal(terminal.size, 0, 'Missing cancellation')
  return { deliveries: deliveries.length, canceled: grants.length }
}
