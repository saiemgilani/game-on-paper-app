// Staging-only. The caller owns a private connection pool and creates synthetic fixtures.
// No URLs, real identities or credentials are accepted from a request.
import assert from 'node:assert/strict'

export async function checkWriter(client, role) {
  assert.ok(role === 'gop_worker11' || role === 'gop_billing11')
  const { rows } = await client.query(
    `select current_database() = $1 and current_user = $2 and current_user = session_user
       and not (rolsuper or rolcreatedb or rolcreaterole or rolbypassrls)
       and not pg_is_in_recovery() as allowed
       from pg_roles where rolname = current_user`,
    ['gop_synthetic_ha', role],
  )
  assert.equal(rows[0]?.allowed, true, 'Expected a synthetic writer login')
}

export async function entitlementRead(pool, batch, actor, expectedTier) {
  assert.match(actor, /^fixture-[0-9a-f]{32}$/)
  assert.ok(expectedTier === 'pro' || expectedTier === null)
  const client = await pool.connect()
  let discard = false
  try {
    await checkWriter(client, 'gop_worker11')
    const { rows } = await client.query(
      "select gop_stage.request($1,$2,'read','{}') as result", [batch, actor],
    )
    const result = rows[0]?.result
    assert.equal(result?.status, 200, 'Account read failed')
    if (expectedTier === null) {
      assert.ok(result.entitlement === null, 'Expected revoked access')
    } else {
      assert.ok(result.entitlement?.tier === expectedTier, 'Expected current grant')
    }
  } catch (error) {
    discard = true
    throw error
  } finally {
    client.release(discard)
  }
}
