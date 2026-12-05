#!/usr/bin/env node
// Fill a local build's KV and R2 with the flag evidence fixtures (scripts/lib/local-store-fixtures.mjs), before
// `astro preview` serves it: the flag-evidence workflow's local-build step runs this after `astro build`.
//   node scripts/seed-local-stores.mjs      (from astro/, after the build: it reads dist/server/wrangler.json)
// Local only: every write is `wrangler ... --local` into .wrangler/state, the directory `astro preview` persists its
// bindings to (@cloudflare/vite-plugin's default), and the child gets no Cloudflare credentials, so nothing here can
// reach a deployed namespace or bucket.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localStoreFixtures } from './lib/local-store-fixtures.mjs';

const CONFIG = 'dist/server/wrangler.json';
const PERSIST = '.wrangler/state';
const season = Number(readFileSync('src/utils/constants.ts', 'utf8').match(/export const CURRENT_YEAR = (\d{4})/)?.[1]);
if (!season) throw new Error('CURRENT_YEAR not found in src/utils/constants.ts');
const bucket = JSON.parse(readFileSync(CONFIG, 'utf8')).r2_buckets?.find((b) => b.binding === 'PRO_BUCKET')?.bucket_name;
if (!bucket) throw new Error(`no PRO_BUCKET in ${CONFIG}`);

const env = { ...process.env };
for (const k of Object.keys(env)) if (/^CLOUDFLARE_|^CF_/.test(k)) delete env[k];
env.WRANGLER_SEND_METRICS = 'false';
const wrangler = (...args) => execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args,
    '--local', '--persist-to', PERSIST, '--config', CONFIG], { env, stdio: ['ignore', 'ignore', 'inherit'] });

const { kv, r2 } = localStoreFixtures(season);
const tmp = mkdtempSync(join(tmpdir(), 'seed-local-stores-'));
try {
    writeFileSync(join(tmp, 'kv.json'), JSON.stringify(kv));
    wrangler('kv', 'bulk', 'put', join(tmp, 'kv.json'), '--binding', 'SESSION');
    for (const [i, o] of r2.entries()) {
        writeFileSync(join(tmp, `r2-${i}`), o.body);
        wrangler('r2', 'object', 'put', `${bucket}/${o.key}`, '--file', join(tmp, `r2-${i}`), '--content-type', 'application/json');
    }
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
console.log(`seeded ${kv.length} SESSION keys and ${r2.length} ${bucket} objects into ${PERSIST} (season ${season})`);
