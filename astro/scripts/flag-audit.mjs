// Usage from astro/ — node scripts/flag-audit.mjs > flags.json
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { lifecycleReport } from './lib/flag-lifecycle.mjs';
import { assessRetirement } from './lib/flag-retirement.mjs';
import { flagSource } from './lib/flag-sources.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const vite = await createServer({
    root, configFile: false, logLevel: 'error', appType: 'custom',
    server: { middlewareMode: true, hmr: false, ws: false },
    resolve: { alias: { 'cloudflare:workers': join(root, 'test/stubs/cloudflare-workers.ts') } },
});
try {
    const { flagGroups } = await vite.ssrLoadModule('/src/features/flags/registry.ts');
    const { BBALL_PLUS_FLAGS, BBALL_PRO_FLAGS, NFL_PRO_FLAGS } = await vite.ssrLoadModule('/src/utils/features.ts');
    const { policyFor } = await vite.ssrLoadModule('/src/features/flags/lifecycle.ts');
    const { FLAG_EVIDENCE } = await vite.ssrLoadModule('/src/utils/flagEvidence.ts');
    const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    const history = git('log', '--reverse', '--no-merges', '--format=@%cs %H', '-U0', '-p', '--',
        'src/utils/features.ts', 'src/features/flags/states');
    const first = new Map();
    const last = new Map();
    const shallow = git('rev-parse', '--is-shallow-repository').trim() === 'true';
    const removed = new Map();
    let date, sha;
    for (const line of history.split('\n')) {
        if (/^@\d{4}-\d\d-\d\d /.test(line)) [date, sha] = line.slice(1).split(' ');
        const deletion = /^-\s*['"]([\w-]+)['"]:\s*['"](?:on|preview|off)['"]/.exec(line);
        if (deletion) removed.set(deletion[1], { name: deletion[1], retired: date, sha });
        const match = /^\+\s*['"]([\w-]+)['"]:\s*['"](on|preview|off)['"]/.exec(line);
        if (!match) continue;
        const [, name, state] = match;
        if (!first.has(name)) first.set(name, date);
        if (last.get(name)?.state !== state) last.set(name, { state, date });
    }

    // Literal references are a triage aid. Dynamic league names and generated gates need manual review.
    const sources = new Map(git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'src').split('\0')
        .filter(f => /\.(astro|svelte|[cm]?[jt]sx?|json)$/.test(f) &&
            !/^src\/(features\/flags\/(states\/|lifecycle\.ts)|utils\/flagEvidence\.ts)/.test(f))
        .map(f => [f, readFileSync(join(root, f), 'utf8')]));
    const files = [...sources].filter(([p]) => !p.startsWith('src/features/flags/'));
    const names = [...flagSource().matchAll(/^\s*'([\w-]+)': '(?:preview|on|off)'/gm)].map(m => m[1]);
    const rows = [];
    for (const [owner, group] of Object.entries(flagGroups)) {
        for (const [name, state] of Object.entries(group)) {
            const plus = BBALL_PLUS_FLAGS.has(name);
            const pro = BBALL_PRO_FLAGS.has(name) || NFL_PRO_FLAGS.has(name);
            const references = files.filter(([, body]) => body.includes("'" + name + "'") || body.includes('"' + name + '"')).length;
            const stateSince = last.get(name)?.state === state ? last.get(name).date : null;
            const age = stateSince ? Math.floor((Date.now() - Date.parse(stateSince)) / 86400000) : null;
            const review = [];
            if (!references) review.push('no literal reference');
            if (state === 'on' && references) review.push('review fallback paths');
            if (state === 'preview' && age >= 90) review.push('preview for at least 90 days');
            const errors = [];
            if (names.filter(key => key === name).length !== 1) errors.push('declaration count');
            if (plus && pro) errors.push('conflicting entitlements');
            if ((state === 'preview') !== Object.hasOwn(FLAG_EVIDENCE, name)) errors.push('evidence mismatch');
            const policy = policyFor(name);
            if (state === 'on' && policy.kind === 'release' && age >= 30) review.push('review public release age');
            const row = { name, owner, state, firstSeen: first.get(name) ?? null, stateSince, ageDays: age, ...policy,
                resolverGate: pro ? 'pro' : plus ? 'plus' : null, references, review, errors };
            rows.push({ ...row, ...assessRetirement(row, sources, shallow) });
        }
    }
    const known = new Set(rows.map(row => row.name));
    const unknown = [...new Set([...names, ...Object.keys(FLAG_EVIDENCE), ...BBALL_PLUS_FLAGS, ...BBALL_PRO_FLAGS, ...NFL_PRO_FLAGS])]
        .filter(name => !known.has(name));
    const retired = [...removed.values()].filter(item => !known.has(item.name));
    const report = { shallow, unknown, rows, retired };
    console.log(process.argv.includes('--review') ? lifecycleReport(report) : JSON.stringify(report, null, 2));
    if (unknown.length || rows.some(row => row.errors.length)) process.exitCode = 1;
} finally {
    await vite.close();
}
