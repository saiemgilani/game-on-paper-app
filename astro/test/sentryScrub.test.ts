// Ported from sportsdataverse-web test/sentryScrub.test.ts (#148), with Game on Paper's own secrets added at the end.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { FILTERED, scrubEvent, scrubSpan, scrubString, scrubValue } from '../src/utils/sentryScrub';
import { sentryOptions } from '../src/utils/sentry';

test('emails are filtered out of free text', () => {
  assert.equal(scrubString('no member for jane.doe+x@example.co.uk here'), `no member for ${FILTERED} here`);
});

test('SportsDataverse API keys, GitHub and Resend tokens and JWTs are filtered', () => {
  const sdv = 'sdv_' + 'A1b2C3d4_-'.repeat(4) + 'xyz';
  assert.equal(scrubString(`bad key ${sdv}`), `bad key ${FILTERED}`);
  assert.equal(scrubString('ghp_' + 'a'.repeat(36)), FILTERED);
  assert.equal(scrubString('github_pat_' + 'a1_'.repeat(10)), FILTERED);
  assert.equal(scrubString('re_' + 'Ab12'.repeat(6)), FILTERED);
  assert.equal(scrubString(['eyJhbGciOiJI', 'eyJzdWIiOiIx', 'SflKxwRJSMeKKF2QT4'].join('.')), FILTERED);
});

test('short sdv_ identifiers (module names) are left alone', () => {
  assert.equal(scrubString('sdv_orch failed'), 'sdv_orch failed');
});

test('Authorization values and URL credentials are filtered', () => {
  assert.equal(scrubString('Bearer abcdef123456789'), `Bearer ${FILTERED}`);
  assert.equal(
    // fixtures are assembled at runtime so secret scanners don't flag the test file (none of them is real)
    scrubString(`connect mongodb+srv://${'admin'}:${'hunter2'}@cluster0.example.net/db`),
    `connect mongodb+srv://${FILTERED}@cluster0.example.net/db`,
  );
});

test('secret-bearing query parameters are filtered, others kept', () => {
  assert.equal(
    scrubString('https://x.org/api/auth/callback/github?code=abc123&state=xyz&page=2'),
    `https://x.org/api/auth/callback/github?code=${FILTERED}&state=${FILTERED}&page=2`,
  );
  assert.equal(scrubString('/api/q?api_key=zzz&season=2025'), `/api/q?api_key=${FILTERED}&season=2025`);
});

test('scrubEvent drops the user, cookies, request bodies and sensitive headers', () => {
  const meta = { capturedSpanScope: new Map() };
  const event = {
    message: 'failed for a@b.io',
    user: { id: '1', email: 'a@b.io', ip_address: '1.2.3.4' },
    request: {
      url: 'https://www.sportsdataverse.org/x?token=t0k',
      cookies: { session: 's' },
      data: '{"email":"a@b.io"}',
      headers: { Authorization: 'Bearer abcdefghijk', 'X-API-Key': 'k', 'User-Agent': 'UA' },
    },
    breadcrumbs: [{ message: 'POST /api/join email=c@d.io' }],
    extra: { nested: { apiKey: 'secret', note: 'fine' } },
    sdkProcessingMetadata: meta,
  };
  const out = scrubEvent(event);
  assert.equal(out.user, undefined);
  assert.equal(out.message, `failed for ${FILTERED}`);
  assert.equal(out.request.url, `https://www.sportsdataverse.org/x?token=${FILTERED}`);
  assert.equal(out.request.cookies, undefined);
  assert.equal(out.request.data, undefined);
  assert.deepEqual(out.request.headers, { Authorization: FILTERED, 'X-API-Key': FILTERED, 'User-Agent': 'UA' });
  assert.equal(out.breadcrumbs[0].message, `POST /api/join email=${FILTERED}`);
  assert.deepEqual(out.extra, { nested: { apiKey: FILTERED, note: 'fine' } });
  assert.equal(out.sdkProcessingMetadata, meta); // passed through by reference
  assert.equal(event.user.email, 'a@b.io'); // input not mutated
});

