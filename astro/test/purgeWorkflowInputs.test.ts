import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

// purge-game-cache.yml turns its two workflow_dispatch inputs into the purge request. Game ids alone must purge only
// those games: the tags input once defaulted to game-completed, and GitHub fills an omitted input with its default,
// so `gh workflow run purge-game-cache.yml -f game_ids=…` purged every final game page as well.
const workflow = readFileSync(new URL('../../.github/workflows/purge-game-cache.yml', import.meta.url), 'utf8').replace(/\r/g, '');
const inputDefault = (name: string) => workflow.match(new RegExp(`\\n {6}${name}:\\n(?: {8}.*\\n)*? {8}default: "([^"]*)"`))?.[1];

// the purge step as written: its env block and its whole run script, ssh and curl included
const step = workflow.match(/\n {6}- name: Purge via the API host\n([\s\S]*?)(?=\n {6}- |\n*$)/)?.[1] ?? '';
const stepEnv = Object.fromEntries([...(step.match(/\n? {8}env:\n((?: {10}.*\n)+)/)?.[1] ?? '').matchAll(/^ {10}(\w+): (.*)$/gm)].map((m) => [m[1], m[2].trim()]));
const stepRun = (step.match(/ {8}run: \|\n((?: {10}.*\n?|\n)+)/)?.[1] ?? '').replace(/^ {10}/gm, '');

