import assert from 'node:assert/strict';
import test from 'node:test';
import { compareDecision } from './compare-decision.mjs';

const reader = (data, status = 200) => ({
    dispatchFetch(url, options) {
        assert.equal(url, 'https://fixture.invalid/me');
        assert.equal(options.method, 'GET');
        return Response.json(data, { status, headers: { 'cache-control': 'no-store' } });
    },
});

test('compare normalized plans without returning identity or survey details', async () => {
    const signal = new AbortController().signal;
    const expires = new Date(Date.now() + 60000).toISOString();
    const access = { tier: 'pro', expires, addons: ['portal', 'dossier'] };
    const base = reader({ access, used: 1, profile: { name: 'Synthetic A' } });
    const compare = other => compareDecision(base, reader({ access: other, used: 1 }), 'fixture', signal);
    assert.equal(await compare({ ...access, addons: ['dossier', 'portal'] }), 'match');
    assert.equal(await compare({ ...access, plusExpires: expires }), 'access');
    assert.equal(await compare({ ...access, team: 'Synthetic B' }), 'access');
    assert.equal(await compare({ ...access, tier: 'unknown' }), 'held');
    assert.equal(await compare({ ...access, expires: new Date(0).toISOString() }), 'held');
    assert.equal(await compareDecision(base, base, 'fixture', signal), 'held');
    for (const other of [reader({}, 503), reader({ access, used: -1 }), reader({ used: 0 })]) {
        assert.equal(await compareDecision(base, other, 'fixture', signal), 'held');
    }
    assert.equal(await compareDecision(reader({}, 401), reader({}, 401), 'fixture', signal), 'denied');
});

test('cancel a pending comparison even if the transport ignores abort', async () => {
    const stop = new AbortController();
    const stuck = { dispatchFetch() { return new Promise(() => {}); } };
    const pending = compareDecision(reader({ access: null, used: 0 }), stuck, 'fixture', stop.signal);
    stop.abort();
    assert.equal(await pending, 'held');
});
