import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { accessRoute as route, withdrawRoute } from "./private-access.mjs";

const key = randomBytes(32).toString("hex");
const binding = { key, expires: Date.now() + 120000,
  enrollment: randomUUID(), actor: "fixture-" + "a".repeat(32), run: randomUUID() };
const headers = {
  authorization: "Bearer " + key,
  "x-trial-issued": String(Math.floor(Date.now() / 1000)), "x-trial-actor": binding.actor, "x-trial-run": binding.run,
};
const url = "https://private.invalid/v1/gop/access";
const request = (extra = {}) => new Request(url, { headers: { ...headers, ...extra } });

test("wrong product, identity, method, expiry and credentials never reach the pool", async () => {
  let calls = 0;
  const pool = { query() { calls++; throw Error("private"); } };
  const handle = route(pool, binding);
  for (const change of [{ key: "" }, { expires: Date.now() }, { expires: Date.now() + 3600000 },
    { enrollment: undefined }, { actor: "wrong" }]) assert.throws(() => route(pool, { ...binding, ...change }));
  for (const input of [new Request(url), new Request(url, { headers, method: "POST" }),
    new Request("https://private.invalid/v1/sdv/bookmarks", { headers }),
    new Request(url + "?actor=other", { headers }), request({ authorization: "Bearer " + "0".repeat(64) }),
    request({ "x-trial-actor": "other" }), request({ "x-trial-run": randomUUID() }),
    request({ "x-trial-issued": "" }), request({ "x-trial-issued": "1.5" })]) {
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
test("withdrawal needs its own credential and a confirmed database deletion", async () => {
  const secret = randomBytes(32).toString("hex");
  const address = "https://private.invalid/v1/gop/withdraw";
  const post = { method: "POST", headers: { ...headers, authorization: "Bearer " + secret } };
  let calls = 0;
  for (const result of [true, false, "true", null]) {
    const handle = withdrawRoute({ query: async (sql, args) => {
      calls++;
      assert.match(sql, /private_withdraw/);
      assert.deepEqual(args, [binding.run, binding.actor, binding.enrollment, headers["x-trial-issued"]]);
      return { rows: [{ result }] };
    } }, { ...binding, key: secret });
    assert.equal((await handle(new Request(address, { headers: post.headers }))).status, 404);
    assert.equal((await handle(new Request(address, { ...post, headers }))).status, 401);
    assert.equal((await handle(new Request(address, { ...post, body: "x" }))).status, 404);
    const response = await handle(new Request(address, post));
    assert.equal(response.status, result === true ? 200 : 503);
    assert.deepEqual(await response.json(), {});
  }
  assert.equal(calls, 4);
});

test("profile withdrawal only acknowledges a new or replayed sign-out", async () => {
  const address = "https://private.invalid/v1/gop/signout";
  const post = { method: "POST", headers };
  const results = ["ended", "replayed", "denied", true, null, { result: "ended" }];
  for (const result of results) {
    const pool = { query: async (sql, args) => {
      assert.match(sql, /private_signout/);
      assert.deepEqual(args, [binding.run, binding.actor, binding.enrollment, headers["x-trial-issued"]]);
      return { rows: [{ result }] };
    } };
    const handler = withdrawRoute(pool, binding);
    assert.equal((await route(pool, binding)(new Request(address, post))).status, 404);
    assert.equal((await handler(new Request(address, { ...post, body: "x" }))).status, 404);
    const response = await handler(new Request(address, post));
    const ok = ["ended", "replayed"].includes(result);
    assert.equal(response.status, ok ? 200 : 503);
    assert.deepEqual(await response.json(), ok ? { result } : {});
  }
});
