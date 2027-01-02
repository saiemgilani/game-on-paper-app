// Scheduled-only rehearsal. No inbound fetch handler, public routes or real accounts.
import worker from './worker.mjs';
import { privateBindings } from './private-gateway.mjs';
import { mintProCookie } from '../../astro/src/utils/pro';
import { hmacHex } from '../../astro/src/utils/preview';

async function exercise(service, fixture, results) {
    const { actor, run, cookie, signing, source } = fixture;
    const { ACCOUNTS, PURCHASES } = privateBindings(service, fixture);
    const env = { STAGE: 'synthetic', STORE: 'private-session', COOKIE: cookie, SIGNING: signing,
        RUN: run, ACCOUNTS, PURCHASES };
    const token = await mintProCookie(actor + '@example.invalid', cookie);
    async function check(path, status, { method = 'GET', body, signature, anonymous, interrupt } = {}) {
        const headers = signature ? { 'Stripe-Signature': signature }
            : anonymous ? {} : { Cookie: 'gop_pro=' + token };
        if (!signature && method !== 'GET') headers.Origin = 'https://fixture.invalid';
        if (method === 'DELETE') headers['X-Confirm'] = 'erase';
        // Drop the dispatch only after a real queue admission has committed.
        const target = interrupt ? { ...env, PURCHASES: {
            fetch(url, options) {
                if (JSON.parse(options.body).args[0] === 'dispatch') return new Response(null, { status: 503 });
                return PURCHASES.fetch(url, options);
            },
        } } : env;
        const start = Date.now();
        const response = await worker.fetch(new Request('https://fixture.invalid' + path,
            { method, headers, body }), target);
        const value = await response.json();
        results.push([response.status, Date.now() - start]);
        if (response.status !== status || !response.headers.get('Cache-Control')?.includes('no-store')) {
            throw new Error('Unexpected decision');
        }
        return value;
    }
    const expires = Math.floor(Date.now() / 1000) + 1800;
    async function deliver(revision, status, interrupt = false) {
        const grant = { source: 'card:' + actor + ':' + source, revision, product: 'pro',
            expires, canceled: revision === 2 };
        const body = JSON.stringify({ type: 'fixture.grant', livemode: false, actor,
            run, grant, payment: 'paid' });
        const ts = Math.floor(Date.now() / 1000);
        const signature = 't=' + ts + ',v1=' + await hmacHex(signing, ts + '.' + body);
        return check('/grant', status, { method: 'POST', body, signature, interrupt });
    }
    const exportOne = status => check('/export', status, { method: 'POST' });
    await check('/me', 401, { anonymous: true });
    await check('/grant', 400, { method: 'POST', body: '{}', signature: 'invalid' });
    await exportOne(403);
    await deliver(1, 201);
    await deliver(1, 200);
    if ((await check('/me', 200)).access?.tier !== 'pro') throw new Error('Wrong grant');
    await exportOne(200);
    await exportOne(429);
    if ((await check('/me', 200)).used !== 100) throw new Error('Wrong balance');
    await deliver(2, 503, true);
    await check('/me', 503);
    await deliver(2, 201);
    if ((await check('/me', 200)).access !== null) throw new Error('Stale grant');
    await exportOne(403);
    await deliver(1, 409);
    await check('/me', 200, { method: 'DELETE' });
    await check('/me', 403);
    await deliver(2, 404);
}

export default {
    async scheduled(_event, env) {
        const fixture = JSON.parse(env.SETUP);
        if (env.STAGE !== 'synthetic' || !/^fixture-[a-f0-9]{32}$/.test(fixture.actor) ||
            !/^[a-f0-9]{32}$/.test(fixture.source) || !/^[a-f0-9]{64}$/.test(fixture.control) ||
            !(fixture.expires > Date.now() && fixture.expires <= Date.now() + 3600000)) return;
        const control = (path, body) => env.PROBE.fetch('http://trial.invalid/' + path, {
            method: 'POST', headers: { Authorization: 'Bearer ' + fixture.control },
            redirect: 'manual', body, signal: AbortSignal.timeout(5000),
        });
        // The private host admits this run once, including overlapping cron attempts.
        const claim = await control('claim');
        await claim.body?.cancel();
        if (claim.status !== 204) return;
        const results = [];
        let passed = false;
        try {
            await exercise(env.PROBE, fixture, results);
            passed = true;
        } finally {
            const report = await control('report', JSON.stringify({ passed, results }));
            await report.body?.cancel();
            if (report.status !== 204) throw new Error('No confirmation');
        }
    },
};
