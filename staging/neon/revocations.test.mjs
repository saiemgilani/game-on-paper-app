import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { restoreRevocations, sealRevocations } from './transfer.mjs';

const actors = ['1', '2'].map(c => 'fixture-' + c.repeat(32));
const keys = actors.map(a => 'pro:since:' + a + '@example.invalid');
function store(...values) {
    const data = new Map(values.map((v, i) => [keys[i], v]));
    return { data, kv: { get: k => data.get(k) ?? null, put: (k, v) => data.set(k, v) } };
}

test('recover all sign-outs without the original stores, preserve stricter target and retry', async () => {
    const sources = [store('12'), store('8', '19'), store('6', '22')];
    const attempt = randomUUID();
    const { archive, digest } = await sealRevocations(actors, sources, attempt);
    for (const source of sources) source.kv.get = () => assert.fail('source offline');
    const target = store('14');
    const restore = () => restoreRevocations(actors, target, attempt, archive, digest);
    const put = target.kv.put;
    target.kv.put = () => {};
    await assert.rejects(restore(), /copy failed/);
    target.kv.put = put;
    await restore();
    await restore();
    assert.deepEqual(keys.map(target.kv.get), ['14', '22']);
});

test('fail closed on bad input, missing actors, stale attempts or altered bytes', async () => {
    const attempt = randomUUID();
    const source = store('9');
    await assert.rejects(sealRevocations(actors, [source], '-'.repeat(36)));
    for (const sources of [[], [source, source], [source, store('bad')]]) {
        await assert.rejects(sealRevocations(actors, sources, attempt));
    }
    const { archive, digest } = await sealRevocations(actors, [source], attempt);
    const target = store();
    for (const [ids, id, payload] of [
        [actors, randomUUID(), archive], [actors.slice(1), attempt, archive],
        [actors.toReversed(), attempt, archive], [actors, attempt, archive.replace(',9', ',0')],
    ]) await assert.rejects(restoreRevocations(ids, target, id, payload, digest));
    assert.equal(target.data.size, 0);
    await assert.rejects(restoreRevocations(actors, store('bad'), attempt, archive, digest), /watermark/);
});
