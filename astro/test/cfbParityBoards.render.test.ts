import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { SDV_TEAM_METRIC_CATEGORIES, teamBoardColumns } from '../src/utils/constants';
import { rankCfbFourthDowns } from '../src/resources/sdv';
import { flaggedTeamCategories } from '../src/routes/leaderboards';
import { isPlusGatedPage, plusGatedPageNames, teamBoardLive } from '../src/utils/plus';

// Parity Q4 (owner 2026-12-10): the college Situational (Plus) and Fourth Downs boards, rendered from real 2025 rows.
// test/fixtures/cfb-situational-2025.json is cfb.team_summaries' situational columns (and the FBS keys: team_id,
// conference, division, fbs_class) for the 136 FBS teams; cfb-fourth-downs-tendencies-2025.json is cfb.team_tendencies'
// fourth-down columns for all 236 teams. Both captured from the Data API 2026-12-10.
const situational = JSON.parse(readFileSync(new URL('./fixtures/cfb-situational-2025.json', import.meta.url)).toString()).data;
const tendencies = JSON.parse(readFileSync(new URL('./fixtures/cfb-fourth-downs-tendencies-2025.json', import.meta.url)).toString()).data;

const board = vi.hoisted(() => ({ down: false }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => {
    const m = await orig<typeof import('../src/resources/sdv')>();
    return {
        ...m,
        retrieveTeamSummaries: async ({ category, league }: { category?: string; league?: string }) => {
            if (league === 'cfb' && category === 'situational') return situational;
            throw new Error(`unexpected team_summaries read ${league} ${category}`);
        },
        // the real join and ranking over the captured rows: the FBS membership is the team_summaries rows
        retrieveCfbFourthDowns: async () => (board.down ? [] : m.rankCfbFourthDowns(situational, tendencies)),
        retrievePercentiles: async () => [],
        sdvIngestStamp: async () => undefined,
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const FLAGS_ON = { 'cfb-situational': true, 'cfb-fourth-downs': true };

async function render(category: string, metric?: string, flags: Record<string, boolean> = FLAGS_ON) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category, metric: metric ?? modifyMetricForCategory(category, 'net_adj_epa', 'cfb') },
        request: new Request(`https://gameonpaper.com/year/2025/teams/${category}`),
        locals: { league: 'cfb', flagOverrides: flags } as any,
    });
}

/** The team ids in board order (each row links /year/2025/team/<id>), first occurrence only. */
const order = (html: string) => [...new Set([...html.matchAll(/href="\/year\/2025\/team\/(\d+)"/g)].map((m) => m[1]))];
const min = (rows: any[], k: string) => rows.reduce((a, b) => (b[k] < a[k] ? b : a));
const max = (rows: any[], k: string) => rows.reduce((a, b) => (b[k] > a[k] ? b : a));

describe("'cfb-situational': the college Situational board", () => {
    test('its columns, college copy, all 136 FBS teams, a defense column lowest first', async () => {
        const html = await render('situational', 'red_zone_success_def');
        for (const h of ['Early Down EPA/Play', 'Opp 3rd Down SR<', 'Red Zone SR<', 'Opp 3rd Down Distance']) expect(html).toContain(h);
        expect(html).toContain('data-flag="cfb-situational"');
        expect(html).not.toContain('data-flag="nfl-situational"');
        expect(html.split('<div data-flag="cfb-situational">')[1]).toContain('/year/2025/team/');
        expect(html).toContain('Data shown is from FBS vs FBS games only.');
        expect(html).toMatch(/\d\.\d%</);
        expect(html).not.toContain('>N/A<');
        const ids = order(html);
        expect(ids.length).toBe(136);
        // the producer's rank 1 is the stingiest red-zone defense, and the board leads with it
        const rank1 = situational.find((r: any) => r.red_zone_success_def_rank === 1);
        expect(rank1.team_id).toBe(min(situational, 'red_zone_success_def').team_id);
        expect(ids[0]).toBe(String(rank1.team_id));
        // offense: the shortest third downs lead; the default sort (early-down EPA) leads with the best offense
        expect(order(await render('situational', 'third_down_distance_off'))[0]).toBe(String(min(situational, 'third_down_distance_off').team_id));
        expect(order(await render('situational'))[0]).toBe(String(max(situational, 'early_down_EPA_off').team_id));
    }, 60_000);

    test('a Plus board: gated with the flag on, and off it is neither offered nor live', () => {
        const on = { preview: true, flagOverrides: { 'gop-plus': true, 'cfb-situational': true } };
        expect(isPlusGatedPage('/year/2025/teams/situational', on)).toBe(true);
        expect(plusGatedPageNames((f) => f === 'gop-plus' || f === 'cfb-situational').join(' ')).toMatch(/Situational/);
        const off = { preview: true, flagOverrides: { 'gop-plus': true, 'cfb-situational': false } };
        expect(isPlusGatedPage('/year/2025/teams/situational', off)).toBe(false);
        expect(teamBoardLive('situational', 2025, () => false)).toBe(false);
        expect(flaggedTeamCategories('cfb', { flagOverrides: { 'cfb-situational': false } } as any)).not.toContain('situational');
        expect(flaggedTeamCategories('cfb', { flagOverrides: { 'cfb-situational': true } } as any)).toContain('situational');
    });
});

