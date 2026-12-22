import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { compareGame, gameState, liveGameIds, pageSample } from '../scripts/lib/game-freshness.mjs';
import { SMOKE_ROUTES } from '../scripts/lib/smoke-checks.mjs';

test('a stable final requires both visits to agree with the ESPN home and away scores', () => {
    const title = SMOKE_ROUTES.find(r => r.path === '/game/401856682')!.expect;
    const build = '19e8bb7b74c069e338c79eb089d0155fd5886d12-51064130640';
    const page = pageSample({ status: 200, headers: { age: '32', 'set-cookie': 'private' },
        body: title + '<p>App version: ' + build + '</p>' });
    expect(page).toEqual({ status: 200, challenged: false, away: 23, home: 24, version: build, age: '32', cache: null });
    const final = { state: 'post', away: 23, home: 24 };
    expect(compareGame(final, final, [page, page])).toBe('scores match');
    expect(compareGame(final, final, [page, { ...page, home: 23 }])).toBe('score mismatch');
    expect(compareGame(final, final, [page])).toBe('unknown');
    expect(compareGame({ ...final, state: 'in' }, final, [page, page])).toBe('state changed');
    const live = { ...final, state: 'in', period: 3, clock: '0:12' };
    expect(compareGame(live, { ...live, period: 4 }, [page, page])).toBe('state changed');
    expect(compareGame(live, { ...live, clock: '0:09' }, [page, page])).toBe('state changed');
    expect(compareGame(final, final, [page, { status: 200 }])).toBe('unmeasured');
    expect(compareGame(final, final, [page, pageSample({ status: 403,
        headers: { 'cf-mitigated': 'challenge' }, body: '' })])).toBe('challenged');
});

test('December 22 NFL summary preserves home and away independent of competition order', () => {
    const id = '401873139';
    const summary = { header: { competitions: [{ id, competitors: [
        { homeAway: 'home', score: '20' }, { homeAway: 'away', score: '23' },
    ], status: { type: { state: 'post' } } }] } };
    expect(gameState(summary, id)).toMatchObject({ away: 23, home: 20, state: 'post' });
    expect(gameState(summary, '401772944')).toBeNull();
    expect(gameState(null, id)).toBeNull();
    summary.header.competitions[0].status.type.state = 'in';
    expect(gameState(summary, id)).toBeNull(); // cannot establish a stable live interval without period and clock
});

test('NBA pages from both captured sources agree with the final and identify the requested game', () => {
    const final = { state: 'post', away: 95, home: 120 };
    const pages = ['game-data-api', 'game-processor'].map(name => {
        const body = readFileSync(new URL(`./nba/__byte_identity__/${name}.html`, import.meta.url), 'utf8');
        const response = { status: 200, headers: {}, body };
        expect(pageSample(response, '/nba/game/401910168')).not.toHaveProperty('away');
        return pageSample(response, '/nba/game/401766458');
    });
    expect(compareGame(final, final, pages)).toBe('scores match');
    expect(compareGame(final, final, [pages[0], { ...pages[1], version: 'changed' }])).toBe('build changed');
});

test('live discovery requires an in-progress event and a valid game ID', () => {
    const event = (id: string, state: string) => ({ id, status: { type: { state } } });
    const live = event('401910168', 'in');
    expect(liveGameIds({ events: [event('401766458', 'post'), live, live] })).toEqual(['401910168']);
    expect(liveGameIds({ events: [event('401766458', 'pre')] })).toEqual([]);
    expect(liveGameIds({ events: [event('', 'in')] })).toBeNull();
    expect(liveGameIds({ events: [{}] })).toBeNull();
    expect(liveGameIds(null)).toBeNull();
});
