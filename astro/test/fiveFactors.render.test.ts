import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { formatRank, generateColorRampValue, roundNumber } from '../src/utils/misc';
import { FIVE_FACTORS } from '../src/utils/fiveFactors';

// The season team page's Five Factors panel, rendered from the Data API's real
// 2025 team_summaries rows (fixtures/team-summaries-{cfb,nfl}-2025.json). The
// expected cell text is rebuilt here from the raw fixture value, so a formatter
// that drifts from "roundNumber, % for the rates, Own/Opp for a yardline, signed
// margins" goes red.
const fixture = (league: string) =>
    JSON.parse(readFileSync(new URL(`./fixtures/team-summaries-${league}-2025.json`, import.meta.url)).toString()).data;
const rows: Record<string, any[]> = { cfb: fixture('cfb'), nfl: fixture('nfl') };

// `override`, when set, is the whole row list the API returns (`[]` = no row for the team)
const feed: { override: any[] | null; pool: any[]; calls: any[] } = { override: null, pool: [], calls: [] }; // pool: the every-team read

// No live Data API (test/helpers/networkGuard.ts): the reads left unmocked, the /v1/meta
// ingest stamp among them, get an empty answer and stay on their unversioned keys.
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string, league = 'cfb') =>
        ({ id: String(id), location: league === 'nfl' ? 'Kansas City' : 'Alabama', color: '000000', alternateColor: 'ffffff' }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [], record: '0-0' }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamSummaries: async (req: any) => {
        feed.calls.push(req);
        if (req.team_id === undefined && feed.pool.length) return feed.pool;
        return feed.override ?? rows[req.league].filter((r) => r.team_id === req.team_id);
    },
    // the season team page's other panels: no rows, so they stay out of the way (a failed read's answers)
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamAdjustmentLedger: async () => [], // cfb-schedule-effect: no ledger rows
    retrieveTeamAdjustedBreakdowns: async () => [], // cfb-adjusted-breakdowns: no breakdowns row
    retrieveTeamSpecialTeamsPhase: async () => [], // cfb-special-teams-phase: no special-teams row
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }), // team-pass-direction: no pass attempts
    retrieveTeamTendencies: async () => [],
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => {
    feed.override = null;
    feed.pool = [];
    feed.calls = [];
});

