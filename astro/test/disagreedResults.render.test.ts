/**
 * 'disagreed-results' (roadmap TFD-7) rendered: the CFB week page's "Where the numbers disagreed" section, from the
 * real 2026 week 13 FBS scoreboard and the Data API's cfb.paper_index_games rows for that week (fixtures/README.md,
 * cfb-disagreed-2026-w13.json.gz). Off, the week page is the pre-flag page byte for byte (snapshots written by this
 * file run on origin/main af0b1854a, before the flag existed) and no Paper Index read is made.
 */
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-disagreed-2026-w13.json.gz', import.meta.url))).toString());
const events = fx.scoreboard.content.sbData.events;

const reads: { table: string; query: Record<string, string> }[] = [];
/** a read that throws, as a strict read does on an outage */
let failing = false;
/** rows served in place of the fixture's (a constructed case) */
let served: unknown[] | null = null;
function answer(table: string, query: Record<string, string>): unknown[] {
    reads.push({ table, query });
    if (table !== 'paper_index_games') return [];
    if (failing) throw new Error('paper_index_games is down');
    return served ?? (query.week === '13' && query.season_type === '2' ? fx.paper_index_games : []);
}
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => undefined,
    retrieveRows: async (_lg: string, table: string, query: Record<string, string>) => answer(table, query),
    retrieveRowsFrom: async (_src: unknown, table: string, query: Record<string, string>) => answer(table, query),
}));

// the week route's games read (routes/week.ts loadWeek): the fixture's scoreboard
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    getRemoteGames: async () => structuredClone(events),
}));

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
// the LocalDate island prints kickoffs in the host's time zone (ET here, UTC on CI), so those are host bytes too
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x')
    .replace(/\d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2} [AP]M/g, '<local-date>');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.length = 0; failing = false; served = null; });

async function weekPage(locals: Record<string, unknown>, opts: { isScoreboard?: boolean; week?: number; seasontype?: number; games?: any[]; paperIndex?: unknown[] | null } = {}) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const { isScoreboard = false, week = 13, seasontype = 2, games = events } = opts;
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week, seasontype, isScoreboard, games: structuredClone(games), ...('paperIndex' in opts ? { paperIndex: opts.paperIndex } : {}) },
        request: new Request(`https://gameonpaper.com/year/2026/type/${seasontype}/week/${week}`),
        locals: { league: 'cfb', ...locals } as App.Locals,
    });
}
/** the other preview features on the week page stay off, so each is its own test's */
const OTHERS = { 'weekly-leaders': false, 'scoreboard-compact': false, 'gop-plus': false, 'spice-cues': false };
/** a public viewer, and a preview viewer with every flag on this page overridden off */
// 'weekly-leaders' is public ('on'), so the public render turns it off by override, as the preview one does; so is
// 'cfb-conference-ladder' (the college header's Conferences entry), off in both; and 'disagreed-results' itself, now on
const OFF = { public: { flagOverrides: { 'weekly-leaders': false, 'cfb-conference-ladder': false, 'disagreed-results': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } }, 'preview-off': { preview: true, flagOverrides: { ...OTHERS, 'disagreed-results': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } } };
const ON = { flagOverrides: { ...OTHERS, 'disagreed-results': true } };

const section = (html: string) => html.match(/<section aria-labelledby="disagreed-results-heading"[\s\S]*?<\/section>/)?.[0] ?? '';
const items = (html: string) => [...section(html).matchAll(/<li[^>]*data-disagreed-game="(\d+)"[^>]*>([\s\S]*?)<\/li>/g)]
    .map(([, id, body]) => ({ id, text: body.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() }));

