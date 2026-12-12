import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

// A python/CACHE_GENERATION bump and a packs-backfill --stale pass both change the settled copy a cached final was
// rendered from, and a lean page's spans.json is bound to that copy ('lean-game-html', routes/gameSpans.ts). Each one
// runs purge-game-cache with tags=game-completed itself: deploy.yml once the deploy is out, packs-backfill.yml once
// the builder stops.
const read = (f: string) => readFileSync(new URL(`../../.github/workflows/${f}`, import.meta.url), 'utf8').replace(/\r/g, '');
const deploy = read('deploy.yml');
const backfill = read('packs-backfill.yml');
const purge = read('purge-game-cache.yml');
/** a top-level job's block (two-space indent), through to the next job or the end */
const job = (wf: string, name: string) => wf.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|\\n*$)`))?.[0] ?? '';

// the step that decides, as written
const genStep = job(deploy, 'generation-bump').match(/\n {6}- name: CACHE_GENERATION since the last deploy\n([\s\S]*)/)?.[1] ?? '';
const genRun = (genStep.match(/ {8}run: \|\n((?: {10}.*\n?|\n)+)/)?.[1] ?? '').replace(/^ {10}/gm, '');
const bash = spawnSync('bash', ['-c', 'command -v base64 >/dev/null && command -v awk >/dev/null && echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';

/**
 * Run the step with `gh` stubbed: `files` is python/CACHE_GENERATION at each ref, `prev` the last successful deploy's
 * head sha (none when undefined). Returns the step's exit status, its `bumped` output and its stdout.
 */
function decide(files: Record<string, string>, prev: string | undefined, sha = 'new0000') {
    const dir = mkdtempSync(join(tmpdir(), 'gop-gen-'));
    try {
        for (const [ref, body] of Object.entries(files)) writeFileSync(join(dir, `gen-${ref}`), Buffer.from(body).toString('base64'));
        writeFileSync(join(dir, 'gh'), [
            '#!/usr/bin/env bash',
            'case "$2" in',
            // the baseline is the newest successful deploy of main, nothing else
            `  */actions/workflows/deploy.yml/runs\\?branch=main\\&status=success\\&*) printf '%s\\n' "${prev ?? ''}" ;;`,
            '  */contents/python/CACHE_GENERATION*) cat "$STUB_DIR/gen-${2##*ref=}" ;;',
            '  *) echo "unexpected gh call: $*" >&2; exit 9 ;;',
            'esac',
        ].join('\n') + '\n');
        chmodSync(join(dir, 'gh'), 0o755);
        const out = join(dir, 'out');
        writeFileSync(out, '');
        const run = spawnSync('bash', ['-c', `PATH="$(cd "$STUB_DIR" && pwd):$PATH"\n${genRun}`], {
            encoding: 'utf8', env: { ...process.env, STUB_DIR: dir, GITHUB_OUTPUT: out, REPO: 'saiemgilani/game-on-paper-app', SHA: sha, GH_TOKEN: 'x' },
        });
        return { status: run.status, bumped: readFileSync(out, 'utf8').match(/^bumped=(.*)$/m)?.[1], stdout: run.stdout, stderr: run.stderr };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('deploy.yml purges every final game page after a CACHE_GENERATION bump', () => {
    test('the workflow still has the step this test runs, after the Worker is out', () => {
        expect(genRun).toMatch(/^set -euo pipefail\n/);
        expect(job(deploy, 'generation-bump')).toMatch(/\n {4}needs: deploy-web\n/);
        // the runs list needs actions: read once the job names its permissions
        expect(job(deploy, 'generation-bump')).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/);
    });
    test('the purge runs only on a bump, through purge-game-cache with tags=game-completed', () => {
        const j = job(deploy, 'purge-after-generation-bump');
        expect(j).toMatch(/\n {4}needs: generation-bump\n/);
        expect(j).toMatch(/\n {4}if: needs\.generation-bump\.outputs\.bumped == 'true'\n/);
        expect(j).toMatch(/\n {4}uses: \.\/\.github\/workflows\/purge-game-cache\.yml\n/);
        expect(j).toMatch(/\n {4}with:\n {6}tags: game-completed\n/);
        expect(j).toMatch(/\n {4}secrets: inherit/);
    });
});

describe.runIf(bash)('what the generation step decides (deploy.yml)', { timeout: 120_000 }, () => {
    test.each([
        ['a bump', { old0000: '# comment\n3\n', new0000: '# comment\n4\n' }, 'true'],
        ['the same value', { old0000: '3\n', new0000: '3\n' }, 'false'],
        // read as resources/python.ts reads it: comments, blank lines, spaces and CRLF are not the value
        ['a comment-only edit', { old0000: '# a\n3\n', new0000: '# a longer note\n\n  3  \r\n' }, 'false'],
        ['a bump under new comments', { old0000: '3\n', new0000: '# bumped: ESPN corrected finals\n4\r\n' }, 'true'],
    ])('%s: bumped=%s', (_, files, bumped) => {
        const r = decide(files, 'old0000');
        expect(r.stderr).toBe('');
        expect(r).toMatchObject({ status: 0, bumped });
    });
    test('with no earlier successful deploy nothing is purged, and the run says so', () => {
        const r = decide({ new0000: '4\n' }, undefined);
        expect(r).toMatchObject({ status: 0, bumped: 'false' });
        expect(r.stdout).toMatch(/^::notice::no earlier successful deploy/m);
    });
});

// the purge job's `if:`, evaluated for a run's inputs and the builder's exit code
const purgeJob = job(backfill, 'purge');
const purgeIf = purgeJob.match(/\n {4}if: >-\n((?: {6}.*\n)+)/)?.[1].replace(/\s+/g, ' ').trim() ?? '';
function purges(stale: boolean | null, dryRun: boolean | null, code: string) {
    const js = purgeIf.replace(/always\(\)/g, 'true').replace(/inputs\.stale/g, String(stale)).replace(/inputs\.dry_run/g, String(dryRun))
        .replace(/needs\.build\.outputs\.code/g, JSON.stringify(code));
    if (!/^[\w\s'"!=&|().,[\]]*$/.test(js)) throw new Error(`unexpected expression: ${js}`);
    const contains = (list: string[], v: string) => list.includes(v);
    // GitHub reads a null or empty result as false
    return Boolean(new Function('contains', 'fromJSON', `return (${js});`)(contains, JSON.parse));
}

describe('packs-backfill.yml purges every final game page once a --stale pass stops', () => {
    test('the builder hands its exit code to the purge job', () => {
        expect(backfill).toMatch(/\n {6}- name: Build packs from the API host\n {8}id: build\n/);
        expect(backfill).toMatch(/\n {10}echo "code=\$code" >> "\$GITHUB_OUTPUT"\n/);
        expect(job(backfill, 'build')).toMatch(/\n {4}outputs:\n {6}code: \$\{\{ steps\.build\.outputs\.code \}\}\n/);
    });
    test('the purge job runs purge-game-cache with tags=game-completed after the builder', () => {
        expect(purgeJob).toMatch(/\n {4}needs: build\n/);
        // without always() a builder that failed the build job (a traceback) would skip the purge
        expect(purgeIf).toMatch(/^always\(\) && /);
        expect(purgeJob).toMatch(/\n {4}uses: \.\/\.github\/workflows\/purge-game-cache\.yml\n/);
        expect(purgeJob).toMatch(/\n {4}with:\n {6}tags: game-completed\n/);
        expect(purgeJob).toMatch(/\n {4}secrets: inherit/);
    });
    test.each([
        // a stale pass that ran: finished, out of time, some games failed, a deploy mid-run, a traceback partway
        ...['0', '130', '4', '3', '1'].map((code) => [true, false, code, true] as const),
        // the builder never started: a refused login, another builder holding the lock; or the job never got a code
        [true, false, '2', false], [true, false, '75', false], [true, false, '', false],
        // the builder may still be running on the host: a dropped session, or a kill the job saw first
        [true, false, '255', false], [true, false, '137', false],
        // a dry run rewrites nothing; a plain or scheduled run (no inputs) rewrites no stale copy
        [true, true, '0', false], [false, false, '0', false], [null, null, '0', false],
    ])('stale=%s dry_run=%s builder exit %j: purge=%s', (stale, dryRun, code, want) => {
        expect(purges(stale, dryRun, code)).toBe(want);
    });
});

describe('purge-game-cache.yml can be called', () => {
    test('workflow_call takes the dispatch inputs, as strings defaulting to empty (an empty run is refused)', () => {
        const call = purge.match(/\n {2}workflow_call:\n((?: {4}.*\n)+)/)?.[1] ?? '';
        for (const name of ['tags', 'game_ids']) {
            expect(call).toMatch(new RegExp(`\\n {6}${name}:\\n {8}type: string\\n {8}required: false\\n {8}default: ""\\n`));
        }
    });
});