describe("'cfb-fourth-downs': the college Fourth Downs board", () => {
    test('its own columns, no NFL-only column, every FBS team, most decisions first', async () => {
        const html = await render('fourth-downs');
        for (const h of ['>Decisions<', '>Go Rate<', 'Model Go Rate', 'Went When Told Go', 'Model Agreement', 'Conversion Rate', 'WP Left/Decision', 'Total WP Left']) expect(html).toContain(h);
        for (const h of ['Avg Boost', 'Go Rate Over Expected', 'Went When Told To']) expect(html).not.toContain(h);
        expect(html).toContain('data-flag="cfb-fourth-downs"');
        // the flag root wraps the table too
        expect(html.split('<div data-flag="cfb-fourth-downs">')[1]).toContain('/year/2025/team/');
        expect(html).not.toContain('could not be loaded');
        expect(html).toContain('every game counted, FCS opponents and the postseason included');
        expect(html).not.toContain('FBS vs FBS games only');
        expect(html).toMatch(/\d\.\d%</);
        // a NaN in a cell's text (CI checks out under a path with 'NaN' in it, so script URLs carry the word)
        expect(html).not.toMatch(/>[^<>]*NaN[^<>]*</);
        const ids = order(html);
        expect(ids.length).toBe(136);
        // the 100 FCS rows of team_tendencies are not on the board
        const fbs = new Set(situational.map((r: any) => String(r.team_id)));
        expect(ids.every((id) => fbs.has(id))).toBe(true);
        const fbsTendencies = tendencies.filter((t: any) => fbs.has(String(t.pos_team_id)));
        expect(ids[0]).toBe(String(max(fbsTendencies, 'fourth_decisions').pos_team_id));
        // win probability left: the least left on the field leads
        const leastLeft = min(fbsTendencies, 'fourth_wp_left_per_decision');
        expect(fbsTendencies.filter((t: any) => t.fourth_wp_left_per_decision === leastLeft.fourth_wp_left_per_decision)).toHaveLength(1);
        const wpHtml = await render('fourth-downs', 'fourth_wp_left_per_decision');
        expect(order(wpHtml)[0]).toBe(String(leastLeft.pos_team_id));
        // and its app-side rank is 1, shown in the rank column
        expect(wpHtml.split(`/year/2025/team/${leastLeft.pos_team_id}"`)[0].split('<tr').pop()).toMatch(/>1</);
    }, 60_000);

    test('a failed read says so', async () => {
        board.down = true;
        try {
            expect(await render('fourth-downs')).toContain('The fourth-down board could not be loaded.');
        } finally { board.down = false; }
    }, 60_000);

    test('off: not a college category; the NFL board keeps its columns and default sort', () => {
        expect(flaggedTeamCategories('cfb', { flagOverrides: { 'cfb-fourth-downs': false } } as any)).not.toContain('fourth-downs');
        expect(teamBoardColumns('fourth-downs', 'nfl')).toBe(SDV_TEAM_METRIC_CATEGORIES['fourth-downs']);
        expect(teamBoardColumns('fourth-downs')).toBe(SDV_TEAM_METRIC_CATEGORIES['fourth-downs']);
        expect(modifyMetricForCategory('fourth-downs', 'net_adj_epa')).toBe('fourth_decisions_off');
        expect(modifyMetricForCategory('fourth-downs', 'net_adj_epa', 'cfb')).toBe('fourth_decisions');
        expect(teamBoardColumns('situational', 'cfb')).toBe(SDV_TEAM_METRIC_CATEGORIES.situational);
    });
});

describe('rankCfbFourthDowns', () => {
    const teams = [1, 2, 3, 4].map((id) => ({ team_id: id, pos_team: `T${id}`, conference: 'X' }));
    const row = (id: number, o: Record<string, number | null>) => ({ pos_team_id: id, fourth_decisions: 10, fourth_model_go: 4, go_rate: 0.3,
        go_rate_when_model_says_go: 0.5, fourth_agreement_rate: 0.7, fourth_conversion_rate: 0.5, fourth_wp_left_per_decision: 1, fourth_wp_left: 10, ...o });

    test('FBS teams only, ties take their average rank, WP left ranks lowest first, model go rate is the counts', () => {
        const out = rankCfbFourthDowns(teams, [
            row(1, { go_rate: 0.5, fourth_wp_left: 5 }),
            row(2, { go_rate: 0.3, fourth_wp_left: 20 }),
            row(3, { go_rate: 0.3, fourth_wp_left: 30, fourth_model_go: 2 }),
            row(4, { go_rate: null, go_rate_when_model_says_go: null }),
            row(99, { go_rate: 0.9 }),  // an FCS team: no team_summaries row
        ]) as any[];
        expect(out.map((r) => r.team_id)).toEqual([1, 2, 3, 4]);
        expect(out.map((r) => r.pos_team_id)).toEqual([1, 2, 3, 4]);
        expect(out.map((r) => r.go_rate_rank)).toEqual([1, 2.5, 2.5, undefined]);
        expect(out.map((r) => r.fourth_wp_left_rank)).toEqual([1, 3, 4, 2]);
        expect(out[2].fourth_model_go_rate).toBe(0.2);
        expect(out[0].fourth_model_go_rate_rank).toBe(2);  // three teams tie at 0.4: 1 + (3 - 1) / 2
        expect(out[3].go_rate_when_model_says_go).toBeNull();
        expect(out[0].conference).toBe('X');
    });

    test('a team with no decisions has no model go rate', () => {
        const [r] = rankCfbFourthDowns([teams[0]], [row(1, { fourth_decisions: 0, fourth_model_go: 0 })]) as any[];
        expect(r.fourth_model_go_rate).toBeNull();
        expect(r.fourth_model_go_rate_rank).toBeUndefined();
    });
});