describe("'disagreed-results' off: today's week page, byte for byte, and no Paper Index read", () => {
    test('the 2026 week 13 page', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await weekPage(locals))).toMatchFileSnapshot(`./__disagreed_byte_identity__/week-2026-2-13.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
});

describe("'disagreed-results' is public: an anonymous viewer's week page has the section, with no override", () => {
    test('the default render', async () => {
        const html = await weekPage({});
        expect(section(html)).toContain('Where the numbers disagreed');
        expect(items(html)).toHaveLength(9);
        expect(reads.filter((r) => r.table === 'paper_index_games')).toHaveLength(1);
    }, 60_000);
});

describe("'disagreed-results' on, from the real week 13 rows", () => {
    test('one read of the week, by season, week and season type', async () => {
        await weekPage(ON);
        expect(reads).toHaveLength(1);
        expect(reads[0].table).toBe('paper_index_games');
        expect(reads[0].query).toMatchObject({ season: '2026', week: '13', season_type: '2' });
    }, 60_000);

    test("every final on the page whose loser had the higher share, and nothing else, widest gap first", async () => {
        const got = items(await weekPage(ON));
        // the selection, re-derived here from the fixture rows and the page's scores, not from the code under test
        const onPage = new Set(events.map((e: any) => e.id));
        const expected = fx.paper_index_games
            .filter((r: any) => onPage.has(String(r.game_id)) && r.won === false && r.paper_share >= 0.6)
            .sort((a: any, b: any) => b.paper_share - a.paper_share)
            .map((r: any) => String(r.game_id));
        expect(expected).toHaveLength(9);
        expect(got.map((g) => g.id)).toEqual(expected);
        // and every one is a final the page itself shows the row's team losing
        for (const id of expected) {
            const e = events.find((x: any) => x.id === id);
            const r = fx.paper_index_games.find((x: any) => String(x.game_id) === id && x.won === false);
            const c = e.competitions[0].competitors;
            const mine = c.find((x: any) => Number(x.id) === r.team_id), theirs = c.find((x: any) => Number(x.id) !== r.team_id);
            expect(e.status.type.completed, id).toBe(true);
            expect(Number(mine.score), id).toBeLessThan(Number(theirs.score));
        }
    }, 60_000);

    // Hand-checked against the published release (sportsdataverse-data cfb_paper_index_games_2026.parquet, which equals
    // the Data API on all 154 week 13 rows): Tulsa 0.919288 at UTSA, a 22-28 loss; Oregon 0.889359 v Washington, 27-33;
    // Louisville 0.753335 at Kentucky, 21-24.
    test.each([
        ['401862840', 'UTSA 28, Tulsa 22 Deserved Win %: TLSA 92%, UTSA 8%'],
        ['401858541', 'Washington 33, Oregon 27 Deserved Win %: ORE 89%, WASH 11%'],
        ['401856761', 'Kentucky 24, Louisville 21 Deserved Win %: LOU 75%, UK 25%'],
    ])('spot-check %s', async (id, text) => {
        const html = await weekPage(ON);
        expect(items(html).find((g) => g.id === id)?.text).toBe(text);
        expect(section(html)).toContain(`href="/game/${id}"`);
    }, 60_000);

    test('the copy is a model observation, with the season labelled as the producer labels it (2026: untested)', async () => {
        const s = section(await weekPage(ON));
        expect(s).toContain('Where the numbers disagreed');
        expect(s).toContain("Deserved Win % is a model's read of how each team played");
        expect(s).toContain("The result stands; the model's read of the play differs.");
        expect(s).toContain('the game page computes its own read live, and the two can differ.');
        expect(s).toContain('Outside the fit window: The Deserved Win % model was neither fit nor tested on 2026&#39;s games');
        expect(s).toContain('read these numbers with extra caution');
        expect(s).toContain('The model has no home-field term');
        expect(s).not.toContain('In-sample season');
    }, 60_000);

    test.each([
        ['train', 'In-sample season: The Deserved Win % model was fit on 2026&#39;s games, so it has already seen these results.'],
        ['holdout', 'Holdout season: The Deserved Win % model was not fit on 2026&#39;s games; it was tested on them.'],
    ])('a %s season (constructed: the week 13 rows relabelled)', async (span, text) => {
        served = fx.paper_index_games.map((r: any) => ({ ...r, paper_index_span: span }));
        expect(section(await weekPage(ON))).toContain(text);
    }, 60_000);

    test('a failed read is no section and the page still renders', async () => {
        failing = true;
        const html = await weekPage(ON);
        expect(section(html)).toBe('');
        expect(html).toContain("Game border color guide");
    }, 60_000);

    test("the week route reads the rows, so a failed read keeps the page out of the cache (a past week caches for a year)", async () => {
        const { loadWeek } = await import('../src/routes/week');
        const route = (locals: Record<string, unknown>) => {
            const sets: unknown[] = []; const headers = new Headers();
            const astro = { params: { year: '2025', type: '2', week: '13' }, url: new URL('https://gameonpaper.com/year/2025/type/2/week/13'),
                locals: { league: 'cfb', ...locals }, cache: { set: (v: unknown) => sets.push(v) }, response: { headers } } as any;
            return { astro, sets, headers };
        };
        const ok = route(ON);
        const r = await loadWeek(ok.astro, 'cfb');
        expect(reads.map((x) => x.query)).toEqual([expect.objectContaining({ season: '2025', week: '13', season_type: '2' })]);
        expect(r.paperIndex).toEqual(fx.paper_index_games);
        expect(ok.sets).toHaveLength(1);
        expect(ok.sets[0]).not.toBe(false);
        expect(ok.headers.get('Cache-Control')).toBeNull();

        reads.length = 0; failing = true;
        const bad = route(ON);
        const r2 = await loadWeek(bad.astro, 'cfb');
        expect(r2.paperIndex).toBeNull();
        expect(bad.sets.at(-1)).toBe(false);
        expect(bad.headers.get('Cache-Control')).toBe('no-store');

        reads.length = 0; failing = false;
        const off = route(OFF.public);
        expect('paperIndex' in (await loadWeek(off.astro, 'cfb'))).toBe(false);
        expect(reads).toEqual([]);
        expect('paperIndex' in (await loadWeek({ ...route(ON).astro, locals: { league: 'nfl', ...ON } }, 'nfl'))).toBe(false);
        expect(reads).toEqual([]);
    }, 60_000);

    test("the route's rows are what the section shows, with no second read; its failure (null) is no section", async () => {
        const html = await weekPage(ON, { paperIndex: fx.paper_index_games });
        expect(reads).toEqual([]);
        expect(items(html)).toHaveLength(9);
        expect(section(await weekPage(ON, { paperIndex: null }))).toBe('');
        expect(reads).toEqual([]);
    }, 60_000);

    test('a week with no rows is no section', async () => {
        expect(section(await weekPage(ON, { week: 12 }))).toBe('');
    }, 60_000);

    test('a postseason page reads season type 3', async () => {
        await weekPage(ON, { seasontype: 3, week: 1 });
        expect(reads[0].query).toMatchObject({ season: '2026', week: '1', season_type: '3' });
    }, 60_000);

    // CONSTRUCTED edge cases on the Tulsa at UTSA final (401862840: Tulsa 0.919 and lost 22-28), each one a guard
    // that, removed, would let a wrong row through
    const TULSA = '401862840';
    const tulsaRows = () => fx.paper_index_games.filter((r: any) => String(r.game_id) === TULSA);
    const withGame = (edit: (e: any) => void) => events.map((e: any) => {
        if (e.id !== TULSA) return e;
        const c = structuredClone(e); edit(c); return c;
    });
    const listed = async (games = events) => items(await weekPage(ON, { games })).map((g) => g.id);

    test('string ids in the rows still match the page', async () => {
        served = tulsaRows().map((r: any) => ({ ...r, game_id: String(r.game_id), team_id: String(r.team_id) }));
        expect(await listed()).toEqual([TULSA]);
    }, 60_000);

    test('a final the page shows the other way round (the row loser won on the page) is no row', async () => {
        served = tulsaRows();
        expect(await listed(withGame((e) => { for (const c of e.competitions[0].competitors) c.score = c.homeAway === 'home' ? '20' : '22'; }))).toEqual([]);
        expect(await listed(withGame((e) => { for (const c of e.competitions[0].competitors) c.winner = c.homeAway === 'away'; }))).toEqual([]);
    }, 60_000);

    test('a game not yet final, or a final with a missing score, is no row', async () => {
        served = tulsaRows();
        expect(await listed(withGame((e) => { e.status.type.completed = false; }))).toEqual([]);
        expect(await listed(withGame((e) => { for (const c of e.competitions[0].competitors) delete c.score; }))).toEqual([]);
    }, 60_000);

    test('a row for a game the page does not show is no row', async () => {
        served = [...tulsaRows(), { game_id: 999999999, team_id: 1, won: false, paper_share: 0.9, opp_share: 0.1, paper_index_span: 'out_of_span' }];
        expect(await listed()).toEqual([TULSA]);
    }, 60_000);

    // M-LUCK review B2: below 0.60 the fit's own calibration error is as large as the gap, so it is no disagreement
    test.each([[0.52, false], [0.599, false], [0.6, true]])('a loser at %s is listed: %s', async (share, shown) => {
        served = tulsaRows().map((r: any) => ({ ...r, paper_share: r.won ? 1 - share : share, opp_share: r.won ? share : 1 - share }));
        expect(items(await weekPage(ON))).toEqual(shown ? [{ id: TULSA, text: 'UTSA 28, Tulsa 22 Deserved Win %: TLSA 60%, UTSA 40%' }] : []);
    }, 60_000);

    test('never on the scoreboard, and never for the NFL', async () => {
        expect(section(await weekPage(ON, { isScoreboard: true }))).toBe('');
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const nfl = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 13, seasontype: 2, isScoreboard: false, games: structuredClone(events) },
            request: new Request('https://gameonpaper.com/nfl/year/2026/type/2/week/13'),
            locals: renderLocals({ league: 'nfl', ...ON }),
        });
        expect(section(nfl)).toBe('');
        expect(reads).toEqual([]);
    }, 60_000);
});

describe('M-LUCK review guarantees', () => {
    test('the threshold can never print a 50-50 loser, and the copy names the threshold in force', async () => {
        const { MIN_LOSER_SHARE } = await import('../src/resources/disagreedResults');
        expect(MIN_LOSER_SHARE).toBeGreaterThanOrEqual(0.505);
        expect(section(await weekPage(ON))).toContain(`a team with a Deserved Win % of at least ${Math.round(MIN_LOSER_SHARE * 100)}% lost`);
    }, 60_000);

    test('a span value the site does not know is named, not called unpublished', async () => {
        const { paperIndexSpanNote } = await import('../src/utils/paperIndexSpan');
        expect(paperIndexSpanNote('refit', 2027)).toEqual(['Fit window', 'The data labels 2027 "refit", a fit window this page does not describe yet.']);
        for (const missing of [null, undefined, '']) expect(paperIndexSpanNote(missing, 2027)[0]).toBe('Fit window not published');
    });
});

describe('a week URL that cannot exist is never read (any season, type or week in a URL would be its own Data API read)', () => {
    test('paperIndexWeekReadable: listed seasons and the next; type 2 weeks 1-17, type 3 week 1', async () => {
        const { paperIndexWeekReadable, MAX_PAPER_INDEX_WEEK } = await import('../src/resources/disagreedResults');
        const { AVAILABLE_SEASONS, CURRENT_YEAR } = await import('../src/utils/constants');
        const first = AVAILABLE_SEASONS[0], last = AVAILABLE_SEASONS[AVAILABLE_SEASONS.length - 1];
        expect(last).toBe(CURRENT_YEAR);
        for (const [season, type, week] of [[first, 2, 1], [last, 2, 13], [last + 1, 2, 1], [2026, 3, 1], [2024, 2, 16], [2026, 2, MAX_PAPER_INDEX_WEEK[2]], [2026, 3, MAX_PAPER_INDEX_WEEK[3]]]) {
            expect(paperIndexWeekReadable(season, type, week), `${season}/${type}/${week}`).toBe(true);
        }
        for (const [season, type, week] of [[first - 1, 2, 1], [last + 2, 2, 1], [2026, 1, 1], [2026, 4, 1], [2026, 2, 0], [2026, 2, -3], [2026, 2, MAX_PAPER_INDEX_WEEK[2] + 1], [2026, 3, 2], [2026, 3, 0], [2026, 2, 999999], [2026, 2, 1.5], [NaN, 2, 1]]) {
            expect(paperIndexWeekReadable(season, type, week), `${season}/${type}/${week}`).toBe(false);
        }
    });

    test('retrievePaperIndexWeek answers no rows for such a week without reading, and still reads a real one', async () => {
        const { retrievePaperIndexWeek } = await import('../src/resources/disagreedResults');
        for (const [season, type, week] of [[1999, 2, 1], [2026, 9, 1], [2026, 2, 0], [2026, 2, 999999]]) {
            await expect(retrievePaperIndexWeek(season, type, week)).resolves.toEqual([]);
        }
        expect(reads).toEqual([]);
        await retrievePaperIndexWeek(2026, 2, 13);
        expect(reads).toHaveLength(1);
    });

    test('a week page for such a week renders with no section and no read (the section\'s own fallback read is guarded too)', async () => {
        const html = await weekPage(ON, { week: 999999 });
        expect(section(html)).toBe('');
        expect(reads).toEqual([]);
    }, 60_000);
});
