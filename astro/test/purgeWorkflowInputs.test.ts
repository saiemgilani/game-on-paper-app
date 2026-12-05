import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

// purge-game-cache.yml turns its two workflow_dispatch inputs into the purge request. Game ids alone must purge only
// those games: the tags input once defaulted to game-completed, and GitHub fills an omitted input with its default,
// so `gh workflow run purge-game-cache.yml -f game_ids=…` purged every final game page as well.
const workflow = readFileSync(new URL('../../.github/workflows/purge-game-cache.yml', import.meta.url), 'utf8').replace(/\r/g, '');
const inputDefault = (name: string) => workflow.match(new RegExp(`\\n {6}${name}:\\n(?: {8}.*\\n)*? {8}default: "([^"]*)"`))?.[1];
// the step's own shell, from reading the inputs to the line that reports what it will purge
const resolveShell = workflow.match(/\n +tags=\$\(echo "\$TAGS"[\s\S]*?echo "purging tags=\[\$tags\] ids=\[\$ids\]"\n/)?.[0] ?? '';
const bash = spawnSync('bash', ['-c', 'echo ok'], { encoding: 'utf8' }).stdout?.trim() === 'ok';

/** A dispatch as GitHub runs it: an input left out gets its default. */
function dispatch(given: { tags?: string; game_ids?: string }) {
    const env = { ...process.env, TAGS: given.tags ?? inputDefault('tags'), GAME_IDS: given.game_ids ?? inputDefault('game_ids') };
    const run = spawnSync('bash', ['-euo', 'pipefail', '-c', resolveShell], { encoding: 'utf8', env });
    const m = run.stdout.match(/^purging tags=\[(.*)\] ids=\[(.*)\]$/m);
    return { status: run.status, tags: m?.[1], ids: m?.[2] };
}

describe('purge-game-cache.yml inputs', () => {
    test('the workflow still has the inputs and the shell this test reads', () => {
        expect(inputDefault('tags')).toBeDefined();
        expect(inputDefault('game_ids')).toBeDefined();
        expect(resolveShell).toMatch(/game-completed/);
        expect(workflow).toMatch(/TAGS: \$\{\{ inputs\.tags \}\}/);
        expect(workflow).toMatch(/GAME_IDS: \$\{\{ inputs\.game_ids \}\}/);
    });
    test('no input defaults to a tag: an ids-only dispatch must not pick one up', () => {
        expect(inputDefault('tags')).toBe('');
    });
});

// a bash spawn takes seconds on a loaded Windows box
describe.runIf(bash)('what a dispatch purges (purge-game-cache.yml)', { timeout: 30_000 }, () => {
    test('game ids alone: only those games, no tag', () => {
        expect(dispatch({ game_ids: '401752759' })).toEqual({ status: 0, tags: '', ids: '401752759' });
        expect(dispatch({ game_ids: '401752759, 401752738' })).toEqual({ status: 0, tags: '', ids: '401752759,401752738' });
        // the UI's empty tags box, sent explicitly
        expect(dispatch({ tags: '', game_ids: '401752759' })).toEqual({ status: 0, tags: '', ids: '401752759' });
        expect(dispatch({ tags: ' ', game_ids: '401752759' })).toEqual({ status: 0, tags: '', ids: '401752759' });
    });
    test('nothing given: every final game, as before', () => {
        expect(dispatch({})).toEqual({ status: 0, tags: 'game-completed', ids: '' });
        expect(dispatch({ tags: '', game_ids: '' })).toEqual({ status: 0, tags: 'game-completed', ids: '' });
    });
    test('tags given: exactly those, with or without ids', () => {
        expect(dispatch({ tags: 'league-flip' })).toEqual({ status: 0, tags: 'league-flip', ids: '' });
        expect(dispatch({ tags: 'game-completed', game_ids: '401752759' })).toEqual({ status: 0, tags: 'game-completed', ids: '401752759' });
        // the old workaround for the default still purges ids only
        expect(dispatch({ tags: ',', game_ids: '401752759' })).toEqual({ status: 0, tags: ',', ids: '401752759' });
    });
});
