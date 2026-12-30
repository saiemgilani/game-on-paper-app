/**
 * The NFL player boards' parity flags (owner Q3, 2026-12-10), rendered from real Data API reads (fixtures/README.md):
 * 'nfl-weekly-leaders' (a ?week=N board and the scoreboard's Top performances, NFL 2026 week 13,
 * weekly-leaders-nfl-2026-w13.json.gz), 'nfl-leaderboard-consistency' (the five consistency columns,
 * nfl-player-consistency-2025.json) and 'nfl-leaderboard-division-filter' (an AFC / NFC / division select). Off, the
 * NFL board and scoreboard are the pre-flag pages byte for byte (snapshots written by main's code, before this change)
 * and no weekly read is made.
 */
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { normalizeAstroSnapshot } from './helpers/normalizeAstroSnapshot';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/weekly-leaders-nfl-2026-w13.json.gz', import.meta.url))).toString());
const cons = JSON.parse(readFileSync(new URL('./fixtures/nfl-player-consistency-2025.json', import.meta.url), 'utf8'));
const games = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-nfl-2026-w13.json.gz', import.meta.url))).toString());

/** Every table read, by table name, with its query; each answers what the fixture holds for it (the week's reads are week 13's). */
const reads: { table: string; query: Record<string, string> }[] = [];
let failing: string | null = null;
/** the season rows retrievePlayerSummaries answers with, and the extra filters each of its reads asked for */
let seasonRows: Record<string, unknown>[] = cons.passing;
const summaryFilters: Record<string, string>[] = [];
function answer(table: string, query: Record<string, string>): unknown[] {
    reads.push({ table, query });
    if (table === failing) throw new Error(`${table} is down`);
    if (table === 'adv_passing' && query.select === 'week') return query.order === 'week' ? fx.weeks.first : fx.weeks.last;
    if (table === 'espn_schedule' || table === 'espn_player_box' || table.startsWith('adv_')) return query.week === '13' ? fx[table] : [];
    return fx[table] ?? [];
}
// nothing else answers: a board's conference and division options are fixed, so a down Data API can't drop a filter
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        reads.push({ table: new URL(url).pathname.split('/').at(-1)!, query: Object.fromEntries(new URL(url).searchParams) });
        return new Response('down', { status: 503 });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    return {
        ...real,
        sdvIngestStamp: async () => undefined,
        retrievePlayerSummaries: async (...args: unknown[]) => {
            const extra = (args[9] ?? {}) as Record<string, string>;
            summaryFilters.push(extra);
            // a filtered read answers the rows its equality filters keep, as the Data API does
            return seasonRows.filter((r) => Object.entries(extra).every(([k, v]) => k.includes('__') || String(r[k]) === v));
        },
        retrieveRows: async (_lg: string, table: string, query: Record<string, string>) => answer(table, query),
        retrieveRowsFrom: async (_src: unknown, table: string, query: Record<string, string>) => answer(table, query),
    };
});

const normalize = (html: string) => normalizeAstroSnapshot(html)
    .replace(/\d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2} [AP]M/g, '<local-date>');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.length = 0; summaryFilters.length = 0; failing = null; seasonRows = cons.passing; });

const pageAstro = (url: string, locals: any) => ({ url: new URL(url), locals, cache: { set: () => {} }, response: { headers: new Headers() } });
/** As pages/nfl/year/[year]/players/[category].astro does it: the week read in the page's frontmatter, then the board. */
async function board(search: string, locals: Record<string, unknown>, { season = 2026, category = 'passing', metric = 'TEPA' } = {}) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    const { prepareWeekRead } = await import('../src/routes/leaderboards');
    const url = `https://gameonpaper.com/nfl/year/${season}/players/${category}${search}`;
    const all = { league: 'nfl', ...locals } as App.Locals;
    const weekRead = await (prepareWeekRead as any)?.(pageAstro(url, all), 'nfl', season, category);
    return container.renderToString(Page, {
        props: { season, category, metric, ...(weekRead ? { weekRead } : {}) },
        request: new Request(url),
        locals: all,
    });
}
async function scoreboard(locals: Record<string, unknown>, week = 13) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week, seasontype: 2, isScoreboard: true, games },
        request: new Request('https://gameonpaper.com/nfl/scoreboard'),
        locals: { league: 'nfl', ...locals } as App.Locals,
    });
}

