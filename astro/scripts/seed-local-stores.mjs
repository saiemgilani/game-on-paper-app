#!/usr/bin/env node
// Fill a local build's KV and R2 with the flag evidence fixtures (scripts/lib/local-store-fixtures.mjs), before
// `astro preview` serves it: the flag-evidence workflow's local-build step runs this after `astro build`.
//   node scripts/seed-local-stores.mjs      (from astro/, after the build: it reads the generated Wrangler config)
// Local only: every write is `wrangler ... --local` into .cloudflare/state, the directory `astro preview` persists its
// bindings to (@cloudflare/vite-plugin's default), so nothing here reaches a deployed namespace or bucket. `--local`
// is what guarantees that: the child's env is an allowlist (no CLOUDFLARE_* or job token), but a developer's own
// `wrangler login` under HOME would still be readable to it. Every write is read back; any failure exits non-zero, and the workflow then
// leaves FLAG_EVIDENCE_SEEDED unset, so the store-reading pages stay not measured instead of failing on a bad seed.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localStoreFixtures } from './lib/local-store-fixtures.mjs';
import { footballSeason } from '../src/utils/season.ts';
import { workerOutput } from './lib/worker-output.mjs';

const CONFIG = join(workerOutput, 'bundle/wrangler.json');
const PERSIST = '.cloudflare/state';
// CURRENT_YEAR's rule (utils/constants.ts): this runs right after the build, so today is the build's date
const season = footballSeason(new Date());
const bucket = JSON.parse(readFileSync(CONFIG, 'utf8')).r2_buckets?.find((b) => b.binding === 'PRO_BUCKET')?.bucket_name;
if (!bucket) throw new Error(`no PRO_BUCKET in ${CONFIG}`);

// an allowlist, not a scrub: the child gets what node and wrangler need to run, and no token of the job's
const KEEP = /^(PATH|Path|HOME|USERPROFILE|TMPDIR|TEMP|TMP|SystemRoot|SYSTEMROOT|ComSpec|APPDATA|LOCALAPPDATA|XDG_[A-Z_]+|NODE_PATH|NODE_OPTIONS|LANG|LC_[A-Z]+)$/;
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEP.test(k)));
env.WRANGLER_SEND_METRICS = 'false';
const wrangler = (...args) => execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...args,
    '--local', '--persist-to', PERSIST, '--config', CONFIG], { env, stdio: ['ignore', 'pipe', 'inherit'], timeout: 120_000 }).toString();

const { kv, r2 } = localStoreFixtures(season);
const tmp = mkdtempSync(join(tmpdir(), 'seed-local-stores-'));
try {
    writeFileSync(join(tmp, 'kv.json'), JSON.stringify(kv));
    wrangler('kv', 'bulk', 'put', join(tmp, 'kv.json'), '--binding', 'SESSION');
    for (const [i, o] of r2.entries()) {
        writeFileSync(join(tmp, `r2-${i}`), o.body);
        wrangler('r2', 'object', 'put', `${bucket}/${o.key}`, '--file', join(tmp, `r2-${i}`), '--content-type', 'application/json');
        // wrangler's local put does not check its own write, so read it back
        wrangler('r2', 'object', 'get', `${bucket}/${o.key}`, '--file', join(tmp, `r2-${i}.back`));
        if (readFileSync(join(tmp, `r2-${i}.back`), 'utf8') !== o.body) throw new Error(`R2 ${o.key} did not read back`);
    }
    for (const e of kv) {
        if (wrangler('kv', 'key', 'get', e.key, '--binding', 'SESSION', '--text').trim() !== e.value) throw new Error(`KV ${e.key} did not read back`);
    }
    // the tracker lists predictions by prefix and reads only each key's metadata, so check the listing too
    const listed = JSON.parse(wrangler('kv', 'key', 'list', '--binding', 'SESSION', '--prefix', `pred:v1:cfb:${season}:`));
    for (const e of kv.filter((x) => x.metadata)) {
        const got = listed.find((k) => k.name === e.key)?.metadata;
        if (JSON.stringify(got) !== JSON.stringify(e.metadata)) throw new Error(`KV ${e.key} metadata did not list back`);
    }
} finally {
    rmSync(tmp, { recursive: true, force: true });
}
console.log(`seeded ${kv.length} SESSION keys and ${r2.length} ${bucket} objects into ${PERSIST} (season ${season})`);
