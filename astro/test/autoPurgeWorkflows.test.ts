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
/** a top-level job's block (two-space indent), header included, through to the next job or the end */
const job = (wf: string, name: string) => wf.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [\\w-]+:\\n|\\n*$)`))?.[0] ?? '';
/** a step's run script, unindented */
const runOf = (block: string, step: string) => {
    const s = block.match(new RegExp(`\\n {6}- name: ${step}\\n([\\s\\S]*?)(?=\\n {6}- |$)`))?.[1] ?? '';
    return (s.match(/ {8}run: \|\n((?: {10}.*\n?|\n)+)/)?.[1] ?? '').replace(/^ {10}/gm, '');
};

const genJob = job(deploy, 'generation-bump');
const genRun = runOf(genJob, 'CACHE_GENERATION since the last deploy');
// the step pipes through jq and base64 as ubuntu-latest does
const bash = spawnSync('bash', ['-c', 'command -v jq >/dev/null && command -v base64 >/dev/null && echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';

type Job = { name: string; conclusion: string; steps?: { name: string }[] };
type Run = { id: number; sha: string; conclusion: string; jobs?: Job[]; branch?: string };
/**
 * Run the step with `gh` answering like the API: `runs` are the earlier completed deploy runs, newest first, each with
 * its jobs' conclusions (none for a run from before the check existed) and its branch (main unless it says otherwise);
 * `files` is python/CACHE_GENERATION at each sha (a sha without one is a 404). `--jq` is applied as gh applies it.
 * Returns the exit status, `bumped` and output.
 */
function decide(runs: Run[] | null, files: Record<string, string>, sha = 'new0000', fail: Record<string, string> = {}) {
    const dir = mkdtempSync(join(tmpdir(), 'gop-gen-'));
    try {
        const put = (name: string, v: unknown) => writeFileSync(join(dir, name), JSON.stringify(v));
        // the run in progress is listed too (stricter than status=completed, which omits it): the step must skip it
        // null: the runs list itself fails
        // listed newest-created first, as the API lists them; started in order unless a run says otherwise
        const started = (r: Run & { started?: number }, i: number) => new Date(Date.UTC(2026, 11, 1) + (r.started ?? 1000 - i) * 60_000).toISOString();
        if (runs) put('runs.json', { workflow_runs: [{ id: 999, head_sha: sha, head_branch: 'main', conclusion: null, run_started_at: started({ started: 2000 } as never, 0) },
            ...runs.map((r, i) => ({ id: r.id, head_sha: r.sha, head_branch: r.branch ?? 'main', conclusion: r.conclusion, run_started_at: started(r, i) }))] });
        for (const r of runs ?? []) put(`jobs-${r.id}.json`, { jobs: r.jobs ?? [{ name: 'deploy-web', conclusion: r.conclusion }] });
        for (const [ref, msg] of Object.entries(fail)) writeFileSync(join(dir, `gen-${ref}.json.err`), msg);
        // the contents API wraps its base64 at 60 columns
        for (const [ref, body] of Object.entries(files)) put(`gen-${ref}.json`, { content: Buffer.from(body).toString('base64').replace(/.{60}/g, '$&\n') });
        writeFileSync(join(dir, 'gh'), [
            '#!/usr/bin/env bash',
            'f=""',
            'case "$2" in',
            // every completed deploy run, whatever its branch: the step itself keeps main's (only main deploys production)
            '  */actions/workflows/deploy.yml/runs\\?status=completed\\&per_page=100) f=runs.json ;;',
            '  */actions/runs/*/jobs\\?per_page=100) id=${2#*/actions/runs/}; f=jobs-${id%%/*}.json ;;',
            '  */contents/python/CACHE_GENERATION\\?ref=*) f=gen-${2##*ref=}.json ;;',
            '  *) echo "unexpected gh call: $*" >&2; exit 9 ;;',
            'esac',
            '[ ! -f "$STUB_DIR/$f.err" ] || { echo "gh: $(cat "$STUB_DIR/$f.err")" >&2; exit 1; }',
            '[ -f "$STUB_DIR/$f" ] || { echo "gh: Not Found (HTTP 404)" >&2; exit 1; }',
            // tr: a Windows jq ends its lines with CRLF; gh on the runner does not
            'if [ "$3" = --jq ]; then jq -r "$4" "$STUB_DIR/$f" | tr -d "\\r"; else cat "$STUB_DIR/$f"; fi',
        ].join('\n') + '\n');
        chmodSync(join(dir, 'gh'), 0o755);
        const out = join(dir, 'out');
        writeFileSync(out, '');
        const run = spawnSync('bash', ['-c', `PATH="$(cd "$STUB_DIR" && pwd):$PATH"\n${genRun}`], {
            encoding: 'utf8',
            env: { ...process.env, STUB_DIR: dir, GITHUB_OUTPUT: out, REPO: 'saiemgilani/game-on-paper-app', SHA: sha, RUN_ID: '999', GH_TOKEN: 'x' },
        });
        return { status: run.status, bumped: readFileSync(out, 'utf8').match(/^bumped=(.*)$/m)?.[1], stdout: run.stdout, stderr: run.stderr };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
/** an earlier run with this job: its check succeeded, recorded a bump when its purge ran, and the purge ended as given */
const settled = (id: number, sha: string, purgeConclusion = 'skipped', conclusion = 'success', bumped = purgeConclusion !== 'skipped'): Run =>
    ({ id, sha, conclusion, jobs: [
        { name: 'deploy-web', conclusion: 'success' },
        { name: 'generation-bump', conclusion: 'success', steps: [{ name: 'Set up job' }, { name: 'CACHE_GENERATION since the last deploy' }, { name: `bumped=${bumped}` }] },
        { name: bumped ? 'purge-after-generation-bump / purge' : 'purge-after-generation-bump', conclusion: purgeConclusion },
    ] });

describe('deploy.yml purges every final game page after a CACHE_GENERATION bump', () => {
    test('the workflow still has the step this test runs, after the Worker is out, and hands its answer on', () => {
        expect(genRun).toMatch(/^set -euo pipefail\n/);
        expect(genJob).toMatch(/\n {4}needs: deploy-web\n/);
        // the runs and jobs lists need actions: read once the job names its permissions
        expect(genJob).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/);
        expect(genJob).toMatch(/\n {4}outputs:\n {6}bumped: \$\{\{ steps\.gen\.outputs\.bumped \}\}\n/);
        expect(genJob).toMatch(/\n {6}- name: CACHE_GENERATION since the last deploy\n {8}id: gen\n/);
        expect(genJob).toMatch(/\n {10}RUN_ID: \$\{\{ github\.run_id \}\}\n/);
        // the decision a later deploy reads back
        expect(genJob).toMatch(/\n {6}- name: bumped=\$\{\{ steps\.gen\.outputs\.bumped \}\}\n {8}run: "true"\n/);
    });
    test('the purge runs only on a bump, through purge-game-cache with tags=game-completed', () => {
        const j = job(deploy, 'purge-after-generation-bump');
        expect(j).toMatch(/\n {4}needs: generation-bump\n/);
        expect(j).toMatch(/\n {4}if: needs\.generation-bump\.outputs\.bumped == 'true'\n/);
        expect(j).toMatch(/\n {4}uses: \.\/\.github\/workflows\/purge-game-cache\.yml\n/);
        expect(j).toMatch(/\n {4}with:\n {6}tags: game-completed\n/);
        expect(j).toMatch(/\n {4}secrets: inherit/);
    });
    test('the jobs that ship production run in the main-only environment the main-only scan relies on', () => {
        // a dispatch from another branch stops at these jobs, so its run shipped nothing and the scan leaves it out
        for (const name of ['deploy-web', 'deploy-api', 'smoke-api']) expect(job(deploy, name)).toMatch(/\n {4}environment: production\n/);
        expect(genRun).toMatch(/select\(\.id != \$RUN_ID and \.head_branch == \\"main\\"\)/);
        // the purges read the same SSH and admin secrets from 'ops'
        expect(job(purge, 'purge')).toMatch(/\n {4}environment: ops\n/);
        expect(job(backfill, 'build')).toMatch(/\n {4}environment: ops\n/);
    });
});

describe.runIf(bash)('what the generation step decides (deploy.yml)', { timeout: 120_000 }, () => {
    test.each([
        ['a bump', { old0000: '# comment\n3\n', new0000: '# comment\n4\n' }, 'true'],
        ['the same value', { old0000: '3\n', new0000: '3\n' }, 'false'],
        // read as resources/python.ts reads it: comments, blank lines, spaces and CRLF are not the value
        ['a comment-only edit', { old0000: `# ${'a long note '.repeat(12)}\n3\n`, new0000: '# a longer note\n\n  3  \r\n' }, 'false'],
        ['a bump under new comments', { old0000: '3\n', new0000: '# bumped: ESPN corrected finals\n4\r\n' }, 'true'],
        // no value reads as 0, as the Worker reads it
        ['no value, then an explicit 0', { old0000: '# none yet\n', new0000: '0\n' }, 'false'],
    ])('%s: bumped=%s', (_, files, bumped) => {
        const r = decide([settled(5, 'old0000')], files);
        expect(r.stderr).toBe('');
        expect(r).toMatchObject({ status: 0, bumped });
        // compared with the settled run, not purged for want of one
        expect(r.stdout).toMatch(/^CACHE_GENERATION \S+ at old0000$/m);
        expect(r.stdout).not.toMatch(/no settled deploy/);
    });
    test('a run that went red elsewhere after its purge succeeded is the baseline: no second purge', () => {
        const r = decide([settled(5, 'red0000', 'success', 'failure'), settled(4, 'old0000')], { old0000: '3\n', red0000: '4\n', new0000: '4\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'false' });
        expect(r.stdout).toMatch(/at red0000/);
    });
    test('a run whose purge failed, was cancelled or timed out, or that stopped before the check, is not: the next deploy purges', () => {
        for (const latest of [settled(5, 'red0000', 'failure', 'failure'), settled(5, 'red0000', 'cancelled', 'cancelled'),
            settled(5, 'red0000', 'timed_out', 'failure'),
            // cancelled after the check said bumped=true: the purge never ran
            settled(5, 'red0000', 'skipped', 'cancelled', true),
            { id: 5, sha: 'red0000', conclusion: 'failure', jobs: [{ name: 'deploy-web', conclusion: 'failure' }, { name: 'generation-bump', conclusion: 'skipped' }] }]) {
            const r = decide([latest, settled(4, 'old0000')], { old0000: '3\n', red0000: '4\n', new0000: '4\n' });
            expect(r).toMatchObject({ status: 0, bumped: 'true' });
            expect(r.stdout).toMatch(/^CACHE_GENERATION 3 at old0000$/m);
        }
    });
    test('a revert to the settled value after an unsettled bump still purges the pages that bump cached', () => {
        const r = decide([settled(5, 'red0000', 'failure', 'failure'), settled(4, 'old0000')], { old0000: '3\n', red0000: '4\n', new0000: '3\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'true' });
        expect(r.stdout).toMatch(/^CACHE_GENERATION 4 at red0000$/m);
    });
    test('a run from before the check existed counts when it succeeded', () => {
        const r = decide([{ id: 5, sha: 'bad0000', conclusion: 'failure' }, { id: 4, sha: 'old0000', conclusion: 'success' }],
            { old0000: '4\n', bad0000: '4\n', new0000: '4\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'false' });
        expect(r.stdout).toMatch(/^CACHE_GENERATION 4 at old0000$/m);
    });
    test('with no settled deploy to compare with it purges, so that run settles, and warns', () => {
        const r = decide([{ id: 5, sha: 'bad0000', conclusion: 'failure' }], { bad0000: '4\n', new0000: '4\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'true' });
        expect(r.stdout).toMatch(/^::warning::no settled deploy/m);
    });
    test('a past value that is gone (404) purges once rather than failing every deploy', () => {
        // the baseline's file is a 404 (a sha force-pushed away)
        const r = decide([settled(5, 'gone000')], { new0000: '4\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'true' });
        expect(r.stdout).toMatch(/^::warning::CACHE_GENERATION at gone000 is gone/m);
    });
    test('any other failure reading a past value fails the step and decides nothing', () => {
        const r = decide([settled(5, 'err0000')], { new0000: '4\n' }, 'new0000', { err0000: 'HTTP 502' });
        expect(r.status).not.toBe(0);
        expect(r.bumped).toBeUndefined();
    });
    test('a run that never started (superseded while pending) is neither settled nor compared', () => {
        const r = decide([{ id: 6, sha: 'skip000', conclusion: 'cancelled', jobs: [] }, settled(5, 'old0000')], { old0000: '3\n', skip000: '9\n', new0000: '3\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'false' });
        expect(r.stdout).not.toMatch(/skip000/);
    });
    test('a re-run of an old deploy counts from when it started: the next deploy compares with what it shipped', () => {
        // old0000 (3) was re-run after mid0000 (4) settled: production went back to 3, and the pages cached then are 3's
        const r = decide([settled(6, 'mid0000'), { ...settled(5, 'old0000', 'success'), started: 5000 } as Run], { old0000: '3\n', mid0000: '4\n', new0000: '4\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'true' });
        expect(r.stdout).toMatch(/^CACHE_GENERATION 3 at old0000$/m);
    });
    test('a run from another branch is neither settled nor compared: only main deploys production', () => {
        // a newer, fully settled run on a branch (workflow_dispatch from a PR branch) with a different value
        const r = decide([{ ...settled(6, 'br00000'), branch: 'feat/x' }, settled(5, 'old0000')], { old0000: '3\n', br00000: '4\n', new0000: '3\n' });
        expect(r).toMatchObject({ status: 0, bumped: 'false' });
        expect(r.stdout).toMatch(/^CACHE_GENERATION 3 at old0000$/m);
        expect(r.stdout).not.toMatch(/br00000/);
        // with only branch runs there is no settled main deploy: it purges and warns
        const only = decide([{ ...settled(5, 'br00000'), branch: 'feat/x' }], { br00000: '3\n', new0000: '3\n' });
        expect(only).toMatchObject({ status: 0, bumped: 'true' });
        expect(only.stdout).toMatch(/^::warning::no settled deploy/m);
    });
    test('a runs list it cannot read fails the step and decides nothing', () => {
        const r = decide(null, { new0000: '4\n' });
        expect(r.status).not.toBe(0);
        expect(r.bumped).toBeUndefined();
    });
});

// the build step writes the builder's exit and whether it built a copy; the purge job's `if:` reads both
const buildJob = job(backfill, 'build');
const buildRun = runOf(buildJob, 'Build packs from the API host');
const rewroteLine = buildRun.split('\n').find((l) => l.startsWith('rewrote=false;')) ?? '';
function rewrote(log: string) {
    const dir = mkdtempSync(join(tmpdir(), 'gop-built-'));
    try {
        writeFileSync(join(dir, 'build.log'), log);
        return spawnSync('bash', ['-c', `${rewroteLine}\necho "$rewrote"`], { cwd: dir, encoding: 'utf8' }).stdout.trim();
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}
const purgeJob = job(backfill, 'purge');
const purgeIf = purgeJob.match(/\n {4}if: >-\n((?: {6}.*\n)+)/)?.[1].replace(/\s+/g, ' ').trim() ?? '';
function purges(stale: boolean | null, dryRun: boolean | null, built: boolean, code: string) {
    const js = purgeIf.replace(/always\(\)/g, 'true').replace(/inputs\.stale/g, String(stale)).replace(/inputs\.dry_run/g, String(dryRun))
        .replace(/needs\.build\.outputs\.rewrote/g, JSON.stringify(String(built))).replace(/needs\.build\.outputs\.code/g, JSON.stringify(code));
    if (!/^[\w\s'"!=&|().,[\]]*$/.test(js)) throw new Error(`unexpected expression: ${js}`);
    // GitHub reads a null or empty result as false
    return Boolean(new Function(`return (${js});`)());
}

describe('packs-backfill.yml reads its leagues and seasons', () => {
    // the checks at the top of the build step, alone: what they let through is all the remote command ever sees
    const checks = buildRun.match(/^\[\[ "\$LEAGUES"[\s\S]*?(?=\n\[\[ "\$WINDOW")/m)?.[0] ?? '';
    const accepts = (LEAGUES: string, SEASONS = '') => spawnSync('bash', ['-ec', checks], { env: { ...process.env, LEAGUES, SEASONS } }).status === 0;
    test.runIf(bash)('football and basketball leagues, and nothing a shell would read', () => {
        expect(checks).toContain('leagues: cfb, nfl, nba');
        for (const l of ['cfb,nfl', 'nba', 'nba,wnba,mbb,wbb']) expect(accepts(l), l).toBe(true);
        for (const l of ['', 'nhl', 'nba,', 'nba wbb', "nba'; id; '"]) expect(accepts(l), l).toBe(false);
        for (const s of ['', '2026-2004', '2026,2025', '2027']) expect(accepts('nba', s), s).toBe(true);
        for (const s of ['26', '2026-', "2026'; id; '"]) expect(accepts('nba', s), s).toBe(false);
    });
    test('the schedule builds football alone', () => {
        expect(buildJob).toMatch(/\n {10}LEAGUES: \$\{\{ inputs\.leagues \|\| 'cfb,nfl' \}\}\n/);
    });
});

describe('packs-backfill.yml purges every final game page once a --stale pass that built a copy stops', () => {
    test('the builder hands its exit code and whether it built a copy to the purge job', () => {
        expect(buildJob).toMatch(/\n {6}- name: Build packs from the API host\n {8}id: build\n/);
        expect(buildRun).toMatch(/\necho "code=\$code" >> "\$GITHUB_OUTPUT"\n/);
        expect(buildRun).toMatch(/\necho "rewrote=\$rewrote" >> "\$GITHUB_OUTPUT"\n/);
        expect(buildJob).toMatch(/\n {4}outputs:\n {6}code: \$\{\{ steps\.build\.outputs\.code \}\}\n {6}rewrote: \$\{\{ steps\.build\.outputs\.rewrote \}\}\n/);
    });
    test('the purge job runs purge-game-cache with tags=game-completed after the builder, whatever its result', () => {
        expect(purgeJob).toMatch(/\n {4}needs: build\n/);
        // without always() a builder that failed the build job (a traceback, a refused login) would skip the purge
        expect(purgeIf).toMatch(/^always\(\) && /);
        expect(purgeJob).toMatch(/\n {4}uses: \.\/\.github\/workflows\/purge-game-cache\.yml\n/);
        expect(purgeJob).toMatch(/\n {4}with:\n {6}tags: game-completed\n/);
        expect(purgeJob).toMatch(/\n {4}secrets: inherit/);
    });
    test.runIf(bash).each([
        // build_packs.py's batch lines: `<league>: <season> <id>:<state>,... | built N failed M of K`
        ['2026-12-12T08:00:00Z cfb: 2025 401752759:built,401752738:fresh | built 1 failed 0 of 40\n', 'true'],
        ['2026-12-12T08:00:00Z nfl: 2024 401671789:failed,401671790:built | built 3 failed 1 of 9\n', 'true'],
        ['2026-12-12T08:00:00Z cfb: 2025 401752759:fresh,401752738:failed | built 0 failed 1 of 40\n', 'false'],
        // a request whose answer was lost may have written its batch
        ['2026-12-12T08:00:00Z cfb: batch 401752759.. failed: timed out; this league stops\n', 'true'],
        // a retried request may have written its batch before its answer was lost; the retry then reads it as fresh
        ['2026-12-12T08:00:00Z admin API: HTTP Error 502: Bad Gateway; retry 1 of 3\n2026-12-12T08:01:00Z cfb: 2025 401752759:fresh | built 0 failed 0 of 1\n', 'true'],
        // the summary line alone is no rewrite
        ['2026-12-12T08:00:00Z cfb: copies for 40/40 finals (100.0%; 0 without pbp skipped), built 0, failed 0\n', 'false'],
        ['', 'false'],
    ])('a log %j: rewrote=%s', (log, want) => {
        expect(rewrote(log)).toBe(want);
    });
    test.each<[boolean | null, boolean | null, boolean, string, boolean]>([
        // a stale pass that built a copy and whose builder has stopped: done, out of time, some games failed, a deploy
        // mid-run, a traceback, a login refused partway, a kill
        ...['0', '130', '4', '3', '1', '2', '137'].map((code): [boolean, boolean, boolean, string, boolean] => [true, false, true, code, true]),
        // it built nothing: outside its window, every copy fresh, another builder holding the lock
        [true, false, false, '130', false], [true, false, false, '0', false], [true, false, false, '75', false],
        // the builder may still be running on the host: a dropped session, or no exit code at all
        [true, false, true, '255', false], [true, false, true, '', false],
        // a dry run rewrites nothing; a plain or scheduled run (no inputs) rewrites no stale copy
        [true, true, true, '0', false], [false, false, true, '0', false], [null, null, true, '0', false],
    ])('stale=%s dry_run=%s built=%s exit %j: purge=%s', (stale, dryRun, built, code, want) => {
        expect(purges(stale, dryRun, built, code)).toBe(want);
    });
});

describe('purge-game-cache.yml can be called', () => {
    test('workflow_call takes the dispatch inputs, as strings defaulting to empty (an empty run is refused)', () => {
        const call = purge.match(/\n {2}workflow_call:\n((?: {4}.*\n)+)/)?.[1] ?? '';
        for (const name of ['tags', 'game_ids']) {
            expect(call).toMatch(new RegExp(`\\n {6}${name}:\\n {8}type: string\\n {8}required: false\\n {8}default: ""\\n`));
        }
        // the purge step reads `inputs`, which a call fills; `github.event.inputs` would be empty there
        expect(purge).toMatch(/\n {10}TAGS: \$\{\{ inputs\.tags \}\}\n {10}GAME_IDS: \$\{\{ inputs\.game_ids \}\}\n/);
    });
});
