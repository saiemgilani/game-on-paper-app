import assert from 'node:assert/strict'
import test from 'node:test'
import { recoveryWindow, reconcileCancellations } from './continuity-check.mjs'

const yes = at => ({ at, ok: true })
const no = at => ({ at, ok: false })

test('an interruption must have both a baseline and a recovery', () => {
  for (const sample of [
    [], [yes(0), yes(5), yes(9)], [no(1), yes(2), yes(3)], [yes(1), yes(2), no(3)],
    [yes(0), no(9), yes(8)], [yes(0), no(5), yes(NaN)], [yes(1), no(2), { at: 4, ok: 1 }],
  ]) assert.throws(() => recoveryWindow(sample))
})

test('the entire observed gap must fit inside fifteen minutes', () => {
  assert.deepEqual(recoveryWindow([yes(30), no(50), no(90), yes(900030)]),
    { failures: 2, longestGapMs: 900000, withinTarget: true })
  assert.equal(recoveryWindow([yes(30), no(35), yes(900031)]).withinTarget, false)
  assert.equal(recoveryWindow([yes(0), no(2), yes(4), yes(900005)]).withinTarget, false)
})

const actor = 'fixture-' + 'a'.repeat(32)
const id = 'b'.repeat(32)
const source = 'card:' + actor + ':' + id
const expected = [1, 2].map(revision => ({ id, revision }))
const queue = expected.map(({ revision }) => ({
  subject: actor, status: 201,
  body: { source, product: 'pro', expires: 4102444800, revision, canceled: revision === 2 },
}))
const grant = { ...queue[1].body, subject: actor, scope: null, parent: null }
const check = (events, jobs, grants) => reconcileCancellations(actor, events, jobs, grants)

test('every acknowledged pair needs two written effects and exactly one canceled grant', () => {
  assert.deepEqual(check(expected, queue, [grant]), { deliveries: 2, canceled: 1 })
  for (const grants of [[], [grant, grant], [{ ...grant, canceled: false }], [{ ...grant, subject: id }],
    [{ ...grant, source: source + '0' }], [{ ...grant, revision: 3 }], [{ ...grant, scope: 'other' }]]) {
    assert.throws(() => check(expected, queue, grants))
  }
})

test('detect missing, duplicated, pending and reordered events', () => {
  for (const jobs of [[], [queue[1]], [...queue].reverse(), [...queue, queue[0]],
    [queue[0], { ...queue[1], body: { ...queue[1].body, scope: 'unexpected' } }],
    [queue[0], { ...queue[1], status: null }], [queue[0], { ...queue[1], status: 409 }],
    [queue[0], { ...queue[1], body: { ...queue[1].body, canceled: false } }]]) {
    assert.throws(() => check(expected, jobs, [grant]))
  }
  for (const events of [[], [expected[0]], [...expected].reverse(), [...expected, expected[1]]]) {
    assert.throws(() => check(events, queue, [grant]))
  }
})