test('URL-encoded emails and a bare query string are filtered', () => {
  assert.equal(scrubString('/u/jane%40example.com/profile'), `/u/${FILTERED}/profile`);
  assert.equal(scrubString('code=abc&state=xyz&page=2'), `code=${FILTERED}&state=${FILTERED}&page=2`);
});

test('stack-frame locations keep their paths; structural ids survive', () => {
  const frame = {
    filename: '/var/task/node_modules/.pnpm/next@16.0.1-canary.abc/node_modules/next/dist/server.js',
    abs_path: 'app:///_next/static/chunks/app/page-1a2b.js',
    function: 'handler',
    vars: { who: 'x@y.io' },
  };
  const out = scrubEvent({
    event_id: 'abc123',
    contexts: { trace: { trace_id: 'tid', span_id: 'sid', data: { 'http.request.header.authorization': 'Basic zzz', 'user.email': 'q@r.io', 'client.address': '1.2.3.4', 'http.route': '/api/x' } } },
    exception: { values: [{ type: 'Error', value: 'no row for a@b.io', stacktrace: { frames: [frame] } }] },
    request: { query_string: 'code=abc&state=xyz' },
  });
  assert.equal(out.event_id, 'abc123');
  assert.equal(out.contexts.trace.trace_id, 'tid');
  assert.deepEqual(out.contexts.trace.data, {
    'http.request.header.authorization': FILTERED,
    'user.email': FILTERED,
    'client.address': FILTERED,
    'http.route': '/api/x',
  });
  const f = out.exception.values[0].stacktrace.frames[0];
  assert.equal(f.filename, frame.filename);
  assert.equal(f.abs_path, frame.abs_path);
  assert.equal(f.vars.who, FILTERED);
  assert.equal(out.exception.values[0].value, `no row for ${FILTERED}`);
  assert.equal(out.request.query_string, undefined);
});

test('streamed spans: query strings leave names and URL attributes, ids kept', () => {
  const span = {
    trace_id: 't', span_id: 's', name: 'GET /api/join/confirm?t=signed.tok&x=1', start_timestamp: 1, status: 'ok' as const, is_segment: true,
    attributes: {
      'url.full': 'https://x.org/cb?code=c1',
      'http.target': '/platform/admin/community/p123?f.org=Acme#top',
      'url.query': 'f.state=MA',
      'user.email': 'a@b.io',
      'http.request.header.cf-ipcity': 'Boston',
      'http.route': '/api/platform/people/[id]/[action]',
    },
  };
  const out = scrubSpan(span);
  assert.equal(out.span_id, 's');
  assert.equal(out.name, 'GET /api/join/confirm');
  assert.deepEqual(out.attributes, {
    'url.full': 'https://x.org/cb',
    'http.target': '/platform/admin/community/p123',
    'url.query': FILTERED,
    'user.email': FILTERED,
    'http.request.header.cf-ipcity': FILTERED,
    'http.route': '/api/platform/people/[id]/[action]',
  });
});

test('breadcrumb data URLs and Cloudflare geo and IP headers are scrubbed', () => {
  const out = scrubEvent({
    breadcrumbs: [{ category: 'fetch', data: { url: 'https://x.org/cb?code=c1', method: 'GET' } }],
    request: { headers: { 'cf-iplatitude': '42.3', 'true-client-ip': '1.2.3.4', 'user-agent': 'UA' } },
  });
  assert.deepEqual(out.breadcrumbs[0].data, { url: `https://x.org/cb?code=${FILTERED}`, method: 'GET' });
  assert.deepEqual(out.request.headers, { 'cf-iplatitude': FILTERED, 'true-client-ip': FILTERED, 'user-agent': 'UA' });
});

test('a frameless error whose filename is the page URL loses its query and fragment', () => {
  const out = scrubEvent({
    exception: { values: [{ stacktrace: { frames: [{ filename: 'https://www.sportsdataverse.org/platform/admin/community?q=jane@x.io#access_token=abc' }] } }] },
    extra: { module: 'sent for a@b.io' },
  });
  assert.equal(out.exception.values[0].stacktrace.frames[0].filename, 'https://www.sportsdataverse.org/platform/admin/community');
  assert.equal(out.extra.module, `sent for ${FILTERED}`); // pass-through applies only inside frames
});

