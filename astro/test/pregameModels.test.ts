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

const api = vi.hoisted(() => ({ fails: [] as string[], body: {} as Record<string, unknown>, reads: [] as URL[], signals: [] as unknown[] }));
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
            const rows = (DATA[table] as Record<string, any>[]).filter((r) => String(r.season) === q.get('season') && String(r.team_id) === q.get('team_id'));
            return json({ data: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))), next: null });
        }
        return json({ data: [] });
    },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async (_id: string, league: string) => ({ page: structuredClone((league === 'nfl' ? NFL : CFB).playbyplay), regressed: false, reason: null }),
}));

import { loadGameRoute } from '../src/routes/game';
import { prepareMatchup } from '../src/routes/matchup';
import { FLAGS } from '../src/utils/features';
import { isCfbMatchupPath } from '../src/utils/plus';
import { pickSnapshot, snapshotDate, type FpiWeek } from '../src/utils/pregameModels';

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
beforeEach(() => {
    Object.assign(api, { fails: [], body: {}, reads: [], signals: [] });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-16T12:00:00Z') });
});
afterEach(() => vi.useRealTimers());

const astro = (url: string, locals: Record<string, unknown>, params = {}) => {
    const headers = new Headers(), cached: any[] = [];
    return { cached, headers, ctx: { params, locals, url: new URL(`https://gameonpaper.com${url}`), response: { headers }, cache: { set: (c: unknown) => cached.push(c) } } as any };
};
/** the page as the route prepares and renders it, for a viewer whose other preview flags are off */
async function game(locals: Record<string, unknown> = {}, league: 'cfb' | 'nfl' = 'cfb') {
    const id = league === 'nfl' ? '401872933' : '401858458', path = `${league === 'nfl' ? '/nfl' : ''}/game/${id}`;
    const all = { league, preview: false, flagOverrides: { 'pregame-models': true, ...(locals.flagOverrides as object) }, ...Object.fromEntries(Object.entries(locals).filter(([k]) => k !== 'flagOverrides')) };
    const { ctx, cached, headers } = astro(path, all, { id });
    const data = await loadGameRoute(ctx, league);
    const { default: GameRoute } = await import('../src/components/routes/GameRoute.astro');
    const html = await container.renderToString(GameRoute, { props: data as any, request: new Request(`https://gameonpaper.com${path}`), locals: all as any });
    return { html, cached, headers };
}
async function builder(query: string, locals: Record<string, unknown> = {}, league: 'cfb' | 'nfl' = 'cfb') {
    const all = { league, preview: false, flagOverrides: { 'pregame-models': true, ...(locals.flagOverrides as object) }, ...Object.fromEntries(Object.entries(locals).filter(([k]) => k !== 'flagOverrides')) };
    const { ctx, cached, headers } = astro(`/game/matchup?${query}`, all);
    const props = await prepareMatchup(ctx, league);
    const { default: MatchupRoute } = await import('../src/components/routes/MatchupRoute.astro');
    const html = await container.renderToString(MatchupRoute, { props: props as any, request: new Request(ctx.url), locals: all as any });
    return { html, cached, headers };
}
/** the section's table as its cells' text, or null without one */
const table = (html: string) => {
    const t = html.match(/<table[^>]*id="model-ratings"[\s\S]*?<\/table>/)?.[0];
    return t ? [...t.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((c) => c[1].replace(/<[^>]+>/g, '').trim())) : null;
};

