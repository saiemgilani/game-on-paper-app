import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, describe, expect, test, vi } from 'vitest';

// 'cfb-projected-schedule' off: the team-season page is byte for byte main's. The mocks carry a final, an unplayed game
// and ratings for both teams, so the panel WOULD draw with the flag on (flip it to 'on' and the snapshots go red).
// The snapshots under __projected_schedule_byte_identity__/ were written by main's code (6d1dd4153), before this change.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const splitReads: unknown[][] = [];
const game = (o: Record<string, unknown>) => ({
    season: 2026, season_type: 'regular', start_time_tbd: false, conference_game: true, venue_id: 1, venue: 'Stadium',
    home_conference: 'SEC', home_division: 'fbs', away_conference: 'SEC', away_division: 'fbs', home_post_win_prob: '', away_post_win_prob: '', ...o,
});
const EVENTS = [
    game({ game_id: 401, week: 1, start_date: '2026-09-05T19:00:00.000Z', completed: true, neutral_site: false, home_id: 61, home_team: 'Georgia', home_points: 35, away_id: 2, away_team: 'Auburn', away_points: 17 }),
    game({ game_id: 402, week: 14, start_date: '2099-12-05T21:00:00.000Z', completed: false, neutral_site: true, home_id: 61, home_team: 'Georgia', home_points: null, away_id: 251, away_team: 'Texas', away_points: null }),
];
// the snapshot cases render EVENTS (as main did); the flag-on case swaps in a schedule with an away game too
let events: unknown[] = EVENTS;
const row = (team_id: number, net: number, rank: number) => ({ pos_team: '', team_id, season: 2026, conference: 'SEC', division: 'fbs', fbs_class: 'fbs', net_adj_epa: net, net_adj_epa_rank: rank });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (req: { team_id?: number }) => {
        if (req.team_id) return [row(61, 0.2, 3)];
        return [row(61, 0.2, 3), row(2, 0.05, 40), row(251, 0.15, 8)];
    },
    retrieveTeamSeasonInformation: async () => ({ team: null, events, record: '1-0', confRecord: '1-0' }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async (...a: unknown[]) => {
        splitReads.push(a);
        return [
            { game_id: 401, team_id: 61, opponent_id: 2, season_type: 2, week: 1, is_home: true, points_for: 35, points_against: 17, plays: 70, epa_per_play: 0.2, success_rate: 0.5 },
            { game_id: 401, team_id: 2, opponent_id: 61, season_type: 2, week: 1, is_home: false, points_for: 17, points_against: 35, plays: 60, epa_per_play: 0, success_rate: 0.4 },
        ];
    },
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async () => [],
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Georgia', name: 'Bulldogs', abbreviation: 'UGA', color: 'ba0c2f', alternateColor: '000000' }),
}));

const ROOT = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

describe('flag off: the team-season page is byte for byte main\'s', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    const cases: [string, string, string, App.Locals][] = [
        // a public viewer: every 'preview' flag off, so no season splits read (the season summaries are rank-neighbors', already public)
        ['cfb-public', '../src/pages/year/[year]/team/[id].astro', 'https://gameonpaper.com/year/2026/team/61', {} as unknown as App.Locals],
        // a preview viewer with only this flag overridden off: every other preview panel on
        ['cfb-preview-flag-off', '../src/pages/year/[year]/team/[id].astro', 'https://gameonpaper.com/year/2026/team/61', { preview: true, flagOverrides: { 'cfb-projected-schedule': false } } as unknown as App.Locals],
        // the NFL twin, flag on: college only, so nothing changes
        ['nfl-preview', '../src/pages/nfl/year/[year]/team/[id].astro', 'https://gameonpaper.com/nfl/year/2026/team/22', { preview: true } as unknown as App.Locals],
    ];
    for (const [name, path, url, locals] of cases) {
        test(name, async () => {
            splitReads.length = 0;
            const { default: Page } = await import(/* @vite-ignore */ path);
            const html = await page.renderToString(Page, { params: { year: '2026', id: url.split('/').at(-1)! }, request: new Request(url), locals });
            if (name === 'cfb-public') {
                expect(splitReads).toEqual([]);
            }
            expect(html).toContain('advanced stats');
            expect(html).not.toContain('id="projected-schedule"');
            await expect(normalize(html)).toMatchFileSnapshot(`./__projected_schedule_byte_identity__/${name}.html`);
        });
    }
    // and on: the panel draws from the same mocks, finals first, rows linking to the game pages
    test('cfb-preview-flag-on', async () => {
        splitReads.length = 0;
        // a whole schedule has a home and an away game (half of one is a failed read: no panel)
        events = [{ ...EVENTS[0], home_id: 2, home_team: 'Auburn', home_points: 17, away_id: 61, away_team: 'Georgia', away_points: 35 }, EVENTS[1]];
        const { default: Page } = await import('../src/pages/year/[year]/team/[id].astro');
        const html = await page.renderToString(Page, { params: { year: '2026', id: '61' }, request: new Request('https://gameonpaper.com/year/2026/team/61'), locals: { preview: true } as unknown as App.Locals });
        expect(splitReads).toHaveLength(1);
        const panel = html.slice(html.indexOf('id="projected-schedule"'));
        expect(panel.indexOf('href="/game/401"')).toBeGreaterThan(-1);
        expect(panel.indexOf('href="/game/402"')).toBeGreaterThan(panel.indexOf('href="/game/401"'));
        // neutral site: 40.3653 x (0.20 - 0.15) = 2.0 points, Phi(2.0 / 17.15) = 0.55 (the mock team's location renders lower-case, as on main)
        expect(panel).toContain('georgia is 1-0 with 1 game to play. Expected wins in them: 0.55, the sum of the win probabilities, for a projected 1.5 wins.');
        // Texas's rating and rank; no projected score, since the splits have no Texas row
        expect(panel).toMatch(/\+0\.15 <span[^>]*>#8<\/span>/);
        expect(panel).toMatch(/>\+2\.0<\/td><td[^>]*>55%<\/td><td[^>]*>—<\/td>/);
        events = EVENTS;
    });
});
