import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, test, vi } from 'vitest';

// A processed game keys on its own sport's version (python/processor_version.py), so a deploy that changed basketball
// alone keeps every processed football game, and the other way round.
const versions = vi.hoisted(() => ({ APP_VERSION: 'app', PROCESSOR_VERSION: 'tree', PROCESSOR_VERSION_FOOTBALL: 'foot', PROCESSOR_VERSION_BASKETBALL: 'hoop' }) as Record<string, string | undefined>);
const keys = vi.hoisted(() => [] as string[]);
vi.mock('astro:env/server', async (orig) => {
    const real = await orig<typeof import('astro:env/server')>();
    return { ...real, getSecret: (k: string) => (k in versions ? versions[k] : real.getSecret(k)) };
});
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (_url: string, init: { cf: { cacheKey: string } }) => { keys.push(new URL(init.cf.cacheKey).search); return new Response('{}'); },
}));

beforeEach(() => { keys.length = 0; vi.resetModules(); });

describe('processorVersion', () => {
    test('is the sport of the league; anything else keys on the whole tree', async () => {
        const { processorVersion } = await import('../src/resources/python');
        expect(['cfb', 'nfl'].map(processorVersion)).toEqual(['foot', 'foot']);
        expect(['nba', 'wnba', 'mbb', 'wbb'].map(processorVersion)).toEqual(['hoop', 'hoop', 'hoop', 'hoop']);
        expect(processorVersion('healthcheck')).toBe('tree');
    });
    test('is in the edge cache key of a /process read', async () => {
        const { requestProcessor } = await import('../src/resources/python');
        for (const league of ['cfb', 'nfl', 'nba', 'wbb']) await requestProcessor(`${league}/1/process`, 60);
        expect(keys).toEqual(['?v=foot', '?v=foot', '?v=hoop', '?v=hoop']);
    });
    test('falls back to the tree where a deploy sent none', async () => {
        versions.PROCESSOR_VERSION_FOOTBALL = undefined;
        try {
            const { processorVersion } = await import('../src/resources/python');
            expect(processorVersion('cfb')).toBe('tree');
        } finally { versions.PROCESSOR_VERSION_FOOTBALL = 'foot'; }
    });
});

// deploy.yml's own step, run as it is written
const step = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8').replace(/\r/g, '')
    .split('      - name: Processor version\n        run: |\n')[1].split(/^ {0,8}\S/m)[0].replace(/^ {10}/gm, '');
const tools = ['bash', 'jq', 'git'].every((t) => spawnSync(t, ['--version']).status === 0);
describe.runIf(tools)('the deploy step that sets them', () => {
    const run = (json: string) => {
        const dir = mkdtempSync(join(tmpdir(), 'gop-pv-'));
        try {
            writeFileSync(join(dir, 'sdv_py_sha.txt'), 'a'.repeat(40));
            writeFileSync(join(dir, 'processor_versions.json'), json);
            writeFileSync(join(dir, 'env'), '');
            // the checkout's python/ tree id is not what is tested, and the image CI runs in may hold no history
            const r = spawnSync('bash', ['-e', '-c', `git() { printf 0123456789ab; }\n${step}`], { cwd: dir, env: { ...process.env, GITHUB_ENV: join(dir, 'env') }, encoding: 'utf8' });
            return { status: r.status, out: r.stdout, env: readFileSync(join(dir, 'env'), 'utf8').trim().split('\n') };
        } finally { rmSync(dir, { recursive: true, force: true }); }
    };
    test('writes one per sport beside the tree version', () => {
        expect(run('{"football": "0a1b2c3d4e5f", "basketball": "ffeeddccbbaa"}')).toMatchObject({ status: 0, env: [
            'PROCESSOR_VERSION=0123456789ab-aaaaaaaaaaaa', 'PROCESSOR_VERSION_FOOTBALL=0a1b2c3d4e5f', 'PROCESSOR_VERSION_BASKETBALL=ffeeddccbbaa'] });
    });
    test.each(['{"football": "0a1b2c3d4e5f"}', '{"football": "0a1b2c3d4e5f", "basketball": "x\\nEVIL=1"}', ''])('stops the deploy on %j', (json) => {
        const r = run(json);
        expect(r.status).not.toBe(0);
        expect(r.out).toContain('::error::deploy-api reported no');
    });
});
