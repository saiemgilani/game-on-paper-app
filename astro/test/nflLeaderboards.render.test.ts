import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { checkMoreBoard } from './helpers/columnPicker';
import { expectCompactTeamLogos } from './helpers/teamLogos';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';

// The season surfaces (team + player leaderboards) rendered for the NFL with
// real rows from the nfl-data producer's 2025 build (tests/fixtures/
// nfl-summaries-2025.json: top-4 teams by net adjusted EPA, top-4 qualified
// passers). The SDV client is mocked -- the NFL tables are not on the API yet
// -- so this pins the RENDER contract: league-prefixed links, NFL logo URLs,
// NFL copy, and the rbsdm-style extra category resolving to real columns.
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url)).toString());

// No live Data API (test/helpers/networkGuard.ts): the reads left unmocked, the /v1/meta
// ingest stamp among them, get an empty answer and stay on their unversioned keys.
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => fx.team_summaries,
    retrievePlayerSummaries: async () => fx.passing,
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined, // the board's "Last updated" stamp: unknown, no stamp
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function renderTeams(category: string) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category, metric: modifyMetricForCategory(category, 'net_adj_epa') },
        request: new Request(`https://gameonpaper.com/nfl/year/2025/teams/${category}`),
        locals: renderLocals({ league: 'nfl' }),
    });
}

describe('NFL team leaderboard', () => {
    test('net statistics: NFL copy, prefixed links, NFL logos, real teams', async () => {
        const html = await renderTeams('differential');
        expect(html).toContain('2025 NFL Team Rankings by Net EPA per Play');
        expect(html).toContain('href="/nfl/year/2025/team/14"'); // Rams, rank 1 in the fixture
        expect(html).toContain('teamlogos/nfl/500/lar.png');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html).not.toMatch(/href="\/year\/2025\/team\//);
        expect(html).not.toContain('FBS vs FBS');
        expect(html).toContain('Regular season games only');
    }, 60_000);

    test('the rbsdm "tendencies" category renders its columns for the NFL', async () => {
        const html = await renderTeams('tendencies');
        expect(html).toContain('Pass Rate Over Expected');
        expect(html).toContain('PROE');
        expect(html).toContain('Neutral Pass Rate');
        // rbsdm's Series Conv % (nflfastR series_success) joined the grid with the
        // 2002-2025 rebuild; the defense column ranks lowest-first
        expect(html).toContain('Series Conv %');
        // sorted by a column the category has (pass_oe_off), so every row carries a rank
        expect(html).not.toContain('>N/A<');
        expect(html).not.toContain('title="undefined"');
        expect(html).toContain('Opp Series Conv %');
        // canonical + JSON-LD dataset url carry the league prefix
        expect(html).toContain('gameonpaper.com/nfl/year/2025/teams/tendencies');
    }, 60_000);

    test('pass rates are a style, not a quality: unshaded, while series conversion keeps the ramp', async () => {
        const html = await renderTeams('tendencies');
        const rows = html.split('<tr').filter((r) => r.includes('<td') && r.includes('team-logo'));
        expect(rows.length).toBe(4);
        const shaded = rows.map((r) => [...r.matchAll(/<td class="text-center ?([^"]*)" colspan="1">[^<]*<\/td>/g)].slice(-8).map((m) => m[1].includes('hulk-bg-level')));
        for (const cells of shaded) {
            expect(cells).toHaveLength(8);
            expect(cells.slice(0, 6)).toEqual([false, false, false, false, false, false]);
        }
        expect(shaded.some((cells) => cells[6] || cells[7])).toBe(true);
    }, 60_000);
});

describe('NFL passing leaderboard', () => {
    test('NFL copy, prefixed team links, real passers', async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const html = await container.renderToString(Page, {
            props: { season: 2025, category: 'passing', metric: 'EPAplay' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
            locals: renderLocals({ league: 'nfl' }),
        });
        expect(html).toContain('2025 NFL Passing EPA per Play Leaders');
        expect(html).toContain('D.Maye');
        expect(html).toMatch(/href="\/nfl\/year\/2025\/team\/\d+"/);
        expect(html).not.toMatch(/href="\/year\/2025\/team\//);
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html).not.toContain('FBS');
    }, 60_000);
});

describe('team index + categories per league', () => {
    test('retrieveAllTeams knows 32 NFL teams by ESPN id', async () => {
        const { retrieveAllTeams } = await import('../src/utils/teams');
        const nfl = retrieveAllTeams('nfl');
        expect(nfl).toHaveLength(32);
        expect(nfl.find(t => t.team_id === 7)?.name).toBe('Denver Broncos');
        expect(retrieveAllTeams().length).toBeGreaterThan(100); // cfb unchanged
    });
    test.each(['cfb', 'nfl'] as const)('%s team index keeps every available season and compact logos', async league => {
        const { default: TeamIndexRoute } = await import('../src/components/routes/TeamIndexRoute.astro');
        const { LEAGUES, leaguePath } = await import('../src/utils/league');
        const { retrieveAllTeams } = await import('../src/utils/teams');
        const html = await container.renderToString(TeamIndexRoute, {
            props: { league },
            locals: renderLocals({ league }),
        });
        const table = html.slice(html.indexOf('<table'), html.indexOf('</table>'));
        const teams = retrieveAllTeams(league);
        const links = teams.flatMap(team => LEAGUES[league].seasons
            .filter(year => team.seasons.includes(year))
            .map(year => leaguePath(league, `/year/${year}/team/${team.team_id}`)));
        expect([...table.matchAll(/href="([^"]*\/year\/[^"]*)"/g)].map(m => m[1])).toEqual(links);
        expect(table.match(/<td\b/g)).toHaveLength(teams.length * (1 + LEAGUES[league].seasons.length));
        expectCompactTeamLogos(table, league, teams.length);
        expect(table).toContain('&amp;w=120&amp;h=120');
        expect(table).not.toContain('src="https://a.espncdn.com/i/teamlogos/');
    });
    test("'hide-columns-more' (ACC-2026-0454): the index hides seasons, never the team", async () => {
        const { default: TeamIndexRoute } = await import('../src/components/routes/TeamIndexRoute.astro');
        const { LEAGUES } = await import('../src/utils/league');
        const render = (flagOverrides: Record<string, boolean>) => container.renderToString(TeamIndexRoute, { props: { league: 'nfl' }, locals: renderLocals({ league: 'nfl', preview: true, flagOverrides }) });
        await checkMoreBoard(render, 'https://gameonpaper.com/nfl/teams', { names: LEAGUES.nfl.seasons.map(String) });
    }, 60_000);
    test('the nfl offers the rbsdm categories and the cfb does not', async () => {
        const { teamCategoriesFor } = await import('../src/utils/league');
        expect(teamCategoriesFor('cfb')).toEqual(['differential', 'offensive', 'defensive']);
        expect(teamCategoriesFor('nfl')).toEqual(['differential', 'offensive', 'defensive', 'tendencies', 'fourth-downs', 'luck']);
    });
});
