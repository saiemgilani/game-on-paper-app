import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { accessRoute as route } from "./private-access.mjs";

const key = randomBytes(32).toString("hex");
const binding = { key, expires: Date.now() + 120000,
  actor: "fixture-" + "a".repeat(32), run: randomUUID() };
const headers = {
  authorization: "Bearer " + key,
  "x-trial-actor": binding.actor, "x-trial-run": binding.run,
};
const url = "https://private.invalid/v1/gop/access";
const request = (extra = {}) => new Request(url, { headers: { ...headers, ...extra } });

test("wrong product, identity, method, expiry and credentials never reach the pool", async () => {
  let calls = 0;
  const pool = { query() { calls++; throw Error("private"); } };
  const handle = route(pool, binding);
  for (const change of [{ key: "" }, { expires: Date.now() }, { expires: Date.now() + 3600000 },
    { actor: "wrong" }]) assert.throws(() => route(pool, { ...binding, ...change }));
  for (const input of [new Request(url), new Request(url, { headers, method: "POST" }),
    new Request("https://private.invalid/v1/sdv/bookmarks", { headers }),
    new Request(url + "?actor=other", { headers }), request({ authorization: "Bearer " + "0".repeat(64) }),
    request({ "x-trial-actor": "other" }), request({ "x-trial-run": randomUUID() })]) {
    const response = await handle(input);
    assert.ok([401,403,404].includes(response.status));
    assert.match(response.headers.get("cache-control"), /no-store/);
    assert.deepEqual(await response.json(), {});
  }
  assert.equal(calls, 0);
});

test("abort, backend failure and invalid projections never expose private data", async () => {
  for (const query of [async () => { throw Error("private"); }, async () => ({ rows: [] }),
    async () => ({ rows: [{ result: { status: 200, tier: "private" } }] })]) {
    const response = await route({ query }, binding)(request());
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {});
  }
  const controller = new AbortController();
  const handle = route({ query: async () => {
    controller.abort();
    return { rows: [{ result: { status: 200, tier: "plus" } }] };
  } }, binding);
  assert.equal((await handle(new Request(url, { headers, signal: controller.signal }))).status, 503);
});
