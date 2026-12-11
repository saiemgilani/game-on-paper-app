/**
 * The NFL player boards' parity flags (owner Q3, 2026-12-10), rendered from real Data API reads (fixtures/README.md):
 * 'nfl-weekly-leaders' (a ?week=N board and the scoreboard's Top performances, NFL 2026 week 13,
 * weekly-leaders-nfl-2026-w13.json.gz), 'nfl-leaderboard-consistency' (the five consistency columns,
 * nfl-player-consistency-2025.json) and 'nfl-leaderboard-division-filter' (an AFC / NFC / division select). Off, the
 * NFL board and scoreboard are the pre-flag pages byte for byte (snapshots written by main's code, before this change)
 * and no weekly read is made.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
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

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x')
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

const NFL_FLAGS = ['nfl-weekly-leaders', 'nfl-leaderboard-consistency', 'nfl-leaderboard-division-filter'];
const off = (base: Record<string, unknown>) => ({ ...base, flagOverrides: { ...(base.flagOverrides as object), ...Object.fromEntries(NFL_FLAGS.map((f) => [f, false])) } });
/** a public viewer, and a preview viewer with the three flags overridden off */
const OFF = { public: off({}), 'preview-off': off({ preview: true }) };

describe('the three NFL flags off: the NFL pages, byte for byte, and no weekly read', () => {
    test('the passing board, even asked for a week, a division and a consistency sort', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await board('?week=13&conference=afc-east&sort=EPAplay_sd', locals, { metric: 'EPAplay_sd' }))).toMatchFileSnapshot(`./__nfl_player_boards_byte_identity__/board-passing.${who}.html`);
            expect(reads).toEqual([]);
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