test('an object referenced twice is scrubbed both times, not cut as a cycle', () => {
  const shared = { note: 'a@b.io' };
  const out = scrubEvent({ extra: { first: shared, second: shared } });
  assert.deepEqual(out.extra, { first: { note: FILTERED }, second: { note: FILTERED } });
});

test('oversized strings are truncated, and a long run with no @ scans quickly', () => {
  const big = 'a'.repeat(200_000);
  const t0 = performance.now();
  const out = scrubString(big);
  assert.ok(performance.now() - t0 < 500);
  assert.ok(out.length < 10_100 && out.endsWith('…[truncated]'));
});

test('truncation never leaves half a secret behind', () => {
  const jwt = ['eyJhbGciOiJIUzI1NiJ9', 'eyJlbWFpbCI6ImFsaWNlQGV4LmNvbSJ9', 'c2lnbmF0dXJlc2lnbmF0dXJl'].join('.');
  const s = 'x '.repeat(4_990) + jwt + ' tail';
  const out = scrubString(s);
  assert.ok(!out.includes('eyJ'));
  assert.ok(out.endsWith('…[truncated]'));
});

test('long keyword runs in a query name scan quickly', () => {
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) scrubString('key'.repeat(3_300));
  assert.ok(performance.now() - t0 < 1_000);
});

test('cycles do not loop forever', () => {
  const a: Record<string, unknown> = { msg: 'x' };
  a.self = a;
  const event = { extra: a };
  const out = scrubEvent(event);
  assert.equal(out.extra.self, FILTERED);
});

test('an event transaction loses its query', () => {
  const out = scrubEvent({ transaction: '/pro/auth?t=abc' });
  assert.equal(out.transaction, '/pro/auth');
});

// ---- Game on Paper's own secrets -------------------------------------------------------------

test('the scrubber strips an email, a cookie and a magic-link token from one event', () => {
  const token = 'a1'.repeat(32);
  const out = scrubEvent({
    message: `no entitlement for fan@example.com`,
    request: {
      url: `https://gameonpaper.com/pro/auth?t=${token}`,
      headers: { cookie: `gop_pro=${token}.sig; gop_admin=abc`, 'user-agent': 'UA' },
      cookies: { gop_pro: token },
    },
    breadcrumbs: [
      { category: 'console', message: `Set-Cookie: __Host-gop_pro_auth=${token}; Path=/; gop_preview=v1.sig` },
      { category: 'fetch', data: { url: `https://gameonpaper.com/pro/auth?t=${token}`, method: 'GET' } },
      { category: 'console', message: `kv miss pro:tok:${token}` },
    ],
  });
  const json = JSON.stringify(out);
  assert.ok(!json.includes('fan@example.com'), 'email left in the event');
  assert.ok(!json.includes(token), 'token or cookie value left in the event');
  assert.equal(out.message, `no entitlement for ${FILTERED}`);
  assert.equal(out.request.url, `https://gameonpaper.com/pro/auth?t=${FILTERED}`);
  assert.equal(out.request.cookies, undefined);
  assert.equal(out.request.headers.cookie, FILTERED);
  assert.equal(out.breadcrumbs[0].message, `Set-Cookie: __Host-gop_pro_auth=${FILTERED}; Path=/; gop_preview=${FILTERED}`);
  assert.equal(out.breadcrumbs[2].message, `kv miss pro:tok:${FILTERED}`);
});

test('a Stripe customer id is filtered from a fetch URL', () => {
  assert.equal(scrubString('https://api.stripe.com/v1/invoices?customer=cus_Abc123XYZ&limit=10'), `https://api.stripe.com/v1/invoices?customer=cus_${FILTERED}&limit=10`);
  assert.equal(scrubString('/v1/customers/cus_Abc123XYZ/payment_methods'), `/v1/customers/cus_${FILTERED}/payment_methods`);
});

test('a Discord webhook token leaves a fetch breadcrumb (the beforeBreadcrumb hook)', () => {
  const hook = 'https://discord.com/api/webhooks/123456789012345678/AbC-def_ghi' + 'x'.repeat(50);
  const crumb = sentryOptions({ SENTRY_DSN: '' }).beforeBreadcrumb!({ category: 'fetch', data: { url: hook, method: 'POST' } });
  assert.deepEqual(crumb!.data, { url: `https://discord.com/api/webhooks/123456789012345678/${FILTERED}`, method: 'POST' });
});