describe('the college pregame page', () => {
    test('both teams\' FPI from before the kickoff, its rank and its day, away first; 2026 has no projected wins, so no row', async () => {
        const { html, cached } = await game();
        expect(table(html)).toEqual([
            ['#70', '-0.4', 'FPI', '7.0', '#38'],
            ['Sep 14, 2026', 'FPI as of', 'Sep 14, 2026'],
        ]);
        expect(html).not.toContain('rojected wins');
        expect(html).not.toContain('Projected Wins');
        expect(html).toContain('href="https://www.espn.com/college-football/fpi"');
        // one read of each table per team, each a single team-season with a bound on the wait
        expect(api.reads.map((u) => `${u.pathname.split('/').pop()} ${u.searchParams.get('season')} ${u.searchParams.get('team_id')}`).sort())
            .toEqual(['fpi_weekly 2026 2509', 'fpi_weekly 2026 26', 'recruiting_proj 2026 2509', 'recruiting_proj 2026 26']);
        for (const s of api.signals) expect(s).toBeInstanceOf(AbortSignal);
        expect(cached).toHaveLength(1);
        expect(cached[0].maxAge).toBeGreaterThan(5 * 60);
    }, 60_000);

    test('a season with projections shows them, a team without one a dash', async () => {
        api.body.recruiting_proj = { data: [{ team_id: 1, pred_wins: 8.25 }], next: null };
        expect(table((await game()).html)!.at(-1)).toEqual(['', '8.3', 'Preseason Projected Wins', '8.3', '']);
    }, 60_000);

    test('a failed, cut-short or paged read says so, with no number, and holds the page 5 minutes', async () => {
        const full = Array.from({ length: 100 }, () => weeks(2026, 26)[0]);
        for (const state of [{ fails: ['fpi_weekly'] }, { fails: ['recruiting_proj'] }, { body: { fpi_weekly: { data: full, next: null } } }, { body: { fpi_weekly: { data: weeks(2026, 26), next: 'more' } } }]) {
            Object.assign(api, { fails: [], body: {} }, state);
            const { html, cached } = await game();
            expect(table(html), JSON.stringify(state).slice(0, 60)).toBeNull();
            expect(html).toContain('Model ratings are unavailable right now.');
            expect(html).toContain('</html>');
            expect(cached.map((c) => c.maxAge)).toEqual([5 * 60]);
        }
    }, 120_000);

    test('two teams with no row in either table: no section, and the page keeps its own policy', async () => {
        api.body = { fpi_weekly: { data: [], next: null }, recruiting_proj: { data: [], next: null } };
        const { html, cached } = await game();
        expect(html).not.toContain('Model Ratings');
        expect(cached[0].maxAge).toBeGreaterThan(5 * 60);
    }, 60_000);

    test('flag off, or an NFL game: no section and no read', async () => {
        for (const [locals, league] of [[{ flagOverrides: { 'pregame-models': false } }, 'cfb'], [{}, 'nfl']] as const) {
            const { html } = await game(locals, league);
            expect(html).toContain('</html>');
            expect(html).not.toContain('Model Ratings');
            expect(html).not.toContain('pregame-models');
            expect(api.reads).toHaveLength(0);
        }
    }, 120_000);
});