// `plus`: whether 'gop-plus' is on. Off by default, so `preview` alone shows the whole table; with it on (and the
// league's Turnover Luck board live) the Expected and Luck rows move to that Plus board.
async function render(league: 'cfb' | 'nfl', id: string, preview: boolean, flags: Record<string, boolean> = { 'gop-plus': false }) {
    const { default: Page } = await import(
        league === 'nfl' ? '../src/pages/nfl/year/[year]/team/[id].astro' : '../src/pages/year/[year]/team/[id].astro');
    return container.renderToString(Page, {
        params: { year: '2025', id },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/2025/team/${id}`),
        // the pages never read cfContext; the cast keeps astro check quiet about it
        locals: (preview ? { preview: true, flagOverrides: flags } : {}) as App.Locals,
    });
}

const panelOf = (html: string) => html.split('id="five-factors-panel"')[1]?.split('</table>')[0];
/** Each body `<td>`: its attributes, its class, its inner HTML and its text, tags stripped
 *  (a `>` inside a quoted attribute, as in the `(EPA > 0)` hover, is not the tag's end). */
const tds = (panel: string) => [...panel.split('<tbody')[1].matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)]
    .map((m) => ({ attrs: m[1], cls: m[1].match(/class="([^"]*)"/)?.[1] ?? '', html: m[2], text: m[2].replace(/<(?:[^>"']|"[^"]*"|'[^']*')*>/g, '').replace(/\s+/g, ' ').trim() }));
/** A tag's attributes and its text, a `>` inside a quoted attribute included. */
const tag = (html: string, name: string) => html.match(new RegExp(`<${name}((?:[^>"']|"[^"]*"|'[^']*')*)>([^<]*)</${name}>`));

/** The Own/Opp rule TeamMetricsTable prints drive start with, spelled out here rather than imported. */
const yardline = (val: number) => `${val >= 50 ? 'Own' : 'Opp'} ${roundNumber(val >= 50 ? 100 - val : val, 2, 0)}`;

// row label -> [columns, is a rate, decimals, is a yardline], in table order
const EXPECTED: [string, string[], boolean, number, boolean?][] = [
    ['Efficiency', ['success_off', 'success_def', 'success_margin'], true, 1],
    ['Explosiveness', ['explosive_off', 'explosive_def', 'explosive_margin'], true, 1],
    ['Field Position', ['drive_start_ep_off', 'drive_start_ep_def', 'drive_start_ep_margin'], false, 2],
    // off/def print as a yardline; the margin is a signed yards delta to one decimal
    ['Start (yds)', ['start_position_off', 'start_position_def', 'start_position_margin'], false, 1, true],
    ['Finishing Drives', ['pts_per_opp_off', 'pts_per_opp_def', 'pts_per_opp_margin'], false, 2],
    ['Turnovers', ['turnovers_off', 'turnovers_def', 'turnover_margin'], false, 2],
    ['Expected', ['expected_turnovers_off', 'expected_turnovers_def', 'expected_turnover_margin'], false, 2],
    ['Luck (pts)', ['turnover_luck_off', 'turnover_luck_def', 'turnover_luck'], false, 2],
    ['Havoc %', ['havoc_off', 'havoc_def', 'havoc_margin'], true, 1],
    ['Havoc EPA / Game', ['havoc_EPAgame_off', 'havoc_EPAgame_def', 'havoc_EPAgame_margin'], false, 2],
];
/** Where a row's cells start in `tds()`: five cells a row (label, metric, off/def/margin). */
const at = (label: string) => 5 * EXPECTED.findIndex(([l]) => l === label);

describe.each([
    ['cfb', '333', 134, 'Data shown is from FBS vs FBS games only.'],
    ['nfl', '12', 32, 'Data shown is from regular season games only.'],
] as const)('%s season team page, flag on', (league, id, teamCount, subtitle) => {
    test('30 value cells: the fixture value, its #rank, shaded by rank', async () => {
        const html = await render(league, id, true);
        const panel = panelOf(html);
        expect(panel, 'panel').toBeTruthy();
        expect(panel).toContain('Five Factors');
        expect(panel).toContain(subtitle);
        // the credit line Akshay asked for, with the explainer link
        expect(panel).toContain("Bill Connelly</a>'s");
        expect(panel).toContain('sbnation.com/college-football/2017/10/13/16457830');
        const row = rows[league].find((r) => r.team_id === Number(id));
        const cells = tds(panel);
        expect(cells.length).toBe(EXPECTED.length * 5);
        EXPECTED.forEach(([label, cols, rate, fixed, yards], i) => {
            // the metric column names what the three cells measure; hidden below md
            expect(cells[i * 5 + 1].text).toBe(FIVE_FACTORS[i].metric);
            expect(cells[i * 5 + 1].cls).toContain('d-none d-md-table-cell');
            // so the label carries the definition as a hover only below md, where that
            // column is hidden; from md up it is plain text, with no second title
            const cell = cells[i * 5];
            expect(cell.attrs, label).not.toContain('title=');
            expect(cell.html.match(/title=/g), label).toHaveLength(1);
            const abbr = tag(cell.html, 'abbr');
            expect(abbr?.[2], label).toBe(label);
            expect(abbr?.[1], label).toContain('class="d-md-none"');
            expect(abbr?.[1], label).toContain(`title="${FIVE_FACTORS[i].hover}"`);
            const plain = tag(cell.html, 'span');
            expect(plain?.[2], label).toBe(label);
            expect(plain?.[1], label).toBe(' class="d-none d-md-inline"');
            cols.forEach((k, j) => {
                const v = rate ? row[k] * 100 : row[k];
                const sign = j === 2 && v >= 0 ? '+' : '';
                const shown = yards && j < 2 ? yardline(v) : `${sign}${roundNumber(v, 2, fixed)}${rate ? '%' : ''}`;
                const want = `${shown} #${formatRank(row[`${k}_rank`])}`;
                const cell = cells[i * 5 + 2 + j];
                expect(cell.text, k).toBe(want);
                expect(cell.cls, k).toContain('numeral');
                const ramp = generateColorRampValue(row[`${k}_rank`], teamCount, true);
                if (ramp) expect(cell.cls, k).toContain(ramp);
                else expect(cell.cls, k).not.toContain('hulk-');
            });
        });
    }, 60_000);

    test('the request adds the five-factor columns to the default select', async () => {
        await render(league, id, true);
        const { teamSummaryColumns } = await import('../src/resources/sdv');
        const { fiveFactorColumns } = await import('../src/utils/fiveFactors');
        // `preview: true` turns every preview flag on, so the page also makes the
        // season-wide nearby-ranks read (no team_id); this is about the team's own row
        const own = feed.calls.filter((c) => c.team_id !== undefined);
        expect(own).toHaveLength(1);
        expect(own[0].columns).toEqual([...teamSummaryColumns(league), ...fiveFactorColumns()]);
    }, 60_000);
});

describe.each([['cfb', '333'], ['nfl', '12']] as const)('%s season team page, gop-plus on', (league, id) => {
    const labels = (html: string) => tds(panelOf(html)).filter((_, i) => i % 5 === 0).map((c) => tag(c.html, 'abbr')?.[2]);
    const free = EXPECTED.filter(([l]) => l !== 'Expected' && l !== 'Luck (pts)').map(([l]) => l);

    test('the Expected and Luck rows drop, the Turnovers row stays', async () => {
        const html = await render(league, id, true, { 'gop-plus': true });
        expect(labels(html)).toEqual(free);
        expect(panelOf(html)).not.toContain('turnover_luck');
        const { teamSummaryColumns } = await import('../src/resources/sdv');
        const { fiveFactorColumns } = await import('../src/utils/fiveFactors');
        const own = feed.calls.filter((c) => c.team_id !== undefined);
        expect(own[0].columns).toEqual([...teamSummaryColumns(league), ...fiveFactorColumns(true)]);
        for (const c of ['expected_turnovers_off', 'turnover_luck_off', 'turnover_luck']) expect(own[0].columns).not.toContain(c);
    }, 60_000);

    test("with the league's board flag off there is no board to sell, so the rows stay", async () => {
        const html = await render(league, id, true, { 'gop-plus': true, [`${league}-turnover-luck`]: false });
        expect(labels(html)).toEqual(EXPECTED.map(([l]) => l));
        // and the rows' columns are requested: the mock returns the whole fixture row, so the labels alone would pass without them
        const { fiveFactorColumns } = await import('../src/utils/fiveFactors');
        const own = feed.calls.filter((c) => c.team_id !== undefined);
        expect(own[0].columns).toEqual(expect.arrayContaining(fiveFactorColumns()));
        for (const c of ['expected_turnovers_off', 'turnover_luck_off', 'turnover_luck']) expect(own[0].columns).toContain(c);
    }, 60_000);
});

describe('cfb season team page, Five Factors edge cases', () => {
    test('a tied rank prints the site\'s T- form where the every-team read proves it, and never the floor of an x.5 alone', async () => {
        // Auburn's turnovers_off_rank is 13.5 in the fixture: averaged ties
        const giveaways = async () => tds(panelOf(await render('cfb', '2', true)))[at('Turnovers') + 2].text;
        expect(await giveaways()).toBe('0.82 #13');
        // the column around it: twelve better (only their ranks matter), then the pair at 13-14
        const auburn = rows.cfb.find((t) => String(t.team_id) === '2')!;
        feed.pool = [...Array.from({ length: 12 }, (_, i) => ({ season: auburn.season, team_id: -i - 1, turnovers_off_rank: i + 1 })), auburn, { ...auburn, team_id: -13 }];
        expect(await giveaways()).toBe('0.82 #T-13');
    }, 60_000);

    test('a good rank is green and a poor one purple', async () => {
        // literals from Alabama's real row, not re-derived with the ramp call the
        // component makes: turnovers_off_rank 12, start_position_off_rank 105
        const cells = tds(panelOf(await render('cfb', '333', true)));
        expect(cells[at('Turnovers') + 2].text).toBe('0.79 #12');
        expect(cells[at('Turnovers') + 2].cls).toContain('hulk-bg-level-9');
        // 71.9 yards to goal is Alabama's own 28, printed as the box score prints it
        expect(cells[at('Start (yds)') + 2].text).toBe('Own 28 #105');
        expect(cells[at('Start (yds)') + 4].text).toBe('-0.3 #69');
        expect(cells[at('Start (yds)') + 2].cls).toContain('hulk-bg-level-2');
    }, 60_000);

    test('ranks shade against the row\'s own season\'s team count, not a fixed 134', async () => {
        // audit C3: 122nd of 2014's 128 is the bottom bucket; on a 134 scale it read
        // one bucket up. The team card on the same page reads the same count.
        const row = rows.cfb.find((r) => r.team_id === 333);
        feed.override = [{ ...row, team_count: 128, turnovers_off_rank: 122, net_adj_epa_rank: 122 }];
        const html = await render('cfb', '333', true);
        const cell = tds(panelOf(html))[at('Turnovers') + 2];
        expect(cell.text).toContain('#122');
        expect(cell.cls).toContain('hulk-bg-level-0');
        expect(cell.cls).not.toContain('hulk-bg-level-1');
        // the team card's Net Adj EPA/Play cell (TeamCard.astro), the only width-33% one ranked 122
        const card = html.match(/<td style="width: 33%" class="[^"]*">[^<]*<span[^>]*> #122<\/span><\/td>/)?.[0] ?? '';
        expect(card).toContain('hulk-bg-level-0');
    }, 60_000);

    test('no team_summaries row: no panel at all, rather than a table of dashes', async () => {
        feed.override = [];
        const html = await render('cfb', '333', true);
        expect(html).toContain('Alabama'); // the page itself still renders
        expect(html).not.toContain('five-factors-panel');
    }, 60_000);

    test('a null value renders an em dash with no rank and no shading', async () => {
        const row = rows.cfb.find((r) => r.team_id === 333);
        // the rank is left in place: a null value must not be shaded or ranked by it
        feed.override = [{ ...row, pts_per_opp_off: null, turnover_margin: null }];
        const cells = tds(panelOf(await render('cfb', '333', true)));
        for (const cell of [cells[at('Finishing Drives') + 2], cells[at('Turnovers') + 4]]) {
            expect(cell.text).toBe('—');
            expect(cell.cls).not.toContain('hulk-');
        }
    }, 60_000);
});
