import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// 'pregame-models' (S18): ESPN's FPI and the preseason projected wins on the college pregame page and in the Matchup Builder.
// The rows are the Data API's own (fixtures/README.md); each expected number below was read off them by hand.
const gz = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${file}`, import.meta.url))).toString());
type Row = FpiWeek & { season: number, team_id: number, numwins: number, numlosses: number };
const DATA = gz('cfb-pregame-models.json.gz') as { fpi_weekly: Row[], recruiting_proj: { season: number, team_id: number, pred_wins: number }[] };
const CFB = gz('pregame-401858458-cfb.json.gz'), NFL = gz('pregame-401872933-nfl.json.gz'); // PUR @ UCLA, 2026 week 3; CAR @ ATL

const GAME_2026 = '401858458', GAME_2025 = '401777351';

const api = vi.hoisted(() => ({ fails: [] as string[], missing: [] as string[], body: {} as Record<string, unknown>, reads: [] as URL[], signals: [] as unknown[] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        const u = new URL(String(url)), table = u.pathname.split('/').pop()!;
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (table === 'summary') return json((u.pathname.includes('/nfl/') ? NFL : CFB).summary);
        if (table === 'process') return json({ plays: [] }); // the processor's answer for a game not started
        if (table === 'fpi_weekly' || table === 'recruiting_proj') {
            api.reads.push(u);
            api.signals.push(init?.signal);
            if (api.fails.includes(table)) return new Response('{"detail":"no"}', { status: 500 });
            if (api.body[table]) return json(api.body[table]);
            const q = u.searchParams, cols = q.get('select')!.split(',');
            const rows = (DATA[table] as Record<string, any>[]).filter((r) => String(r.season) === q.get('season') && String(r.team_id) === q.get('team_id') && !api.missing.includes(String(r.team_id)));
            return json({ data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), next: null });
        }
        return json({ data: [] });
    },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async (id: string, league: string) => {
        const page = structuredClone((league === 'nfl' ? NFL : CFB).playbyplay);
        if (id === GAME_2025) {
            // the 2025 SEC championship (401777351), before it was played: the captured page with that game's ids, season and kickoff
            const header = page.gamepackageJSON.header, [home, away] = header.competitions[0].competitors;
            Object.assign(header, { season: { year: 2025, type: 2 }, week: 15 });
            header.competitions[0].date = '2025-12-06T21:00Z';
            [home.team.id, away.team.id] = ['333', '61'];
        }
        return { page, regressed: false, reason: null };
    },
}));

import { loadGameRoute } from '../src/routes/game';
import { prepareMatchup } from '../src/routes/matchup';
import { isPerViewerRender } from '../src/middleware';
import { isMatchupBuilderPath } from '../src/utils/plus';
import { pickSnapshot, snapshotDate, snapshotTime, type FpiWeek } from '../src/utils/pregameModels';

const weeks = (season: number, team: number) => DATA.fpi_weekly.filter((r) => r.season === season && r.team_id === team);
const games = (r: FpiWeek | null) => r && (r as Row).numwins + (r as Row).numlosses;

describe('which FPI snapshot a page may show', () => {
    test('2026: the week\'s snapshot, taken before its games', () => {
        // UCLA's week-3 game kicks off late on September 19; the week-4 snapshot (September 21) counts it
        const s = pickSnapshot(weeks(2026, 26), { kickoff: '2026-09-20T03:00Z', seasonType: 2, week: 3 })!;
        expect([s.week, s.fpi, s.rank, snapshotDate(s), games(s)]).toEqual([3, 7.036, 38, 'Sep 14, 2026', 2]);
    });

    test('a game already played, 2025 week 7: that week\'s own snapshot was taken after it', () => {
        const s = pickSnapshot(weeks(2025, 61), { kickoff: '2025-10-11T23:30:00.000Z', seasonType: 2, week: 7 })!;
        expect([s.week, snapshotDate(s), games(s)]).toEqual([6, 'Oct 5, 2025', 5]);
    });

    test('a game already played, 2022 week 7: week 7 is stamped October 4 but its run counts the game', () => {
        const week7 = weeks(2022, 61).find((r) => r.season_type === 2 && r.week === 7)!;
        expect([week7.last_updated, games(week7)]).toEqual(['2022-10-04T11:29Z', 7]);
        const s = pickSnapshot(weeks(2022, 61), { kickoff: '2022-10-15T19:30:00.000Z', seasonType: 2, week: 7 })!;
        expect([s.week, s.fpi, games(s)]).toEqual([6, 26.398, 6]);
    });

    test('a bowl (weeks start again at 1): the last regular-season snapshot, not the final or the overwritten week 1', () => {
        // 2025 Georgia, the Sugar Bowl: the week-1 slot is a December 14 run (out of sequence), the postseason one is January 20's
        const s = pickSnapshot(weeks(2025, 61), { kickoff: '2026-01-02T01:00:00.000Z', seasonType: 3, week: 1 })!;
        expect([s.season_type, s.week, s.fpi, games(s)]).toEqual([2, 16, 21.898, 13]);
        // 2022 Georgia, the Peach Bowl: the week-1 slot says December 22 and holds all 15 wins
        const p = pickSnapshot(weeks(2022, 61), { kickoff: '2023-01-01T01:00:00.000Z', seasonType: 3, week: 1 })!;
        expect([p.season_type, p.week, games(p)]).toEqual([2, 15, 13]);
        // 2026 Army, bowl on December 28
        const a = pickSnapshot(weeks(2026, 349), { kickoff: '2026-12-28T19:00:00.000Z', seasonType: 3, week: 1 })!;
        expect([a.week, a.fpi, a.rank, snapshotDate(a)]).toEqual([15, -3.054, 79, 'Dec 7, 2026']);
    });

    test('a snapshot stamped at the kickoff itself is not from before it', () => {
        const row = weeks(2026, 26).find((r) => r.week === 3)!; // stamped 2026-09-14T08:00Z, its run key earlier
        const at = (kickoff: string) => pickSnapshot([row], { kickoff, seasonType: 2, week: 3 });
        expect(at('2026-09-14T08:00:00Z')).toBeNull();
        expect(at('2026-09-14T08:00:01Z')).toBe(row);
    });

    test('a run key is never read as earlier than its run: past the hour counts as the next one', () => {
        const row = { ...weeks(2026, 26)[0], last_updated: '2000-01-01T00:00Z' };
        const time = (key: number) => new Date(snapshotTime({ ...row, run_date_time_key: key })).toISOString();
        expect(time(20251207040000)).toBe('2025-12-07T09:00:00.000Z'); // 4 am Eastern, and it is that row's last_updated
        expect(time(20260926040068)).toBe('2026-09-26T10:00:00.000Z'); // "0068" is no clock time
        expect(time(20260926045959)).toBe('2026-09-26T10:00:00.000Z');
        expect(time(20251231230001)).toBe('2026-01-01T05:00:00.000Z');
        // a kickoff inside that hour does not take the run
        expect(pickSnapshot([{ ...row, season_type: 2, week: 3, run_date_time_key: 20261207040008 }], { kickoff: '2026-12-07T09:30Z', seasonType: 2, week: 15 })).toBeNull();
    });

    test('never one from a later week, and none before the first', () => {
        const rows = weeks(2026, 26);
        expect(pickSnapshot(rows, { kickoff: '2026-12-31T00:00Z', seasonType: 2, week: 3 })!.week).toBe(3);
        expect(pickSnapshot(rows, { kickoff: '2026-08-29T16:00Z', seasonType: 2, week: 1 })).toBeNull();
    });

    test('an out-of-sequence row, one with a stamp missing and one with no rating are never a game\'s snapshot', () => {
        const [row] = weeks(2026, 26).filter((r) => r.week === 3), at = { kickoff: '2026-09-20T03:00Z', seasonType: 2, week: 3 };
        expect(pickSnapshot([row], at)).toBe(row);
        for (const bad of [{ snapshot_out_of_sequence: true }, { snapshot_out_of_sequence: null }, { last_updated: null }, { run_date_time_key: null }, { fpi: null }]) {
            expect(pickSnapshot([{ ...row, ...bad }], at), JSON.stringify(bad)).toBeNull();
        }
    });

    test('the builder takes a season\'s newest: the final rating, dated by its run', () => {
        const final = (season: number, team: number) => { const s = pickSnapshot(weeks(season, team))!; return [s.season_type, s.fpi, s.rank, snapshotDate(s)]; };
        expect(final(2025, 61)).toEqual([3, 21.443, 7, 'Jan 20, 2026']);
        expect(final(2022, 61)).toEqual([3, 29.908, 1, 'Jan 10, 2023']);
        expect(final(2019, 99)).toEqual([3, 30.33, 3, 'Jan 14, 2020']); // last computed in April 2020
        // 2018's final is itself marked out of sequence, after a duplicate of week 15. Its fpirank says 50
        expect(final(2018, 87)).toEqual([3, 19.293, 7, 'Jan 8, 2019']);
        expect(final(2026, 26)[3]).toBe('Dec 7, 2026');
    });
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const at = (when: string) => vi.setSystemTime(new Date(when));
beforeEach(() => {
    Object.assign(api, { fails: [], missing: [], body: {}, reads: [], signals: [] });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-16T12:00:00Z') });
});
afterEach(() => vi.useRealTimers());

type Viewer = { flagOverrides?: Record<string, boolean>, plus?: unknown, adminPlus?: boolean, adminAuthed?: boolean };
const localsFor = (league: string, { flagOverrides, ...rest }: Viewer) => ({ league, preview: false, flagOverrides: { 'pregame-models': true, ...flagOverrides }, ...rest }) as any;
const astro = (url: string, locals: Record<string, unknown>, params = {}) => {
    const headers = new Headers(), cached: any[] = [];
    return { cached, headers, ctx: { params, locals, url: new URL(`https://gameonpaper.com${url}`), response: { headers }, cache: { set: (c: unknown) => cached.push(c) } } as any };
};
/** the page as the route prepares and renders it, for a viewer whose other preview flags are off; `data` is all the route hands the template */
async function game(viewer: Viewer = {}, league: 'cfb' | 'nfl' = 'cfb', id = league === 'nfl' ? '401872933' : GAME_2026) {
    const locals = localsFor(league, viewer), path = `${league === 'nfl' ? '/nfl' : ''}/game/${id}`;
    if (id === GAME_2025) at('2025-12-03T12:00:00Z');
    const { ctx, cached, headers } = astro(path, locals, { id });
    const data = await loadGameRoute(ctx, league) as any;
    const { default: GameRoute } = await import('../src/components/routes/GameRoute.astro');
    const html = await container.renderToString(GameRoute, { props: data, request: new Request(`https://gameonpaper.com${path}`), locals });
    return { html, cached, headers, data };
}
async function builder(query: string, viewer: Viewer = {}, league: 'cfb' | 'nfl' = 'cfb') {
    const locals = localsFor(league, viewer), { ctx, cached, headers } = astro(`/game/matchup?${query}`, locals);
    const data = await prepareMatchup(ctx, league) as any;
    const { default: MatchupRoute } = await import('../src/components/routes/MatchupRoute.astro');
    const html = await container.renderToString(MatchupRoute, { props: data, request: new Request(ctx.url), locals });
    return { html, cached, headers, data };
}
/** one table's cells' text by row, or null without it */
const table = (html: string, id: 'fpi-ratings' | 'projected-wins') => {
    const t = html.match(new RegExp(`<table[^>]*id="${id}"[\\s\\S]*?</table>`))?.[0];
    return t ? [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1].replace(/<[^>]+>/g, '').trim())) : null;
};
const fpi = (html: string) => table(html, 'fpi-ratings'), wins = (html: string) => table(html, 'projected-wins');
const CARD = /See preseason projected wins for this matchup with Game on Paper Plus\./;
const PAIR_2025 = 'awaySeason=2025&awayTeamId=61&homeSeason=2025&homeTeamId=333', PAIR_2026 = 'awaySeason=2026&awayTeamId=2509&homeSeason=2026&homeTeamId=26';
const TWO_SEASONS = 'awaySeason=2019&awayTeamId=99&homeSeason=2025&homeTeamId=61';