test('a Web Push endpoint keeps its host and loses its path, in a string and a fetch breadcrumb', () => {
  for (const [url, host] of [
    ['https://fcm.googleapis.com/fcm/send/dXJ0aW5n:APA91bH-abc_DEF', 'https://fcm.googleapis.com'],
    ['https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk-xyz', 'https://updates.push.services.mozilla.com'],
    ['https://web.push.apple.com/QGuQyavXutnMH2QKVlU8W', 'https://web.push.apple.com'],
    ['https://wns2-par02p.notify.windows.com/w/?token=BQYAAA', 'https://wns2-par02p.notify.windows.com'],
  ]) {
    assert.equal(scrubString(`push failed for ${url} (410)`), `push failed for ${host}/${FILTERED} (410)`);
    const crumb = sentryOptions({ SENTRY_DSN: '' }).beforeBreadcrumb!({ category: 'fetch', data: { url, method: 'POST' } });
    assert.deepEqual(crumb!.data, { url: `${host}/${FILTERED}`, method: 'POST' });
  }
  // another Google API is left alone
  assert.equal(scrubString('https://www.googleapis.com/oauth2/v3/certs'), 'https://www.googleapis.com/oauth2/v3/certs');
});

test('the processor token, preview keys and Stripe keys are filtered', () => {
  assert.equal(scrubString(`Authorization: Bearer ${btoa('processor-token-123')}`), `Authorization: Bearer ${FILTERED}`);
  assert.equal(scrubString('/game/401?preview_key=v1.abc.def'), `/game/401?preview_key=${FILTERED}`);
  assert.equal(scrubString('sk_live_' + 'a'.repeat(24) + ' and whsec_' + 'b'.repeat(24)), `${FILTERED} and ${FILTERED}`);
  assert.deepEqual(scrubValue({ 'cf-connecting-ip': '1.2.3.4', 'cf-ipcountry': 'US', 'x-real-ip': '1.2.3.4' }),
    { 'cf-connecting-ip': FILTERED, 'cf-ipcountry': FILTERED, 'x-real-ip': FILTERED });
});

test('without a DSN the Worker sends nothing; with one, no IP, cookies, bodies or query strings are collected', () => {
  assert.equal(sentryOptions({}).enabled, false);
  const on = sentryOptions({ SENTRY_DSN: 'https://k@o1.ingest.us.sentry.io/2' });
  assert.equal(on.enabled, true);
  assert.equal(on.tracesSampleRate, undefined);
  assert.deepEqual(on.tracePropagationTargets, []);
  assert.equal(on.dataCollection!.userInfo, false);
  assert.equal(on.dataCollection!.cookies, false);
  assert.equal(on.dataCollection!.urlQueryParams, false);
  assert.deepEqual(on.dataCollection!.httpBodies, []);
  assert.deepEqual(on.initialScope, { tags: { runtime: 'worker' } });
});

test('truncating a long delimiter-free run that ends in a delimiter stays linear', () => {
  const s = 'a'.repeat(9_999) + '=' + 'b'.repeat(5_000);
  const t0 = performance.now();
  // 100 rounds: linear is ~1 ms each, the old anchored regex took ~90 ms each, so this fails if it comes back
  for (let i = 0; i < 100; i++) scrubString(s);
  assert.ok(performance.now() - t0 < 1_000);
  assert.equal(scrubString('x '.repeat(6_000)).endsWith(' …[truncated]'), true);
});

test('IPv4 literals in free text are dropped, version numbers are not', () => {
  assert.equal(scrubString('client 203.0.113.9 hit /x'), `client ${FILTERED} hit /x`);
  assert.equal(scrubString('from 10.0.0.3.'), `from ${FILTERED}.`);
  assert.equal(scrubString('/node_modules/.pnpm/astro@7.4.4/dist'), '/node_modules/.pnpm/astro@7.4.4/dist');
});

