import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';

// The NFL Plus team boards (owner 2026-12-06): Turnover Luck and Situational, rendered from real 2025 rows.
// Turnover Luck reads test/fixtures/team-summaries-nfl-2025.json (captured 2026-09-30, carries the expected-turnover
// and turnover-luck columns); Situational reads test/fixtures/nfl-situational-2025.json (captured 2026-12-06).
const luck = JSON.parse(readFileSync(new URL('./fixtures/team-summaries-nfl-2025.json', import.meta.url)).toString()).data;
const situational = JSON.parse(readFileSync(new URL('./fixtures/nfl-situational-2025.json', import.meta.url)).toString()).data;

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // only the two boards' categories get rows: a read sent with any other category fails the test
    retrieveTeamSummaries: async ({ category }: { category?: string }) => {
        if (category === 'situational') return situational;
        if (category === 'turnover-luck') return luck;
        throw new Error(`unexpected team_summaries category ${category}`);
    },
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const FLAGS_ON = { 'nfl-turnover-luck': true, 'nfl-situational': true };

async function render(category: string, metric?: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category, metric: metric ?? modifyMetricForCategory(category, 'net_adj_epa') },
        request: new Request(`https://gameonpaper.com/nfl/year/2025/teams/${category}`),
        locals: { league: 'nfl', flagOverrides: FLAGS_ON } as any,
    });
}

/** The team ids in board order (each row links /nfl/year/2025/team/<id>), first occurrence only. */
const order = (html: string) => [...new Set([...html.matchAll(/href="\/nfl\/year\/2025\/team\/(\d+)"/g)].map((m) => m[1]))];

describe('NFL Plus team boards', () => {
    test('Turnover Luck: its columns, NFL copy, all 32 teams, luckiest first', async () => {
        const html = await render('turnover-luck');
        for (const h of ['Giveaways/G', 'Exp Takeaways/G', 'TO Margin/G', 'Turnover Luck']) expect(html).toContain(h);
        expect(html).toContain('2025 NFL Turnover Luck Rankings');
        expect(html).toContain('data-flag="nfl-turnover-luck"');
        expect(html).toContain('Expected turnovers are a model estimate.');
        expect(html).not.toContain('Adj EPA/Play accounts for');
        expect(html).not.toContain('>N/A<');
        const ids = order(html);
        expect(ids.length).toBe(32);
        // the default sort is the board's first column, turnover luck: luckiest first
        const luckiest = luck.reduce((a: any, b: any) => (b.turnover_luck > a.turnover_luck ? b : a));
        expect(ids[0]).toBe(String(luckiest.team_id));
        // giveaways sort fewest first
        const fewest = luck.reduce((a: any, b: any) => (b.turnovers_off < a.turnovers_off ? b : a));
        expect(order(await render('turnover-luck', 'turnovers_off'))[0]).toBe(String(fewest.team_id));
    }, 60_000);

    test('Situational: its columns, and a defense column sorts lowest first', async () => {
        const html = await render('situational', 'red_zone_success_def');
        for (const h of ['Early Down EPA/Play', 'Opp 3rd Down SR<', 'Red Zone SR<', 'Opp 3rd Down Distance']) expect(html).toContain(h);
        expect(html).toContain('data-flag="nfl-situational"');
        expect(html).toMatch(/\d\.\d%</);
        expect(html).not.toContain('Adj EPA/Play accounts for');
        expect(html).not.toContain('>N/A<');
        const ids = order(html);
        expect(ids.length).toBe(32);
        const rank1 = situational.find((r: any) => r.red_zone_success_def_rank === 1);
        expect(ids[0]).toBe(String(rank1.team_id));
        // the producer's rank 1 is the stingiest red-zone defense, so the board's first row is the lowest value
        const lowest = situational.reduce((a: any, b: any) => (b.red_zone_success_def < a.red_zone_success_def ? b : a));
        expect(rank1.team_id).toBe(lowest.team_id);
    }, 60_000);
});
