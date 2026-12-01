/**
 * 'weekly-leaders' (roadmap TFD-1) rendered: the week mode of the CFB player boards and the scoreboard's
 * Top performances strip, from the Data API's real CFB 2026 week 13 reads (fixtures/README.md,
 * weekly-leaders-cfb-2026-w13.json.gz). Off, the board and the scoreboard are the pre-flag pages byte for
 * byte (snapshots written by main's code, before this change) and no weekly read is made.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { conferenceOptions } from '../src/utils/conferenceFilter';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/weekly-leaders-cfb-2026-w13.json.gz', import.meta.url))).toString());
const seasonRows = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url)).toString()).cfb_passing;
const games = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;

/** Every table read, by table name; each answers what the fixture holds for it (the week's reads are week 13's). */
const reads: string[] = [];
function answer(table: string, query: Record<string, string>): unknown[] {
    reads.push(table);
    if (table === 'adv_passing' && query.select === 'week') return query.order === 'week' ? fx.weeks.first : fx.weeks.last;
    if (table === 'schedule' || table.startsWith('adv_')) return query.week === '13' ? fx[table] : [];
    return fx[table] ?? [];
}
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => undefined,
    retrievePlayerSummaries: async () => seasonRows,
    retrieveSeasonConferences: async () => conferenceOptions(fx.passing),
    retrieveRows: async (_lg: string, table: string, query: Record<string, string>) => answer(table, query),
    retrieveRowsFrom: async (_src: unknown, table: string, query: Record<string, string>) => answer(table, query),
}));

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.length = 0; });

async function board(search: string, locals: Record<string, unknown>, category = 'passing', metric = 'TEPA') {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2026, category, metric },
        request: new Request(`https://gameonpaper.com/year/2026/players/${category}${search}`),
        locals: { league: 'cfb', ...locals } as App.Locals,
    });
}
async function scoreboard(locals: Record<string, unknown>, week = 13) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week, seasontype: 2, isScoreboard: true, games },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as App.Locals,
    });
}
/** a public viewer, and a preview viewer with the flag overridden off (the Header's league switch differs between them) */
const OFF = { public: {}, 'preview-off': { preview: true, flagOverrides: { 'weekly-leaders': false } } };

describe("'weekly-leaders' off: today's pages, byte for byte, and no weekly read", () => {
    test('the passing board, even asked for ?week=13', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await board('?week=13&sort=TEPA', locals))).toMatchFileSnapshot(`./__weekly_byte_identity__/board-passing.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
    test('the scoreboard', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await scoreboard(locals))).toMatchFileSnapshot(`./__weekly_byte_identity__/scoreboard.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
});