test('the X-GOP-Key header (telemetry ingest key) is dropped', () => {
  const out = scrubEvent({ request: { headers: { 'X-GOP-Key': 'k'.repeat(40), accept: '*/*' } } });
  assert.deepEqual(out.request.headers, { 'X-GOP-Key': FILTERED, accept: '*/*' });
});

test('the origin key and the forwarded visitor IP are dropped', () => {
  const out = scrubEvent({ request: { headers: { 'X-GOP-Origin': 'a'.repeat(64), 'X-GOP-Client-IP': '67.183.195.118', 'X-GOP-Client-Net': '2001:db8:aa:bb::/64', accept: '*/*' } } });
  assert.deepEqual(out.request.headers, { 'X-GOP-Origin': FILTERED, 'X-GOP-Client-IP': FILTERED, 'X-GOP-Client-Net': FILTERED, accept: '*/*' });
});

test('a credential assigned in free text is filtered; ordinary key=value pairs are not', () => {
  // the G9 smoke test (Sentry GAMEONPAPER-1) sent this message and `token=abc123` arrived as written
  assert.equal(
    scrubString('G9 test event (runtime=worker): jane@x.io token=abc123 should arrive scrubbed'),
    `G9 test event (runtime=worker): ${FILTERED} token=${FILTERED} should arrive scrubbed`,
  );
  assert.equal(scrubString('retry api_key=k1 db_password=p2, session_id=s3; x-access-key=a4'), `retry api_key=${FILTERED} db_password=${FILTERED}, session_id=${FILTERED}; x-access-key=${FILTERED}`);
  assert.equal(scrubString('Client_Secret=abc'), `Client_Secret=${FILTERED}`);
  // a quoted value is filtered whole, separators and spaces included
  assert.equal(scrubString('cfg password="hunter 2, x" next'), `cfg password=${FILTERED} next`);
  assert.equal(scrubString("opt token='a,b;c#d' end"), `opt token=${FILTERED} end`);
  // credential fields beyond the bare stems, and a name run longer than 64 characters
  assert.equal(
    scrubString('x signature=s1 authorization_code=c2 oauth_state=o3 secret_key=k4 password_hash=h5'),
    `x signature=${FILTERED} authorization_code=${FILTERED} oauth_state=${FILTERED} secret_key=${FILTERED} password_hash=${FILTERED}`,
  );
  const longName = 'a'.repeat(70) + '_token=';
  assert.equal(scrubString(`x ${longName}abc`), `x ${longName}${FILTERED}`);
  // mid-sentence (at the very start the query-parameter rule reads `name=` as a bare query string)
  for (const kept of ['upstream status_code=404 game_id=401856682', 'usage input_tokens=1200 cache_key=cfb:401', 'x monkey=1 keystone=2', 'tag runtime=worker', 'x tokens=3 signatures_seen=2 keyword=k']) {
    assert.equal(scrubString(kept), kept);
  }
  // a long name-shaped run with no `=` stays linear
  const run = 'a'.repeat(9_000) + ' ';
  const unclosed = 'x token="' + 'a'.repeat(9_000);
  const many = 'token="a '.repeat(1_000);
  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    scrubString(run);
    scrubString(unclosed);
    scrubString(many);
  }
  assert.ok(performance.now() - t0 < 1_000);
});

test('SDV account owner ids are filtered in a log line, a path and a constraint error', () => {
  assert.equal(scrubString('could not fetch the account for gh:octocat (timeout)'), `could not fetch the account for ${FILTERED} (timeout)`);
  assert.equal(scrubString('Key (owner)=(stripe:evt1) already exists'), `Key (owner)=(${FILTERED}) already exists`);
  assert.equal(scrubString('owner email:fan@example.com gone'), `owner ${FILTERED} gone`);
  assert.equal(scrubString('https://data.sportsdataverse.org/v1/admin/accounts/gh:octocat/tier'), `https://data.sportsdataverse.org/v1/admin/accounts/${FILTERED}/tier`);
  assert.equal(scrubString('GET /v1/admin/accounts/gh%3Aoctocat/tier'), `GET /v1/admin/accounts/${FILTERED}/tier`);
  // a label followed by a space, and a scheme, are not owner ids
  for (const kept of ['email: sent', 'see https://example.org/x', 'stage gh: done']) assert.equal(scrubString(kept), kept);
});