const NFL_FLAGS = ['nfl-weekly-leaders', 'nfl-leaderboard-consistency', 'nfl-leaderboard-division-filter', 'usage-leaderboard', 'pwa', 'football-count-grouping', 'print-export'];
const off = (base: Record<string, unknown>) => ({ ...base, flagOverrides: { ...(base.flagOverrides as object), ...Object.fromEntries(NFL_FLAGS.map((f) => [f, false])), 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'nfl-metric-help': false, 'leaderboards-v2': false } });
/** a public viewer, and a preview viewer with the three flags overridden off */
const OFF = { public: off({}), 'preview-off': off({ preview: true }) };

describe('the three NFL flags off: the NFL pages, byte for byte, and no weekly read', () => {
    test('the passing board, even asked for a week, a division and a consistency sort', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await board('?week=13&conference=afc-east&sort=EPAplay_sd', locals, { metric: 'EPAplay_sd' }))).toMatchFileSnapshot(`./__nfl_player_boards_byte_identity__/board-passing.${who}.html`);
            expect(reads).toEqual([]);
            // the season read is today's: no conference or division filter
            expect(summaryFilters.every((q) => !('conference' in q) && !('division' in q))).toBe(true);
        }
    }, 60_000);
    test('the 2025 receiving board by EPA/play, asked for a week and a conference', async () => {
        seasonRows = cons.receiving;
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await board('?week=13&conference=nfc', locals, { season: 2025, category: 'receiving', metric: 'EPAplay' }))).toMatchFileSnapshot(`./__nfl_player_boards_byte_identity__/board-receiving-2025.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
    test('the scoreboard', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await scoreboard(locals))).toMatchFileSnapshot(`./__nfl_player_boards_byte_identity__/scoreboard.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
});


