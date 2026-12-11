import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// 'nfl-pregame-projection' (preview) in the NFL Matchup Builder: two team-seasons at a neutral site, the slope set by
// the weaker team-season's valid_games. Every Data API read is mocked.
const rows = vi.hoisted(() => ({ validGames: 17 as number | undefined }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async ({ team_id }: { team_id: string | number }) => [{
        team_id: Number(team_id), pos_team: team_id == 12 ? 'KC' : 'BUF', season: 2025, fbs_class: 'nfl',
        net_adj_epa: team_id == 2 ? 0.15 : 0.05, ...(rows.validGames == null ? {} : { valid_games: rows.validGames }),
    }],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const render = async (flagOverrides: Record<string, boolean> = {}, preview = true) => {
    const { default: MatchupRoute } = await import('../src/components/routes/MatchupRoute.astro');
    return container.renderToString(MatchupRoute, {
        props: { league: 'nfl', awaySeason: '2025', awayTeamId: '12', homeSeason: '2025', homeTeamId: '2' },
        request: new Request('https://gameonpaper.com/nfl/game/matchup'),
        locals: { league: 'nfl', preview, flagOverrides } as any,
    });
};
const ROOT = 'data-flag="nfl-pregame-projection"';

describe('NFL Matchup Builder: nfl-pregame-projection', () => {
    test('flag on: BUF by 2.95 (shown 3.0) at a neutral site: the 9+ games slope 29.541 x 0.10, and Phi(2.954 / 12.7683) = 59.1%', async () => {
        const html = await render();
        expect(html).toContain(ROOT);
        expect(html).toContain('Projected Winner');
        expect(html).toContain('by 3.0 pts (59.1%) at a neutral site');
    }, 60_000);

    test('flag off, or a public viewer: no projection, as before', async () => {
        for (const html of [await render({ 'nfl-pregame-projection': false }), await render({}, false)]) {
            expect(html).not.toContain(ROOT);
            expect(html).not.toContain('Projected Winner');
        }
    }, 120_000);

    test('valid_games missing or under 4: no projection', async () => {
        for (const v of [undefined, 3]) {
            rows.validGames = v;
            try {
                expect(await render()).not.toContain('Projected Winner');
            } finally { rows.validGames = 17; }
        }
    }, 120_000);
});