// the step pipes the endpoint's answer through jq: ubuntu-latest has both
const bash = spawnSync('bash', ['-c', 'command -v jq >/dev/null && echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';
// a refused dispatch stops before ssh, curl and jq: it needs bash alone
const bashOnly = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';
const PURGE_URL = 'https://gameonpaper.com/admin/api/purge-game';

// ssh records its arguments and runs the remote command locally on the stdin it was given; curl records its
// arguments and answers like the endpoint, with the status line only when asked for one with -w
const STUBS = {
    ssh: [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "$@" > "$SSH_ARGS"',
        'exec bash -c "${@: -1}"',
    ].join('\n'),
    curl: [
        '#!/usr/bin/env bash',
        'printf "%s\\n" "$@" > "$CURL_ARGS"',
        'printf "%s" \'{"ok":true}\'',
        'for a in "$@"; do if [ "$a" = -w ]; then printf "\\n200"; fi; done',
    ].join('\n'),
};

/**
 * A dispatch as GitHub runs it: an input left out gets its default, and the step sees only what its env block maps in
 * (secrets as placeholders). Returns what ssh and curl were asked to do.
 */
function dispatch(given: { tags?: string; game_ids?: string }) {
    const inputs: Record<string, string | undefined> = { tags: given.tags ?? inputDefault('tags'), game_ids: given.game_ids ?? inputDefault('game_ids') };
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(stepEnv)) {
        const input = v.match(/^\$\{\{ inputs\.(\w+) \}\}$/);
        const secret = v.match(/^\$\{\{ secrets\.(\w+) \}\}$/);
        if (input) env[k] = inputs[input[1]] ?? '';
        else if (secret) env[k] = `secret-${secret[1].toLowerCase()}`;
        else throw new Error(`unexpected env value for ${k}: ${v}`);
    }
    const dir = mkdtempSync(join(tmpdir(), 'gop-purge-'));
    try {
        for (const [name, body] of Object.entries(STUBS)) {
            writeFileSync(join(dir, name), `${body}\n`);
            chmodSync(join(dir, name), 0o755);
        }
        const curlFile = join(dir, 'curl-args');
        const sshFile = join(dir, 'ssh-args');
        writeFileSync(curlFile, '');
        writeFileSync(sshFile, '');
        // nothing from the outer environment may stand in for a variable the step does not map
        const outer = { ...process.env };
        for (const k of Object.keys(outer)) if (k in stepEnv || ['TAGS', 'GAME_IDS'].includes(k)) Reflect.deleteProperty(outer, k);
        const run = spawnSync('bash', ['-c', `PATH="$(cd "$STUB_DIR" && pwd):$PATH"\n${stepRun}`], {
            encoding: 'utf8',
            env: { ...outer, ...env, STUB_DIR: dir, CURL_ARGS: curlFile, SSH_ARGS: sshFile },
        });
        const curl = readFileSync(curlFile, 'utf8').split('\n').filter(Boolean);
        const sent = (p: string) => curl.find((a) => a.startsWith(`${p}=`))?.slice(p.length + 1);
        return {
            status: run.status, stdout: run.stdout, stderr: run.stderr, tags: sent('tags'), ids: sent('ids'),
            curl, ssh: readFileSync(sshFile, 'utf8').split('\n').filter(Boolean),
        };
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe('purge-game-cache.yml inputs', () => {
    test('the workflow still has the inputs and the step this test runs', () => {
        expect(inputDefault('tags')).toBeDefined();
        expect(inputDefault('game_ids')).toBeDefined();
        // both inputs reach the purge step itself
        expect(stepEnv).toMatchObject({ TAGS: '${{ inputs.tags }}', GAME_IDS: '${{ inputs.game_ids }}' });
        expect(stepRun).toMatch(/^set -euo pipefail\n/);
        expect(stepRun).toMatch(/--data-urlencode \\"tags=/);
    });
    // the suites below skip without bash (and jq): on CI that must be a failure, not a quiet green
    test.runIf(!!process.env.CI)('CI has bash and jq, so the dispatch suites run there', () => {
        expect({ bash, bashOnly }).toEqual({ bash: true, bashOnly: true });
    });
    test('no input defaults to a tag: an ids-only dispatch must not pick one up', () => {
        expect(inputDefault('tags')).toBe('');
    });
});

// a bash spawn takes seconds on a loaded Windows box
describe.runIf(bash)('what a dispatch asks the endpoint to purge (purge-game-cache.yml)', { timeout: 120_000 }, () => {
    test('the step runs end to end: ssh to the API host from the secrets, a GET to the endpoint', () => {
        const r = dispatch({ game_ids: '401752759' });
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
        expect(r.ssh[r.ssh.indexOf('-p') + 1]).toBe('secret-port');
        expect(r.ssh).toContain('secret-api_username@secret-api_host');
        expect(r.curl[r.curl.indexOf('-u') + 1]).toBe('secret-admin_user:secret-admin_pass');
        // the endpoint reads tags and ids from the query string: without --get curl would POST them as a form
        expect(r.curl).toContain('--get');
        expect(r.curl).toContain('-w');
        expect(r.curl.at(-1)).toBe(PURGE_URL);
    });
    // one dispatch per case: each spawns bash
    test.each([
        // game ids alone: only those games, no tag
        [{ game_ids: '401752759' }, '', '401752759'],
        [{ game_ids: '401752759, 401752738' }, '', '401752759,401752738'],
        // the UI's empty or blank tags box, sent explicitly
        [{ tags: '', game_ids: '401752759' }, '', '401752759'],
        [{ tags: ' ', game_ids: '401752759' }, '', '401752759'],
        // tags given: exactly those, with or without ids
        [{ tags: 'league-flip' }, 'league-flip', ''],
        [{ tags: 'game-completed', game_ids: '401752759' }, 'game-completed', '401752759'],
        // the old workaround for the default still purges ids only
        [{ tags: ',', game_ids: '401752759' }, '', '401752759'],
        // a stray comma or tab beside a real value still purges exactly that value
        [{ game_ids: ',401752759' }, '', '401752759'],
        [{ tags: 'league-flip,' }, 'league-flip', ''],
        // one id or tag per line (a list piped from a file): each is its own value, none is joined to its neighbor
        [{ game_ids: '401752759\n401752738\n' }, '', '401752759,401752738'],
        [{ tags: 'league-flip', game_ids: '401752759\r\n401752738,401752740' }, 'league-flip', '401752759,401752738,401752740'],
        [{ tags: 'scoreboard\nmatchup', game_ids: '401752759' }, 'scoreboard,matchup', '401752759'],
        // echo would swallow these as its own options
        [{ tags: '-n', game_ids: '401752759' }, '-n', '401752759'],
        [{ game_ids: '401752759,\t401752738' }, '', '401752759,401752738'],
    ])('%j sends tags=%j ids=%j', (given, tags, ids) => {
        expect(dispatch(given)).toMatchObject({ status: 0, tags, ids });
    });
});

describe.runIf(bashOnly)('a dispatch with nothing to purge is refused (purge-game-cache.yml)', { timeout: 120_000 }, () => {
    // Nothing to purge once meant "every final game": on 2026-12-11 an id list that came out empty
    // (`-f game_ids=""`) purged every final game page. The run must fail before it reaches the API host.
    test.each([
        [{}],
        [{ tags: '', game_ids: '' }],
        [{ game_ids: '' }],
        [{ tags: ' ', game_ids: '  ' }],
        // a script that joined an empty id list
        [{ game_ids: ',' }],
        [{ tags: ',', game_ids: ' , ' }],
        [{ tags: '\t', game_ids: '\t' }],
        [{ tags: '\n', game_ids: ' ,\n, ' }],
    ])('%j fails and asks the endpoint for nothing', (given) => {
        const r = dispatch(given);
        expect(r.status).toBe(1);
        expect(r.stdout).toMatch(/^::error::tags and game_ids are both empty: nothing purged/m);
        expect(r.ssh).toEqual([]);
        expect(r.curl).toEqual([]);
    });
});