describe('the Matchup Builder', () => {
    test('two team-seasons of different years: each its season\'s newest FPI and its own projection, under its year', async () => {
        const { html, cached } = await builder('awaySeason=2019&awayTeamId=99&homeSeason=2025&homeTeamId=61');
        expect(table(html)).toEqual([
            ['2019', '', '2025'],
            ['#3', '30.3', 'FPI', '21.4', '#7'],
            ['Jan 14, 2020', 'FPI as of', 'Jan 20, 2026'],
            ['', '9.1', 'Preseason Projected Wins', '9.9', ''],
        ]);
        expect(html).toContain('Projected wins are from recruiting, returning production and past wins.');
        expect(cached).toHaveLength(1);
    }, 60_000);

    test('a 2026 team beside a 2025 one: a dash for the projection it lacks, and no year row for two of one season', async () => {
        const mixed = table((await builder('awaySeason=2025&awayTeamId=333&homeSeason=2026&homeTeamId=26')).html)!;
        expect(mixed.at(-1)).toEqual(['', expect.stringMatching(/^\d+\.\d$/), 'Preseason Projected Wins', '—', '']);
        const same = table((await builder('awaySeason=2026&awayTeamId=2509&homeSeason=2026&homeTeamId=26')).html)!;
        expect(same.map((r) => r.length === 5 ? r[2] : r[1])).toEqual(['FPI', 'FPI as of']);
    }, 120_000);

    test('a failed read keeps the page, says so and is never cached', async () => {
        api.fails = ['fpi_weekly'];
        const { html, cached, headers } = await builder('awaySeason=2019&awayTeamId=99&homeSeason=2025&homeTeamId=61');
        expect(html).toContain('Model ratings are unavailable right now.');
        expect(html).toContain('<h1>Matchup Builder</h1>');
        expect(cached.at(-1)).toBe(false);
        expect(headers.get('Cache-Control')).toBe('no-store');
    }, 60_000);

    test('a made-up team or season is no read; the NFL builder and flag off read nothing', async () => {
        await prepareMatchup(astro('/game/matchup?awaySeason=1e3&awayTeamId=x%26y&homeSeason=2025&homeTeamId=-2', { flagOverrides: { 'pregame-models': true } }).ctx, 'cfb');
        for (const [locals, league] of [[{ flagOverrides: { 'pregame-models': false } }, 'cfb'], [{}, 'nfl']] as const) {
            expect((await builder('awaySeason=2025&awayTeamId=12&homeSeason=2025&homeTeamId=2', locals, league)).html).not.toContain('pregame-models');
        }
        expect(api.reads).toHaveLength(0);
    }, 120_000);
});

describe('a Plus section once gop-plus has launched', () => {
    const launched = { flagOverrides: { 'gop-plus': true } };
    const query = 'awaySeason=2019&awayTeamId=99&homeSeason=2025&homeTeamId=61';

    test('a reader without Plus gets the heading and the Plus card, and no number anywhere in the page', async () => {
        const b = (await builder(query, launched)).html, g = (await game(launched)).html;
        for (const html of [b, g]) {
            expect(html).toContain('Model Ratings');
            expect(html).toContain('id="plus-teaser"');
            expect(table(html)).toBeNull();
            expect(html).not.toMatch(/FPI as of|fpi_weekly|30\.3|21\.4|Jan 14, 2020|Sep 14, 2026/);
        }
        expect(b).toMatch(/See ESPN(&#39;|')s FPI and preseason projected wins for this matchup with Game on Paper Plus\./);
        expect(g).toMatch(/See ESPN(&#39;|')s FPI for this matchup with Game on Paper Plus\./); // 2026: no projection to sell
    }, 120_000);

    test('nothing is sold where there is nothing: no rows, or a failed read', async () => {
        api.fails = ['fpi_weekly'];
        expect((await game(launched)).html).not.toContain('plus-teaser');
        Object.assign(api, { fails: [], body: { fpi_weekly: { data: [], next: null } } });
        expect((await game(launched)).html).not.toContain('plus-teaser');
    }, 120_000);

    test('a Plus reader, and an admin outside ?admin_view=live, read the table', async () => {
        for (const who of [{ plus: { email: 'fan@example.com' } }, { adminPlus: true }]) {
            const { html } = await builder(query, { ...launched, ...who });
            expect(table(html)![1]).toEqual(['#3', '30.3', 'FPI', '21.4', '#7']);
            expect(html).not.toContain('plus-teaser');
        }
    }, 120_000);

    test('the pages whose entitlement is read: college game pages and the builder', () => {
        for (const p of ['/game/401858458', '/game/401858458/', '/game/matchup']) expect(isCfbMatchupPath(p), p).toBe(true);
        for (const p of ['/nfl/game/401872933', '/nfl/game/matchup', '/game/401858458/spans.json', '/game', '/nba/game/1']) expect(isCfbMatchupPath(p), p).toBe(false);
        expect(FLAGS['pregame-models']).toBe('preview');
    });
});
