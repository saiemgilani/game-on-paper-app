import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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

const bash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';

// ssh runs the remote command locally on the stdin it was given; curl records its arguments and answers like the endpoint
const STUBS = {
    ssh: '#!/usr/bin/env bash\nexec bash -c "${@: -1}"\n',
    curl: '#!/usr/bin/env bash\nprintf \'%s\\n\' "$@" > "$CURL_ARGS"\nprintf \'{"ok":true}\\n200\'\n',
};

/**
 * A dispatch as GitHub runs it: an input left out gets its default, and the step sees only what its env block maps in
 * (secrets as placeholders). Returns what curl was asked to send to /admin/api/purge-game.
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
    for (const [name, body] of Object.entries(STUBS)) {
        writeFileSync(join(dir, name), body);
        chmodSync(join(dir, name), 0o755);
    }
    const argsFile = join(dir, 'curl-args');
    writeFileSync(argsFile, '');
    // nothing from the outer environment may stand in for a variable the step does not map
    const outer = Object.fromEntries(Object.entries(process.env).filter(([k]) => !(k in stepEnv) && !['TAGS', 'GAME_IDS'].includes(k)));
    const run = spawnSync('bash', ['-c', `PATH="$(cd "$STUB_DIR" && pwd):$PATH"\n${stepRun}`], {
        encoding: 'utf8',
        env: { ...outer, ...env, STUB_DIR: dir, CURL_ARGS: argsFile },
    });
    const args = readFileSync(argsFile, 'utf8').split('\n');
    const sent = (p: string) => args.find((a) => a.startsWith(`${p}=`))?.slice(p.length + 1);
    return { status: run.status, tags: sent('tags'), ids: sent('ids'), user: args[args.indexOf('-u') + 1], stderr: run.stderr };
}

describe('purge-game-cache.yml inputs', () => {
    test('the workflow still has the inputs and the step this test runs', () => {
        expect(inputDefault('tags')).toBeDefined();
        expect(inputDefault('game_ids')).toBeDefined();
        // both inputs reach the purge step itself
        expect(stepEnv).toMatchObject({ TAGS: '${{ inputs.tags }}', GAME_IDS: '${{ inputs.game_ids }}' });
        expect(stepRun).toMatch(/^set -euo pipefail\n/);
        expect(stepRun).toMatch(/--data-urlencode \\"tags=/);
        expect(stepRun).toMatch(/admin\/api\/purge-game/);
    });
    test('no input defaults to a tag: an ids-only dispatch must not pick one up', () => {
        expect(inputDefault('tags')).toBe('');
    });
});

// a bash spawn takes seconds on a loaded Windows box
describe.runIf(bash)('what a dispatch asks the endpoint to purge (purge-game-cache.yml)', { timeout: 30_000 }, () => {
    test('the step runs end to end against the stubs, credentials from the secrets', () => {
        const r = dispatch({ game_ids: '401752759' });
        expect(r.stderr).toBe('');
        expect(r.status).toBe(0);
        expect(r.user).toBe('secret-admin_user:secret-admin_pass');
    });
    test('game ids alone: only those games, no tag', () => {
        expect(dispatch({ game_ids: '401752759' })).toMatchObject({ status: 0, tags: '', ids: '401752759' });
        expect(dispatch({ game_ids: '401752759, 401752738' })).toMatchObject({ status: 0, tags: '', ids: '401752759,401752738' });
        // the UI's empty tags box, sent explicitly
        expect(dispatch({ tags: '', game_ids: '401752759' })).toMatchObject({ status: 0, tags: '', ids: '401752759' });
        expect(dispatch({ tags: ' ', game_ids: '401752759' })).toMatchObject({ status: 0, tags: '', ids: '401752759' });
    });
    test('nothing given: every final game, as before', () => {
        expect(dispatch({})).toMatchObject({ status: 0, tags: 'game-completed', ids: '' });
        expect(dispatch({ tags: '', game_ids: '' })).toMatchObject({ status: 0, tags: 'game-completed', ids: '' });
    });
    test('tags given: exactly those, with or without ids', () => {
        expect(dispatch({ tags: 'league-flip' })).toMatchObject({ status: 0, tags: 'league-flip', ids: '' });
        expect(dispatch({ tags: 'game-completed', game_ids: '401752759' })).toMatchObject({ status: 0, tags: 'game-completed', ids: '401752759' });
        // the old workaround for the default still purges ids only
        expect(dispatch({ tags: ',', game_ids: '401752759' })).toMatchObject({ status: 0, tags: ',', ids: '401752759' });
    });
});