// who sees what: ESPN's FPI is free to everyone, our projected wins are Plus's once it has launched (owner 2026-12-16)
describe.each([
    ['signed out, Plus launched', { flagOverrides: { 'gop-plus': true } }, false],
    ['an admin as the public (?admin_view=live), Plus launched', { flagOverrides: { 'gop-plus': true }, adminAuthed: true, adminPlus: false }, false],
    ['a Plus reader', { flagOverrides: { 'gop-plus': true }, plus: { email: 'fan@example.com' } }, true],
    ['an admin', { flagOverrides: { 'gop-plus': true }, adminAuthed: true, adminPlus: true }, true],
    ['signed out, Plus not launched', { flagOverrides: { 'gop-plus': false } }, true],
] as [string, Viewer, boolean][])('%s', (_name, viewer, seesWins) => {
    test.each([
        ['the 2025 pregame page', () => game(viewer, 'cfb', GAME_2025), [['#8', '20.8', 'FPI', '21.5', '#6'], ['Nov 30, 2025', 'FPI as of', 'Nov 30, 2025']]],
        ['the 2025 builder', () => builder(PAIR_2025, viewer), [['#7', '21.4', 'FPI', '19.0', '#10'], ['Jan 20, 2026', 'FPI as of', 'Jan 20, 2026']]],
    ] as const)('%s: the whole FPI table, and the projected wins or the Plus card', async (_page, load, rows) => {
        const { html, data } = await load();
        expect(fpi(html)).toEqual(rows);
        if (seesWins) {
            expect(wins(html)).toEqual([['9.9', 'Preseason Projected Wins', '8.9']]);
            expect(html).not.toContain('id="plus-teaser"');
            return;
        }
        expect(wins(html)).toBeNull();
        expect(html).toMatch(CARD);
        expect(html.indexOf('id="fpi-ratings"')).toBeLessThan(html.indexOf('id="plus-teaser"'));
        expect(html.match(/id="plus-teaser"/g)).toHaveLength(1);
        // the number is in nothing this reader is sent or the template is handed: 9.88340295200765 and 8.8889547102502
        expect((data.pregameModels ?? data.models).wins).toBe('locked');
        for (const sent of [html, JSON.stringify(data)]) expect(sent).not.toMatch(/9\.88|8\.88|pred_wins|\b9\.9\b|\b8\.9\b/);
    }, 60_000);

    test.each([
        ['the 2026 pregame page', () => game(viewer), [['#70', '-0.4', 'FPI', '7.0', '#38'], ['Sep 14, 2026', 'FPI as of', 'Sep 14, 2026']]],
        ['the 2026 builder', () => builder(PAIR_2026, viewer), null],
    ] as const)('%s: FPI, and no projection, card or mention of one', async (_page, load, rows) => {
        const { html } = await load();
        if (rows) expect(fpi(html)).toEqual(rows);
        else expect(fpi(html)![1]).toEqual(['Dec 7, 2026', 'FPI as of', 'Dec 7, 2026']);
        expect(wins(html)).toBeNull();
        expect(html).not.toMatch(/id="plus-teaser"|rojected wins|Projected Wins/);
    }, 60_000);
});

