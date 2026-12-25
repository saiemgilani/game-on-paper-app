import { CloudflareConfigSchema, convertToWranglerConfig } from '@cloudflare/config';
import { parse } from 'jsonc-parser';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import config from '../cloudflare.config';
import { configurePreview, workerOutput } from '../scripts/lib/worker-output.mjs';

const source = parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));

test('the adapter carries every Wrangler setting and binding into Vite', () => {
    // The schema is editor metadata. The build supplies the final assets directory.
    const expected = structuredClone(source);
    delete expected.$schema;
    delete expected.assets.directory;
    expect(convertToWranglerConfig(CloudflareConfigSchema.parse(config))).toEqual(expected);
});

test('the deploy action uses the installed Wrangler and explicitly selects the compiled Worker', () => {
    const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8').replace(/\r/g, '');
    const web = workflow.split('\n  deploy-web:\n')[1]?.split(/^  [\w-]+:/m)[0] ?? '';
    const steps = web.split(/^      - /m);
    const action = steps.findIndex((step) => step.startsWith('uses: cloudflare/wrangler-action@'));
    expect(action).toBeGreaterThan(0);

    // The action resolves Wrangler before running preCommands. Its implicit
    // deploy fails on Cloudflare Build Output even when --dry-run succeeds.
    const installed = steps.slice(0, action).some((step) =>
        /^        working-directory: astro$/m.test(step) && /^        run: npm ci$/m.test(step));
    expect(installed).toBe(true);
    const inputs = steps[action].split('\n        with:\n')[1]?.split(/^        \S/m)[0] ?? '';
    expect(inputs.split('\n')).toContain(`          command: deploy --config ${workerOutput}/bundle/wrangler.json`);
    // a variable set in the job but not named here never reaches the Worker, which would then key every game on
    // PROCESSOR_VERSION again without a word
    for (const name of ['PROCESSOR_VERSION', 'PROCESSOR_VERSION_FOOTBALL', 'PROCESSOR_VERSION_BASKETBALL'])
        expect(inputs.split('          vars: |\n')[1]?.split('\n').map((l) => l.trim())).toContain(name);
});

test.each(['v15', 'v14'])('local evidence overrides the %s preview without changing the deployment', (version) => {
    const root = mkdtempSync(join(tmpdir(), 'gop-preview-'));
    try {
        const current = version === 'v15';
        const dir = join(root, current ? workerOutput : 'dist/server');
        mkdirSync(dir, { recursive: true });
        const file = join(dir, current ? 'worker.config.json' : 'wrangler.json');
        writeFileSync(file, JSON.stringify(current ? config.worker : source));
        configurePreview(root, 'http://127.0.0.1:5177', true);
        const preview = JSON.parse(readFileSync(file, 'utf8'));
        const values = current ? convertToWranglerConfig({ worker: preview }) : preview;
        expect(values.vars).toEqual({ ...source.vars, PYTHON_HTTP_URL: 'http://127.0.0.1:5177', NBA_CAP_EVIDENCE_FIXTURE: '1' });
        expect(values.compatibility_flags).toEqual(source.compatibility_flags.filter((flag: string) => flag !== 'global_fetch_strictly_public'));
        expect(values.secrets).toEqual(source.secrets);
        expect(config.worker.compatibilityFlags).toContain('global_fetch_strictly_public');
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
});