/** the preview viewer: all three flags on */
const PREVIEW = { preview: true };
const strip = (html: string) => html.replace(/<script[\s\S]*?<\/script>/g, '');
/** a board's body rows, by their cell texts */
function rowsOf(html: string): string[][] {
    const body = strip(html).split('<tbody')[1]?.split('</tbody>')[0] ?? '';
    return body.split('<tr').slice(1).map((tr) => [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
}

describe("'nfl-weekly-leaders' on: the NFL 2026 week 13 boards and Top performances", () => {
    test('the passing board ranks the week\'s regular-season passers, each linked to his ESPN id', async () => {
        const html = await board('?week=13', PREVIEW);
        expect(html).toContain('data-week="13" data-flag="nfl-weekly-leaders"');
        const rows = rowsOf(html);
        // Bo Nix, 23/27 for 258 and 3 TD vs Miami: the week's best passing game by total EPA
        expect(rows[0].slice(0, 2).join(' ')).toMatch(/^1 Bo Nix/);
        expect(html).toContain('href="/nfl/players/4426338?season=2026"');
        expect(html).toContain('href="/nfl/game/401873103"');
        // A failed ESPN request must leave a fixed slot. The adjacent team name labels the link.
        const logos = [...html.matchAll(/<picture class="team-logo-\d+"><source [^>]+><img class="me-2"[^>]*><\/picture><span>[^<]+<\/span>/g)];
        expect(logos).toHaveLength(rows.length);
        expect(logos[0][0]).toContain('/i/teamlogos/nfl/500-dark/den.png&amp;w=100&amp;h=100');
        expect(logos[0][0]).toContain('/i/teamlogos/nfl/500/den.png&amp;w=100&amp;h=100');
        for (const [logo] of logos) {
            expect(logo).toContain('width="20" height="20"');
            // Astro serializes a bound empty string as a bare alt attribute.
            expect(logo).toMatch(/ alt(?:="")?>/);
        }
        // every passer read is linked (the box score names all 35 by ESPN id)
        expect((strip(html).split('<tbody')[1].match(/href="\/nfl\/players\//g) ?? []).length).toBe(rows.length);
        // the regular season only, every game of the week: no FBS select, and the preseason is not read
        const week = reads.filter((r) => r.query.week === '13');
        expect(week.map((r) => r.table).sort()).toEqual(['adv_passing', 'espn_player_box', 'espn_schedule']);
        for (const r of week.filter((r) => r.table !== 'espn_schedule')) expect(r.query.season_type).toBe('2');
        expect(week.find((r) => r.table === 'espn_schedule')!.query).toMatchObject({ season_type: 'regular' });
        expect(week.find((r) => r.table === 'espn_schedule')!.query.select).not.toContain('fbs_game');
        // the season rows, for the pre-2015 ids and each team's conference and division
        expect(reads.find((r) => r.table === 'passing')!.query.select).toBe('player_id,passer_player_name,team_id,conference,division');
    }, 60_000);
    test("a rusher's count is his rushes less kneel-downs, and the one-game minimum is 7 of them", async () => {
        const html = await board('?week=13&sort=EPAplay', PREVIEW, { category: 'rushing', metric: 'EPAplay' });
        expect(html).toContain('min. 7 rushes in the game, scrambles in and kneel-downs out');
        const rows = rowsOf(html);
        const by = (name: string) => rows.find((r) => r[1].startsWith(name));
        // Shedeur Sanders: 11 carries in the box score, one a kneel-down, so 10 rushes; his line keeps the box score's 11
        expect(by('Shedeur Sanders')).toBeDefined();
        expect(by('Shedeur Sanders')!.join(' ')).toMatch(/11 car,.* 10 /);
        // Baker Mayfield: 7 carries, 4 of them kneel-downs: 3 rushes, under the minimum
        expect(by('Baker Mayfield')).toBeUndefined();
        // Josh Allen: 8 carries, no kneel-down, on the board
        expect(by('Josh Allen')).toBeDefined();
    }, 60_000);
    test('the scoreboard lists the five best NFL games of the week, linked, and its board link keeps the league', async () => {
        const sb = await scoreboard(PREVIEW);
        expect(sb).toContain('data-flag="scoreboard-pins" data-league="nfl" data-season="2026"');
        const section = sb.split('id="top-performances"')[1]?.split('</section>')[0] ?? '';
        expect(sb).toContain('id="top-performances" class="mb-3" data-flag="nfl-weekly-leaders"');
        expect(section).toContain('Top performances, week 13</h2>');
        expect(section).toContain('regular-season games.');
        expect(section).toContain('href="/nfl/year/2026/players/passing?sort=TEPA&amp;week=13"');
        expect(section.match(/data-top-performance=/g)).toHaveLength(5);
        expect(section).toContain('href="/nfl/players/4426338?season=2026"'); // Bo Nix, +21.8
        expect(section).toContain('(+21.8 EPA)');
    }, 60_000);
    test("the week select's island is told the league", async () => {
        const html = await board('', PREVIEW);
        expect(html).toMatch(/WeekSelect[^>]*props="[^"]*&quot;league&quot;:\[0,&quot;nfl&quot;\]/);
    }, 60_000);
});

describe("'nfl-leaderboard-division-filter' on", () => {
    test("the fixed options are the season's own conferences and divisions, and need no read", async () => {
        const { conferenceOptions } = await import('../src/utils/conferenceFilter');
        const { retrieveSeasonConferences } = await import('../src/resources/sdv');
        expect(await retrieveSeasonConferences(2026, 'nfl')).toEqual([...conferenceOptions(fx.team_summaries), ...conferenceOptions(fx.team_summaries, 'division')]);
        expect(reads).toEqual([]);
    });
    test('one select: All NFL, then AFC and NFC, then the eight divisions; no Power / Group', async () => {
        const html = await board('?conference=afc-east', PREVIEW);
        const select = html.split('id="lb-nfl-filter"')[1]?.split('</select>')[0] ?? '';
        expect(html).toContain('data-flag="nfl-leaderboard-division-filter"');
        expect(select).toContain('>All NFL</option>');
        expect([...select.matchAll(/<optgroup label="([^"]+)">/g)].map((m) => m[1])).toEqual(['Conference', 'Division']);
        const names = [...select.matchAll(/>([^<]+)<\/option>/g)].map((m) => m[1]);
        expect(names).toEqual(['All NFL', 'AFC', 'NFC', 'AFC East', 'AFC North', 'AFC South', 'AFC West', 'NFC East', 'NFC North', 'NFC South', 'NFC West']);
        expect(select).toContain('<option value="/nfl/year/2026/players/passing?sort=TEPA&amp;conference=afc-east" selected>AFC East</option>');
        expect(html).not.toContain('Power');
        expect(html).not.toContain('All FBS');
    }, 60_000);
    test('a division board reads that division\'s rows, ranks them by NFL rank, and the metric dropdown keeps it', async () => {
        seasonRows = cons.passing;
        const html = await board('?conference=afc-east', PREVIEW, { season: 2025 });
        expect(summaryFilters.some((q) => q.division === 'AFC East' && q.conference === undefined)).toBe(true);
        expect(html).toContain('<abbr title="Rank among all NFL players, kept when the board is filtered">NFL Rk</abbr>');
        expect(html).toMatch(/PlayerMetricDropdown[^>]*props="[^"]*&quot;classSearch&quot;:\[0,&quot;&amp;conference=afc-east&quot;\]/);
    }, 60_000);
    test('a conference board reads the conference column; ?tier= is not read on the NFL', async () => {
        seasonRows = cons.receiving;
        await board('?conference=nfc', PREVIEW, { season: 2025, category: 'receiving', metric: 'EPAplay' });
        expect(summaryFilters.some((q) => q.conference === 'NFC' && q.division === undefined)).toBe(true);
        summaryFilters.length = 0;
        const html = await board('?tier=g6', PREVIEW, { season: 2025, category: 'receiving', metric: 'EPAplay' });
        expect(summaryFilters).toEqual([{}]);
        expect(html).toContain('>All NFL</option>');
    }, 60_000);
    test('a week board filtered to a division keeps only its teams, and says so when none qualify', async () => {
        const html = await board('?week=13&conference=afc-east', PREVIEW, { category: 'rushing', metric: 'TEPA' });
        // Rhamondre Stevenson (17 rushes), James Cook III (15), Josh Allen (8) and Ollie Gordon II (7): Buffalo, Miami,
        // New England and the Jets are the division; Tommy DeVito's 6 carries hold 3 kneel-downs
        expect(rowsOf(html).map((r) => r[1].split(' ').slice(0, 2).join(' ')).sort()).toEqual(['James Cook', 'Josh Allen', 'Ollie Gordon', 'Rhamondre Stevenson']);
        // the fixture's week 12 has no rows: the board names the division it was filtered to
        const empty = await board('?week=12&conference=afc-east', PREVIEW, { category: 'rushing', metric: 'TEPA' });
        expect(empty).toContain('No qualifying players in week 12 in the AFC East.');
    }, 60_000);
});

describe("'nfl-leaderboard-consistency' on", () => {
    test('the season board gets the five columns from the producer, and the table its flag root', async () => {
        seasonRows = cons.receiving;
        const html = await board('', PREVIEW, { season: 2025, category: 'receiving', metric: 'TEPA' });
        expect(html).toContain('data-flag="nfl-leaderboard-consistency"');
        for (const h of ['Game σ', 'Floor', 'Ceiling', 'Boom %', 'Bust %']) expect(html).toContain(h);
        // Jaxon Smith-Njigba 2025: boom 23.5%, bust 17.6% over 17 games, as nfl.receiving carries them
        const jsn = rowsOf(html).find((r) => r[1].includes('Smith-Njigba'))!;
        expect(jsn.slice(-2)).toEqual(['23.5%', '17.6%']);
    }, 60_000);
    test('Bust % has no published rank: Rk is the position, and players on the same share are marked tied', async () => {
        seasonRows = cons.receiving;
        const html = await board('?sort=bust_rate', PREVIEW, { season: 2025, category: 'receiving', metric: 'bust_rate' });
        expect(summaryFilters[0]).toMatchObject({ TEPA_rank__isnull: 'false' });
        // the 2025 receivers in the capture: two at 3/16, three at 3/17, six at 2/17, one below
        const ranks = (page: string) => rowsOf(page).map((r) => r[0]).filter(Boolean); // the header rows have no rank
        const share = (cons.receiving as { bust_rate: number }[]).map((r) => r.bust_rate).sort((a, b) => b - a);
        expect(ranks(html)).toEqual(['T-1', 'T-1', 'T-3', 'T-3', 'T-3', 'T-6', 'T-6', 'T-6', 'T-6', 'T-6', 'T-6', '12']);
        // no two floors are equal, so none is marked
        const floor = await board('?sort=EPAplay_p10', PREVIEW, { season: 2025, category: 'receiving', metric: 'EPAplay_p10' });
        expect(ranks(floor)).toEqual(share.map((_, i) => String(i + 1)));
    }, 60_000);
    test('a week board has no consistency columns (one game per row)', async () => {
        const html = await board('?week=13', PREVIEW);
        expect(html).not.toContain('data-flag="nfl-leaderboard-consistency"');
        expect(html).not.toContain('Boom %');
    }, 60_000);
});
