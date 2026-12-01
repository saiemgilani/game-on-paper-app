/**
 * G20: Team Stats' Box Score ('official-team-box', preview) heads column 2, beside the Binion box ("Overall"), so
 * Expected Points stays directly under the Binion box in column 1. Real processed games through the whole page:
 * CFB 401729745 (ACU at NDSU, 2024) and NFL 401772944 (LV at DEN, 2025 wk 10), both finals.
 *
 * On a phone the three columns stack, so the order reads column 1 (Overall, Expected Points, Production, Rushing,
 * Special Teams), then Box Score at the head of column 2.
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
        locals: { league: lg, flagOverrides: { 'official-team-box': officialBox } } as any,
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
    test('the Box Score heads column 2, and Expected Points follows the Binion box in column 1', async () => {
        expect(columns(await render(lg, true))).toEqual([PUBLIC[0], ['Box Score', ...PUBLIC[1]], PUBLIC[2]]);
    }, 60_000);

    test('with the flag off the columns are the public layout, with no Box Score', async () => {
        expect(columns(await render(lg, false))).toEqual(PUBLIC);
    }, 60_000);
});
