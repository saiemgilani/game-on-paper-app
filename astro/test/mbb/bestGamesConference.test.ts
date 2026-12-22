// ACC-2026-0407: the college Best Games board's conference filter, on the whole 2025-26 men's season (fixtures/README.md:
// best-games-mbb-2026.json.gz, the producer's own function over the release files) and the season's real conference rows.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BestGameScheduleRow, GameExcitementRow } from '../../src/resources/bestGames';
import { withoutRoot } from '../helpers/astroRoot';
import { conferenceNames, conferences } from './dashboardFixtures';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/best-games-mbb-2026.json.gz', import.meta.url))).toString()) as { game_excitement: GameExcitementRow[]; schedule: BestGameScheduleRow[] };
const reads = vi.fn();
vi.mock('../../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/sdv')>()),
    retrieveRowsFrom: (...a: unknown[]) => reads(...a),
    retrieveRows: (league: string, ...a: unknown[]) => reads({ schema: league }, ...a),
}));

const { boardConferences, filterBestGames, joinBestGames, powerConferences, BOARD_SIZE } = await import('../../src/utils/bestGames');
const { seasonCache } = await import('../../src/routes/basketball/cache');
const { prepareBestGames } = await import('../../src/routes/basketball/bestGames');
const { default: BestGamesRoute } = await import('../../src/components/routes/BestGamesRoute.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const MARCH = new Date('2026-03-20T12:00:00Z'); // 2025-26 is the current season
let failConferences: boolean | 'hang' = false;
let emptyTable = '';
beforeEach(() => {
    failConferences = false;
    emptyTable = '';
    reads.mockReset();
    reads.mockImplementation(async (_src: unknown, table: string, q: Record<string, string>) => {
        if (q.season !== '2026') return [];
        if (table === 'game_excitement') return FIX.game_excitement;
        if (table === 'schedule') return FIX.schedule;
        if (failConferences === 'hang') return new Promise(() => {});
        if (failConferences) throw new Error('503');
        if (table === emptyTable) return [];
        if (table === 'team_group_seasons') return conferences(2026);
        if (table === 'group_seasons') return conferenceNames(2026);
        throw new Error(`unexpected read ${table}`);
    });
});
const prep = async (query: string, day = MARCH) => {
    const cache: unknown[] = [];
    const headers = new Headers();
    const astro = { params: {}, url: new URL(`https://gameonpaper.com/mbb/best-games${query}`), locals: {}, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any;
    const r = await prepareBestGames(astro, 'mbb', day) as any;
    return { r, cache, headers };
};
const render = (data: any) => container.renderToString(BestGamesRoute, { props: { data }, locals: { league: 'mbb', preview: true } as App.Locals });
const games = joinBestGames(FIX.game_excitement, FIX.schedule);
const rows = () => ({ teams: conferences(2026) as any[], groups: conferenceNames(2026) as any[] });

describe('the conferences offered', () => {
    test('every 2025-26 conference by name after Power 5', () => {
        const { options } = boardConferences(games, rows(), 2026);
        expect(options[0]).toEqual({ slug: 'power', label: 'Power 5' });
        expect(options).toHaveLength(32);
        const names = options.slice(1).map((o) => o.label);
        expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
        expect(options).toEqual(expect.arrayContaining([{ slug: 'sec', label: 'SEC' }, { slug: 'big-ten', label: 'Big Ten' }]));
    });
    test('the Pac-12 is a power conference through 2023-24 only', () => {
        expect(powerConferences(2024)).toContain('pac-12');
        for (const s of [2025, 2026, 2027]) expect(powerConferences(s)).not.toContain('pac-12');
        // the label counts them: the same rows read as a 2024 season miss the Pac-12, so no Power option is offered at all
        expect(boardConferences(games, rows(), 2024).options.map((o) => o.slug)).not.toContain('power');
    });
    test('Power 6 with the Pac-12: 2018-19\'s real conference rows', () => {
        const { options, teamsOf } = boardConferences(games, { teams: conferences(2019) as any[], groups: conferenceNames(2019) as any[] }, 2019);
        expect(options[0]).toEqual({ slug: 'power', label: 'Power 6' });
        expect(teamsOf('power').has('26')).toBe(true); // UCLA, a Pac-12 member then
    });
    test('a conference none of whose teams has a ranked game is not offered; no rows, no options', () => {
        const ivy = new Set((conferences(2026) as any[]).filter((r) => /ivy/.test(r.conference_id)).map((r) => String(r.team_id)));
        expect(ivy.size).toBe(8);
        const without = games.filter((g) => !ivy.has(g.home.id) && !ivy.has(g.away.id));
        const slugs = (g: typeof games) => boardConferences(g, rows(), 2026).options.map((o) => o.slug);
        expect(slugs(games).filter((s) => !slugs(without).includes(s))).toHaveLength(1);
        expect(boardConferences(games, { teams: [], groups: [] }, 2026).options).toEqual([]);
    });
    test('early in a season Power is offered once one of its conferences has played, and still names them all', () => {
        const offered = (keep: (id: string) => boolean) => boardConferences(games.filter((g) => keep(g.home.id) && keep(g.away.id)), rows(), 2026);
        const all = boardConferences(games, rows(), 2026);
        const sec = all.teamsOf('sec');
        const early = offered((id) => !sec.has(id));
        expect(early.options[0]).toEqual({ slug: 'power', label: 'Power 5' });
        expect(early.options.map((o) => o.slug)).not.toContain('sec');
        expect(early.powerNames).toEqual(['ACC', 'Big 12', 'Big East', 'Big Ten', 'SEC']);
        const power = all.teamsOf('power');
        const none = offered((id) => !power.has(id));
        expect([none.options.some((o) => o.slug === 'power'), none.powerNames]).toEqual([false, []]);
    });
});

describe('the filter', () => {
    const { teamsOf } = boardConferences(games, rows(), 2026);
    const by = (slug: string) => filterBestGames(games, { from: null, to: null, team: null, conference: slug }, teamsOf(slug));
    test('a game counts when either team is in the conference: 396 with an SEC team, 1,679 with a power one', () => {
        const sec = teamsOf('sec');
        expect(sec.size).toBe(16);
        expect(by('sec')).toHaveLength(396);
        expect(by('sec').some((g) => sec.has(g.home.id) !== sec.has(g.away.id))).toBe(true);
        expect(by('power')).toHaveLength(1679);
    });
    test("the request: 13 of the season's 50 best games have a power team, and Power 5's own board is 50 of them", async () => {
        const power = teamsOf('power');
        expect(games.slice(0, BOARD_SIZE).filter((g) => power.has(g.home.id) || power.has(g.away.id))).toHaveLength(13);
        const { r } = await prep('?conference=power');
        expect(r).toMatchObject({ season: 2026, matched: 1679, total: 6275, filter: { conference: 'power' } });
        expect(r.games).toHaveLength(BOARD_SIZE);
        expect(r.games.every((g: any) => power.has(g.home.id) || power.has(g.away.id))).toBe(true);
    });
});

describe('the page', () => {
    test('the select, the scope line and what Power 5 means', async () => {
        const { r, cache, headers } = await prep('?conference=sec');
        const html = await render(r);
        expect(html).toContain('<option value="sec" selected>SEC</option>');
        expect(html).toContain('The top 50 of 396 completed games with at least one SEC team (6,275 in the season).');
        expect(html).toContain('Power 5 is the ACC, Big 12, Big East, Big Ten and SEC.');
        expect(html).toContain('id="best-games-clear"');
        for (const bad of ['NaN', 'undefined']) expect(withoutRoot(html)).not.toContain(bad);
        // held for the season window, like the board without a filter
        expect([cache, headers.get('Cache-Control')]).toEqual([[seasonCache('mbb')], null]);
    });
    test('a team and a conference together: that team, against or in the conference, every one of them', async () => {
        const { r } = await prep('?conference=sec&team=150'); // Duke
        expect(r.matched).toBeGreaterThan(0);
        expect(r.games).toHaveLength(r.matched);
        const sec = boardConferences(games, rows(), 2026).teamsOf('sec');
        const both = (g: any) => [g.home.id, g.away.id].includes('150') && (sec.has(g.home.id) || sec.has(g.away.id));
        expect(r.games.every(both)).toBe(true);
        expect(r.matched).toBe(games.filter(both).length);
        expect(await render(r)).toMatch(/(All \d+|The 1) completed games? involving Duke Blue Devils, with at least one SEC team/);
    });
    test('no filter: the board as before, with the select on every conference; an unknown conference is ignored', async () => {
        for (const q of ['', '?conference=nope', '?conference=toString']) {
            const { r } = await prep(q);
            expect(r.filter).toEqual({ from: null, to: null, team: null });
            const html = await render(r);
            expect(html).toContain('<option value="" selected>All conferences</option>');
            expect(html).toContain('The top 50 of 6,275 completed games.');
        }
    });
    test('a failed conference read: the whole board, a note, no select, and the page is not held', async () => {
        failConferences = true;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { r, cache, headers } = await prep('?conference=sec');
        expect(r).toMatchObject({ conferenceFailed: true, matched: 6275 });
        expect([cache, headers.get('Cache-Control')]).toEqual([[false], 'no-store']);
        const html = await render(r);
        expect(html).toContain('id="best-games-conference-unavailable"');
        expect(html).not.toContain('id="best-games-conference"');
    });
    test('an empty conference table (mid-reload) counts as failed too: the note, and the page is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const empty of ['team_group_seasons', 'group_seasons']) {
            emptyTable = empty;
            const { r, cache, headers } = await prep('?conference=sec');
            expect(r).toMatchObject({ conferenceFailed: true, matched: 6275 });
            expect([cache, headers.get('Cache-Control')]).toEqual([[false], 'no-store']);
        }
    });
    test('both conference reads carry the deadline, so a stalled one is aborted', async () => {
        await prep('');
        const timeouts = reads.mock.calls.filter((c) => /group/.test(c[1])).map((c) => c[6]);
        expect(timeouts).toEqual([4000, 4000]);
    });
    test('a conference read that never answers counts as failed after 4 s: the loaded board still renders', async () => {
        failConferences = 'hang';
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.useFakeTimers();
        try {
            const p = prep('');
            await vi.advanceTimersByTimeAsync(4000);
            expect((await p).r).toMatchObject({ conferenceFailed: true, matched: 6275 });
        } finally {
            vi.useRealTimers();
        }
    });
    test("on the fallback the conferences are the shown season's", async () => {
        const { r } = await prep('', new Date('2026-11-04T12:00:00Z'));
        expect(r).toMatchObject({ season: 2026, current: 2027, fallback: true });
        expect(reads.mock.calls.filter((c) => /group/.test(c[1])).map((c) => c[2].season)).toEqual(['2026', '2026']);
        expect(r.conferences[0].slug).toBe('power');
    });
});
