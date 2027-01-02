import assert from 'node:assert/strict'
import test from 'node:test'
import { testPurchaseReconnect } from './managed-reconnect.mjs'

test('refuse a mismatched target before writing and close the session', async () => {
  for (const rows of [[], [{ allowed: false }]]) {
    let calls = 0
    let closed = false
    await assert.rejects(testPurchaseReconnect(async () => ({
      async query(sql, params) {
        calls++
        assert.match(sql, /current_database\(\)/)
        assert.equal(params[0], 'gop_synthetic_ha')
        return { rows }
      },
      async end() { closed = true },
    })), /Expected a dedicated synthetic writer/)
    assert.equal(calls, 1)
    assert.equal(closed, true)
  }
})
