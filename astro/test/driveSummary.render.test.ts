import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';
import { driveSummaryRows, driveSummaryTables } from '../src/utils/driveSummary';
import { parseSpan } from '../src/utils/span';

// G2, 'game-drive-summary': Team Stats' Drive Summary from the /process payload's driveSummary / driveSummarySpans, on
// real offline payloads (fixtures/README.md): CMU (2117) at OKST (197) 2016 and CLE (5) at JAX (30) 2026. The expected
// numbers were read from the same files in Python, apart from this code (2026-12-12).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;
// the page renders the payload as the route reads it (retrieveProcessedGame), served from the fixture
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const m = String(url).match(/\/(cfb|nfl)\/(\d+)\/process/);
        if (!m) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(JSON.stringify(loadGzJson(FIXTURES[m[1] as keyof typeof FIXTURES])), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));
const game = (league: keyof typeof FIXTURES) => structuredClone(loadGzJson(FIXTURES[league]));
const ids = (g: any) => [g.teamInfo.away.id, g.teamInfo.home.id];
const row = (rows: { label: string, values: string[] }[], label: string, nth = 0) => rows.filter((r) => r.label === label)[nth]?.values;

describe('driveSummaryRows on real payloads (away, home)', () => {
    test('college: the whole game', () => {
        const g = game('cfb');
        const rows = driveSummaryRows(g.driveSummary, ids(g))!;
        expect(row(rows, 'Drives')).toEqual(['13', '13']);
        // how drives began, from the drive chart: Kickoff, Punt, Interception, Fumble, Downs (a row nobody has is left out)
        const began = rows.slice(rows.findIndex((r) => r.label === 'Took over on') + 1, rows.findIndex((r) => r.label === 'Ended in'));
        expect(began.map((r) => [r.label, ...r.values])).toEqual([['Kickoff', '6', '5'], ['Punt', '5', '6'], ['Interception', '1', '1'], ['Fumble', '0', '1'], ['Downs', '1', '0']]);
        const ended = rows.slice(rows.findIndex((r) => r.label === 'Ended in') + 1, rows.findIndex((r) => r.label === 'Three-and-outs forced'));
        expect(ended.map((r) => [r.label, ...r.values])).toEqual([['Touchdown', '4', '3'], ['Field goal', '1', '2'], ['Punt', '6', '5'],
            ['Interception', '1', '1'], ['Fumble', '1', '0'], ['Downs', '0', '1'], ['End of half', '0', '1']]);
        // each side's drives add up both ways
        for (const i of [0, 1]) {
            expect(began.reduce((a, r) => a + Number(r.values[i]), 0)).toBe(13);
            expect(ended.reduce((a, r) => a + Number(r.values[i]), 0)).toBe(13);
        }
        expect(row(rows, 'Three-and-outs forced')).toEqual(['2', '4']);
        expect(row(rows, 'Points off turnovers')).toEqual(['0', '7']);
        expect([row(rows, 'Rushing'), row(rows, 'Passing'), row(rows, 'Penalty')]).toEqual([['6', '3'], ['12', '14'], ['1', '2']]);
        expect(row(rows, 'Largest lead')).toEqual(['4', '14']);
        expect(row(rows, 'Time in lead')).toEqual(['4:28', '45:21']);
        expect(row(rows, 'Time of possession')).toEqual(['35:12', '25:08']);
        expect([row(rows, 'Drives started in Q1'), row(rows, 'Drives started in Q4')]).toEqual([['9:40', '8:02'], ['6:22', '7:30']]);
    });
    test('NFL: an End of game, and a team that never led', () => {
        const g = game('nfl');
        const rows = driveSummaryRows(g.driveSummary, ids(g))!;
        expect(ids(g).map(String)).toEqual(['5', '30']);
        expect(row(rows, 'Drives')).toEqual(['9', '9']);
        expect(row(rows, 'End of game')).toEqual(['0', '1']);
        expect(row(rows, 'Points off turnovers')).toEqual(['0', '14']);
        expect(row(rows, 'Time in lead')).toEqual(['0:00', '53:11']);
    });
    test('every span the payload has, and a window\'s own possession quarters', () => {
        const g = game('cfb');
        const tables = driveSummaryTables(g, ids(g));
        expect(Object.keys(tables)).toEqual(['all', 'q1', 'q2', 'q3', 'q4', 'h1', 'h2']);
        // the select picks advBoxScoreSpans keys (parseSpan): every one the select offers has a table under the same key
        const offered = Object.keys(g.advBoxScoreSpans).map(parseSpan).filter((x) => !!x).map((x) => x!.key);
        expect(offered.length).toBeGreaterThan(0);
        // each with real rows: its own drive count, which adds up to the half's
        for (const k of offered) expect(row(tables[k], 'Drives'), k).toEqual(expect.arrayContaining([expect.stringMatching(/^\d+$/)]));
        expect(['q1', 'q2'].map((q) => Number(row(tables[q], 'Drives')[0])).reduce((a, b) => a + b)).toBe(Number(row(tables.h1, 'Drives')[0]));
        expect(row(tables.q2, 'Drives')).toEqual(['2', '3']);
        expect(row(tables.q2, 'Time of possession')).toEqual(['8:26', '4:22']);
        expect(tables.q2.filter((r) => r.label.startsWith('Drives started in')).map((r) => r.label)).toEqual(['Drives started in Q2']);
    });
    test('no summary, or none for these teams: no table, never invented numbers', () => {
        expect(driveSummaryRows(null, [1, 2])).toBeNull();
        expect(driveSummaryRows({ teams: {} }, [1, 2])).toBeNull();
        const g = game('cfb');
        expect(driveSummaryRows(g.driveSummary, [1, 2])).toBeNull();
        delete g.driveSummarySpans;
        expect(Object.keys(driveSummaryTables(g, ids(g)))).toEqual(['all']);
    });
    test('a team the summary leaves out reads as dashes on every row; no chart drops the drive-start rows', () => {
        const g = game('cfb');
        const [away, home] = ids(g).map(String);
        delete g.driveSummary.teams[away];
        const rows = driveSummaryRows(g.driveSummary, ids(g))!;
        expect(row(rows, 'Drives')).toEqual(['—', '13']);
        expect(row(rows, 'Kickoff')).toEqual(['—', '5']);
        expect(row(rows, 'Drives started in Q1')).toEqual(['—', '8:02']);
        const bare = driveSummaryRows({ teams: { [home]: g.driveSummary.teams[home] } }, ids(g))!;
        expect(bare.some((r) => r.label === 'Took over on' || r.label === 'Kickoff')).toBe(false);
        expect(row(bare, 'Drives')).toEqual(['—', '13']);
    });
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
// on undefined: no override, so the flag's own state (a public viewer)
async function render(league: keyof typeof FIXTURES, on?: boolean) {
    const { retrieveProcessedGame } = await import('../src/resources/python');
    const g: any = await retrieveProcessedGame(league === "cfb" ? 400869270 : 401872922, 30, league);
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const id = league === 'cfb' ? '400869270' : '401872922';
    const path = league === 'nfl' ? `/nfl/game/${id}` : `/game/${id}`;
    return container.renderToString(Page, {
        props: { id, game: g, league },
        request: new Request(`https://gameonpaper.com${path}`),
        locals: { league, flagOverrides: on === undefined ? {} : { 'game-drive-summary': on } } as any,
    });
}
const teamStatsIsland = (html: string) => [...html.matchAll(/<astro-island\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes('/SituationalSection.svelte"'))!;

describe('the game page renders it at the bottom of Team Stats, after the select', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] on: the table, the whole game, after the select, in the phone Drives tab`, async () => {
            const html = await render(league, true);
            const at = html.indexOf('data-flag="game-drive-summary"');
            expect(at).toBeGreaterThan(html.indexOf('id="span-stats"'));
            expect(html.slice(at - 200, at)).toContain('data-ptab="drives"');
            expect(html).toContain('<th class="box-heading">Drive Summary</th>');
            expect(html).toContain(league === 'cfb' ? '>45:21</td>' : '>53:11</td>');
            expect(teamStatsIsland(html)).toContain('driveRows');
        });
        test(`[${league}] on, a payload without the summary (an older copy): no table and no note`, async () => {
            const { retrieveProcessedGame } = await import('../src/resources/python');
            const g: any = await retrieveProcessedGame(league === 'cfb' ? 400869270 : 401872922, 30, league);
            delete g.driveSummary; delete g.driveSummarySpans;
            const { default: Page } = await import('../src/components/game/GamePage.astro');
            const html = await container.renderToString(Page, { props: { id: String(g.gameId ?? ''), game: g, league },
                request: new Request('https://gameonpaper.com/'), locals: { league, flagOverrides: { 'game-drive-summary': true } } as any });
            expect(html).not.toContain('game-drive-summary');
            expect(teamStatsIsland(html)).not.toContain('driveRows');
        });
        test(`[${league}] public (the flag is preview again, owner 2026-12-13): an anonymous viewer gets no table`, async () => {
            const html = await render(league);
            expect(html).not.toContain('box-heading">Drive Summary');
            expect(teamStatsIsland(html)).not.toContain('driveRows');
        });
        test(`[${league}] off: no table, and the island's props carry nothing new`, async () => {
            const html = await render(league, false);
            expect(html).not.toContain('game-drive-summary');
            // (the play rows' own "Drive Summary:" line predates this)
            expect(html).not.toContain('box-heading">Drive Summary');
            expect(teamStatsIsland(html)).not.toContain('driveRows');
        });
    }
});