describe('the college pregame page', () => {
    test('one read of each table per team, bounded, for the game\'s season; FPI is credited; the page keeps its own cache policy', async () => {
        const bounds = new Map<AbortSignal, number>(), timeout = AbortSignal.timeout.bind(AbortSignal);
        const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => { const signal = timeout(ms); bounds.set(signal, ms); return signal; });
        const { html, cached } = await game();
        spy.mockRestore();
        expect(api.signals.map((s) => bounds.get(s as AbortSignal))).toEqual([5000, 5000, 5000, 5000]); // ms
        expect(html).toContain('href="https://www.espn.com/college-football/fpi"');
        expect(api.reads.map((u) => `${u.pathname.split('/').pop()} ${u.searchParams.get('season')} ${u.searchParams.get('team_id')}`).sort())
            .toEqual(['fpi_weekly 2026 2509', 'fpi_weekly 2026 26', 'recruiting_proj 2026 2509', 'recruiting_proj 2026 26']);
        expect(cached).toHaveLength(1);
        expect(cached[0].maxAge).toBeGreaterThan(5 * 60);
    }, 60_000);

    test('ranks shade green for good and purple for bad, as the matchup rows do', async () => {
        const shade = (html: string, rank: string) => html.match(new RegExp(`<td class="([^"]*)"[^>]*>${rank}</td>`))![1].match(/hulk-bg-level-\d/)?.[0] ?? null;
        const mid = (await game()).html, top = (await game({}, 'cfb', GAME_2025)).html;
        expect([shade(top, '#6'), shade(mid, '#38'), shade(mid, '#70')]).toEqual(['hulk-bg-level-9', 'hulk-bg-level-7', null]);
        api.body.fpi_weekly = { data: [{ ...weeks(2026, 26)[0], rank: 130 }], next: null };
        at('2026-09-16T12:00:00Z');
        expect(shade((await game()).html, '#130')).toBe('hulk-bg-level-0');
    }, 120_000);

    test('the signed-out page is cached on the same policy with the section as without it', async () => {
        const free = { 'gop-plus': true };
        const on = await game({ flagOverrides: free }), off = await game({ flagOverrides: { ...free, 'pregame-models': false } });
        expect(on.html).toContain('id="fpi-ratings"');
        expect(on.cached).toEqual(off.cached);
        expect(on.headers.get('Cache-Control')).toBeNull();
    }, 60_000);

    test('a team with no row in either table shows dashes beside the other\'s numbers', async () => {
        api.missing = ['61'];
        const { html } = await game({}, 'cfb', GAME_2025);
        expect(fpi(html)).toEqual([['—', '—', 'FPI', '21.5', '#6'], ['—', 'FPI as of', 'Nov 30, 2025']]);
        expect(wins(html)).toEqual([['—', 'Preseason Projected Wins', '8.9']]);
    }, 60_000);

    test('a failed, cut-short or paged FPI read says so and leaves the projected wins up; held 5 minutes', async () => {
        const row = weeks(2025, 61)[1], full = Array.from({ length: 100 }, () => row);
        for (const state of [{ fails: ['fpi_weekly'] }, { body: { fpi_weekly: { data: full, next: null } } }, { body: { fpi_weekly: { data: [row], next: 'more' } } }]) {
            Object.assign(api, { fails: [], body: {} }, state);
            const { html, cached } = await game({}, 'cfb', GAME_2025);
            expect(fpi(html)).toBeNull();
            expect(html).toContain('FPI is unavailable right now.');
            expect(wins(html)).toEqual([['9.9', 'Preseason Projected Wins', '8.9']]);
            expect(cached.map((c) => c.maxAge)).toEqual([5 * 60]);
        }
    }, 120_000);

    test('a failed projection read leaves FPI up, and drops the wins and the card; held 5 minutes', async () => {
        for (const viewer of [{}, { flagOverrides: { 'gop-plus': true } }]) {
            api.fails = ['recruiting_proj'];
            const { html, cached } = await game(viewer, 'cfb', GAME_2025);
            expect(fpi(html)![0]).toEqual(['#8', '20.8', 'FPI', '21.5', '#6']);
            expect(wins(html)).toBeNull();
            expect(html).not.toMatch(/id="plus-teaser"|unavailable right now/);
            expect(cached.map((c) => c.maxAge)).toEqual([5 * 60]);
        }
    }, 120_000);

    test('two teams with no row in either table: no section; a failure behind it still shortens the hold', async () => {
        api.body = { fpi_weekly: { data: [], next: null }, recruiting_proj: { data: [], next: null } };
        const none = await game();
        expect(none.html).not.toContain('Model Ratings');
        expect(none.cached[0].maxAge).toBeGreaterThan(5 * 60);
        api.fails = ['recruiting_proj'];
        const failed = await game();
        expect(failed.html).not.toContain('Model Ratings');
        expect(failed.cached.map((c) => c.maxAge)).toEqual([5 * 60]);
    }, 60_000);

    test('flag off, or an NFL game: no section and no read', async () => {
        for (const [viewer, league] of [[{ flagOverrides: { 'pregame-models': false } }, 'cfb'], [{}, 'nfl']] as const) {
            const { html } = await game(viewer, league);
            expect(html).toContain('</html>');
            expect(html).not.toContain('Model Ratings');
            expect(html).not.toContain('pregame-models');
            expect(api.reads).toHaveLength(0);
        }
    }, 120_000);
});

