/**
 * G20: Team Stats' Box Score ('official-team-box', on) heads column 2, beside the Binion box ("Overall"), so
 * Expected Points stays directly under the Binion box in column 1. Real processed games through the whole page:
 * CFB 401729745 (ACU at NDSU, 2024) and NFL 401772944 (LV at DEN, 2025 wk 10), both finals.
 *
 * On a phone the three columns stack, so a phone copy of the Box Score leads column 1 (#540 design review: it sat
 * about 2,100px down, under all of column 1) and the md-up copy is hidden there.
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

const GAMES = {
    cfb: { id: 401729745, payload: gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString() },
    nfl: { id: 401772944, payload: gunzipSync(readFileSync(new URL('./fixtures/game-401772944-nfl.json.gz', import.meta.url))).toString() },
} as const;
type Lg = keyof typeof GAMES;

// 'game-story' (preview) reads sdv-db's tables for a final: none for these games, never a read
vi.mock('../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        for (const [lg, g] of Object.entries(GAMES)) {
            if (String(url).includes(`/${lg}/${g.id}/process`)) {
                return new Response(g.payload, { status: 200, headers: { 'content-type': 'application/json' } });
            }
        }
        throw new Error(`unexpected fetch in test: ${url}`);
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

let container: AstroContainer;
const games: Partial<Record<Lg, any>> = {};

beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    for (const lg of Object.keys(GAMES) as Lg[]) games[lg] = await retrieveProcessedGame(GAMES[lg].id, 30, lg);
}, 60_000);

const render = async (lg: Lg, officialBox: boolean) => {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    return container.renderToString(GamePage, {
        props: { id: GAMES[lg].id, game: structuredClone(games[lg]), league: lg },
        // 'game-phone-layout' (preview) turns the phone's Team Stats into tabs; this checks the column layout it replaces
        locals: { league: lg, flagOverrides: { 'official-team-box': officialBox, 'game-phone-layout': false } } as any,
        request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/game/${GAMES[lg].id}`),
    });
};

/** each Team Stats column's table headings (each table's first header cell, '' for none), in page order */
const columns = (html: string): string[][] => {
    const start = html.indexOf('id="span-stats"');
    // the island's own markup only: the 4th Downs panel follows it
    const end = html.indexOf('</astro-island>', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return html.slice(start, end).split('class="col-md-4').slice(1).map((col) =>
        [...col.matchAll(/<table\b[\s\S]*?<\/table>/g)].map((t) =>
            (t[0].match(/<th\b[^>]*>([\s\S]*?)<\/th>/)?.[1] ?? '').replace(/<[^>]+>/g, '').trim()));
};

// the public (flag-off) layout, which this change must leave exactly as it was
const PUBLIC = [
    ['Overall', 'Expected Points', 'Production', 'Rushing', 'Special Teams'],
    ['Explosiveness', 'Success', 'Early Downs', 'Late Downs', 'Middle 8'],
    ['Drives', 'Defensive', 'Turnovers'],
];

describe.each(Object.keys(GAMES) as Lg[])('%s game page, Team Stats columns', (lg) => {
    test('the Box Score heads column 2 from md up and leads column 1 on a phone; Expected Points still follows the Binion box', async () => {
        const html = await render(lg, true);
        expect(columns(html)).toEqual([['Box Score', ...PUBLIC[0]], ['Box Score', ...PUBLIC[1]], PUBLIC[2]]);
        // one copy per breakpoint: the phone's ahead of the Binion box, the md-up one at the head of column 2
        const island = html.slice(html.indexOf('id="span-stats"'));
        const phone = island.indexOf('<div class="d-md-none">'), wide = island.indexOf('<div class="d-none d-md-block">');
        expect(phone).toBeGreaterThan(-1);
        expect(wide).toBeGreaterThan(phone);
        expect(island.slice(phone, island.indexOf('Overall', phone))).toContain('Box Score');
        expect(island.slice(wide, wide + 4000)).toContain('Box Score');
    }, 60_000);

    test('with the flag off the columns are the public layout, with no Box Score', async () => {
        expect(columns(await render(lg, false))).toEqual(PUBLIC);
    }, 60_000);
});