describe('the Matchup Builder', () => {
    test('two team-seasons of different years: each its season\'s newest FPI and its own projection, under its year', async () => {
        const { html, cached } = await builder(TWO_SEASONS);
        expect(fpi(html)).toEqual([
            ['2019', '', '2025'],
            ['#3', '30.3', 'FPI', '21.4', '#7'],
            ['Jan 14, 2020', 'FPI as of', 'Jan 20, 2026'],
        ]);
        expect(wins(html)).toEqual([['2019', '', '2025'], ['9.1', 'Preseason Projected Wins', '9.9']]);
        expect(html).toContain('Projected wins are from recruiting, returning production and past wins.');
        expect(cached).toHaveLength(1);
    }, 60_000);

    test('a 2026 team beside a 2025 one: a dash for the projection it lacks, and still one to unlock', async () => {
        const mixed = 'awaySeason=2025&awayTeamId=333&homeSeason=2026&homeTeamId=26';
        expect(wins((await builder(mixed)).html)).toEqual([['2025', '', '2026'], ['8.9', 'Preseason Projected Wins', '—']]);
        expect((await builder(mixed, { flagOverrides: { 'gop-plus': true } })).html).toMatch(CARD);
    }, 120_000);

    test('either read failing keeps the page and the other half, and the page is never cached', async () => {
        for (const [table_, shown, hidden] of [['fpi_weekly', wins, fpi], ['recruiting_proj', fpi, wins]] as const) {
            api.fails = [table_];
            const { html, cached, headers } = await builder(TWO_SEASONS);
            expect(html).toContain('<h1>Matchup Builder</h1>');
            expect(shown(html), table_).not.toBeNull();
            expect(hidden(html), table_).toBeNull();
            expect(cached.at(-1)).toBe(false);
            expect(headers.get('Cache-Control')).toBe('no-store');
        }
    }, 60_000);

    test('a made-up team or season is no read; the NFL builder and flag off read nothing', async () => {
        await prepareMatchup(astro('/game/matchup?awaySeason=1e3&awayTeamId=x%26y&homeSeason=2025&homeTeamId=-2', { flagOverrides: { 'pregame-models': true } }).ctx, 'cfb');
        for (const [viewer, league] of [[{ flagOverrides: { 'pregame-models': false } }, 'cfb'], [{}, 'nfl']] as const) {
            expect((await builder('awaySeason=2025&awayTeamId=12&homeSeason=2025&homeTeamId=2', viewer, league)).html).not.toContain('pregame-models');
        }
        expect(api.reads).toHaveLength(0);
    }, 120_000);
});

test('the entitlement is read on the builder alone: a subscriber keeps the shared, offline-kept copy of a game page', () => {
    for (const p of ['/game/matchup', '/game/matchup/']) expect(isMatchupBuilderPath(p), p).toBe(true);
    for (const p of ['/game/401856682', '/game/401858458/', '/nfl/game/matchup', '/game/matchup/1', '/game']) expect(isMatchupBuilderPath(p), p).toBe(false);
    // no entitlement on the request, so nothing makes the render per viewer (middleware.ts; utils/pwa.ts markOfflineFinal)
    expect(isPerViewerRender({ locals: {} }, new URL('https://gameonpaper.com/game/401856682'))).toBe(false);
});
