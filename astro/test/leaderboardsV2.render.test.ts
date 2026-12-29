import { JSDOM } from 'jsdom';
import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn } from './helpers/columnPicker';
import { SDV_TEAM_METRIC_CATEGORIES, SDV_TEAM_METRIC_FORMATTING_VALUES, playerMetricsFor } from '../src/utils/constants';
import { builderUrl, playerBuilderUrl } from '../src/utils/chartBuilder';
import { indexLeagueAverages, leaderboardLevel, leagueAverageFor } from '../src/utils/leagueAverages';
import { cleanField, roundNumber } from '../src/utils/misc';
import { formatPlayerMetric, unqualifiedRows } from '../src/utils/players';

// 'leaderboards-v2' (roadmap S5 + S5.7) rendered from real 2025 Data API rows (fixtures/README.md, leaderboards-v2-2025):
// both leagues' team_summaries efficiency columns with their ranks and `_n`, the NFL's qualified and unqualified
// passers, and sdv-db league_averages for each.
const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2025.json.gz', import.meta.url))).toString());

const teamReads: any[] = [];
// a read that asks for a `<metric>_n` the producer does not publish: the Data API answers 400, which the read returns as []
let sampleMissing = false;
// a failed league_averages read ([] by the resource's contract)
let averagesFail = false;
// a failed qualifier read ([] by the resource's contract)
let qualifiedFail = false;
const playerReads: any[] = [];
const averageReads: any[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => {
    const { conferenceOptions } = await import('../src/utils/conferenceFilter');
    return {
        ...(await orig<typeof import('../src/resources/sdv')>()),
        retrieveTeamSummaries: async (req: any) => { teamReads.push(req); return sampleMissing && req.extraColumns ? [] : fx[req.league ?? 'cfb'].team_summaries; },
        retrieveLeagueAverages: async (season: number, filters: any, league: string) => {
            averageReads.push({ season, ...filters, league });
            if (averagesFail) return [];
            return filters.entity === 'team' ? fx[league].league_averages_team : fx[league][`league_averages_${filters.category}`] ?? [];
        },
        // the Data API's answer to each read: the unranked passers by volume, or every passer by rank (nulls last, so the
        // qualifiers first and the unranked after them, as the board's own read gets them)
        retrievePlayerSummaries: async (_s: number, category: string, _t: unknown, sortBy: string, ascending: boolean, limit: number, _m: number, _l: string, _p: unknown, filters?: Record<string, string>) => {
            playerReads.push({ sortBy, ascending, limit, filters });
            // only the NFL's 2025 passers are captured: another category's board renders empty
            if (category !== 'passing') return [];
            const unranked = filters?.EPAplay_rank__isnull === 'true';
            if (qualifiedFail && !unranked) return [];
            const rows = unranked ? fx.nfl.passing_unqualified : [...fx.nfl.passing_qualified, ...fx.nfl.passing_unqualified];
            const keep = rows.filter((p: any) => Object.entries(filters ?? {}).every(([k, v]) => k.endsWith('__isnull') || String(p[k]) === v));
            const n = (p: any) => (p[sortBy] == null ? Infinity : p[sortBy]);
            return keep.toSorted((a: any, b: any) => (ascending ? n(a) - n(b) : n(b) - n(a))).slice(0, limit);
        },
        retrieveSeasonConferences: async (_s: number, league: string) => {
            const rows = fx[league].team_summaries;
            return league === 'nfl' ? [...conferenceOptions(rows), ...conferenceOptions(rows, 'division')] : conferenceOptions(rows);
        },
        retrievePercentiles: async () => [],
        sdvIngestStamp: async () => undefined,
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { teamReads.length = 0; playerReads.length = 0; averageReads.length = 0; sampleMissing = false; averagesFail = false; qualifiedFail = false; });

const ON = { 'leaderboards-v2': true }, OFF = { 'leaderboards-v2': false };
async function teams(league: 'cfb' | 'nfl', category: string, metric: string, query = '', flags: Record<string, boolean> = ON) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    const prefix = league === 'nfl' ? '/nfl' : '';
    return container.renderToString(Page, {
        props: { season: 2025, category, metric },
        request: new Request(`https://gameonpaper.com${prefix}/year/2025/teams/${category}${query}`),
        locals: renderLocals({ league, flagOverrides: flags }),
    });
}
async function passing(query = '', flags: Record<string, boolean> = ON, category = 'passing') {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        // the route hands the page ?sort= as its metric
        props: { season: 2025, category, metric: new URLSearchParams(query).get('sort') ?? 'EPAplay' },
        request: new Request(`https://gameonpaper.com/nfl/year/2025/players/${category}${query}`),
        locals: renderLocals({ league: 'nfl', flagOverrides: flags }),
    });
}

const teamAvg = (league: 'cfb' | 'nfl') => indexLeagueAverages(fx[league].league_averages_team, leaderboardLevel(league));
// each body row's ramp levels in column order, keyed by its team page link (and its player's name): what a board shades
const shades = (html: string) => Object.fromEntries(html.split('<tbody')[1].split('<tr').filter((r) => r.includes('/year/2025/team/'))
    .map((r) => [`${/\/year\/2025\/team\/\d+/.exec(r)![0]} ${/<strong>([^<]+)<\/strong>/.exec(r)?.[1] ?? ''}`, [...r.matchAll(/hulk-bg-level-(\d+)/g)].map((m) => Number(m[1]))]));
const levels = (html: string) => Object.values(shades(html)).flat();
// the grey table cells, wherever text-muted sits in the class list
const greyCells = (html: string) => html.match(/<td\b[^>]*\bclass="(?:[^"]*\s)?text-muted(?=[\s"])[^>]*>/g) ?? [];
// a team's row, and the phone copy of the sorted column in it (the first cell that carries d-md-none)
// every body row has as many cells as the head; a one-cell row (the divider) spans them all
function expectAligned(html: string) {
    const table = html.slice(html.indexOf('<thead'), html.indexOf('</tbody>'));
    const heads = (table.split('</thead>')[0].match(/<th /g) ?? []).length;
    const rows = table.split('<tbody')[1].split('<tr').slice(1);
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
        const cells = r.match(/<td /g) ?? [];
        if (cells.length === 1) expect(r).toContain(`colspan="${heads}"`);
        else expect(cells.length).toBe(heads);
    }
}
const teamIds = (html: string) => [...html.matchAll(/href="\/nfl\/year\/2025\/team\/(\d+)"/g)].map((m) => Number(m[1]));

describe('the real rows behind v2', () => {
    test('league_averages: the team mean is the plain mean of the 32 NFL and 136 FBS rows; the passing mean of the 34 qualifiers', () => {
        for (const league of ['nfl', 'cfb'] as const) {
            const avg = leagueAverageFor(teamAvg(league), 'team_summaries', 'EPAplay_off')!;
            const vals = fx[league].team_summaries.map((t: any) => t.EPAplay_off);
            expect(avg.n).toBe(vals.length);
            expect(avg.mean).toBeCloseTo(vals.reduce((a: number, b: number) => a + b, 0) / vals.length, 9);
        }
        const pass = leagueAverageFor(indexLeagueAverages(fx.nfl.league_averages_passing, 'nfl'), 'passing', 'EPAplay')!;
        const q = fx.nfl.passing_qualified.map((p: any) => p.EPAplay);
        expect([pass.n, q.length]).toEqual([34, 34]);
        expect(pass.mean).toBeCloseTo(q.reduce((a: number, b: number) => a + b, 0) / q.length, 9);
    });

    // the page asks for `<metric>_n` only where this holds: a column it asked for that did not exist would fail the board
    test('`<metric>_n` is published for every offensive and defensive column but the adjusted ratings, and for no margin', () => {
        for (const league of ['nfl', 'cfb'] as const) {
            const row = fx[league].team_summaries[0];
            for (const c of ['offensive', 'defensive']) {
                for (const m of Object.keys(SDV_TEAM_METRIC_CATEGORIES[c])) expect(`${m}_n` in row, `${league} ${m}_n`).toBe(!m.startsWith('adj_'));
            }
            for (const m of Object.keys(SDV_TEAM_METRIC_CATEGORIES.differential)) expect(`${m}_n` in row).toBe(false);
        }
    });

    test('unqualifiedRows keeps the unranked rows with a value, in the read\'s order (most dropbacks first)', () => {
        const out = unqualifiedRows(fx.nfl.passing_unqualified, 'EPAplay');
        expect(out).toEqual(fx.nfl.passing_unqualified.filter((r: any) => r.EPAplay != null));
        expect(out.map((r: any) => r.dropbacks)).toEqual(out.map((r: any) => r.dropbacks).toSorted((a: number, b: number) => b - a));
        expect(unqualifiedRows(fx.nfl.passing_qualified, 'EPAplay')).toEqual([]);
    });
});

describe('team boards, flag on', () => {
    test('NFL offense by EPA/play: the NFL Avg row, the Plays column', async () => {
        const html = await teams('nfl', 'offensive', 'EPAplay_off');
        const avg = teamAvg('nfl');
        expect(html).toContain('leaderboard-average');
        expect(html).toContain('<abbr title="The mean of the 32 NFL teams">NFL Avg</abbr>');
        const [mult, p10, fixed] = SDV_TEAM_METRIC_FORMATTING_VALUES.offensive.EPAplay_off ?? [1, 2, 2];
        expect(html).toContain(`>${roundNumber(leagueAverageFor(avg, 'team_summaries', 'EPAplay_off')!.mean! * mult, p10, fixed)}</td>`);
        expect(html).toContain('>Plays</abbr>');
        expect(teamReads[0].extraColumns).toEqual(['EPAplay_off_n']);
        expect(averageReads).toEqual([{ season: 2025, entity: 'team', category: 'team_summaries', league: 'nfl' }]);
        // every Plays cell is the row's own sample
        for (const t of fx.nfl.team_summaries) expect(html).toContain(`<td class="text-center" colspan="1">${t.EPAplay_off_n.toLocaleString('en-US')}</td>`);
        expectAligned(html);
    }, 60_000);

    // ACC-2026-0409: below-average cells keep the ramp's purples, as on the public board
    test('every cell is shaded as with the flag off, purple below average included, and none is grey', async () => {
        for (const [league, category, metric] of [['nfl', 'offensive', 'EPAplay_off'], ['nfl', 'defensive', 'EPAplay_def'], ['nfl', 'differential', 'EPAplay_margin'], ['cfb', 'offensive', 'EPAplay_off'], ['cfb', 'defensive', 'EPAplay_def']] as const) {
            const on = await teams(league, category, metric), off = await teams(league, category, metric, '', OFF);
            expect(Object.keys(shades(on)), `${league} ${category}`).toHaveLength(fx[league].team_summaries.length);
            expect(shades(on), `${league} ${category}`).toEqual(shades(off));
            expect(levels(on).filter((l) => l <= 3).length, `${league} ${category} purple`).toBeGreaterThan(50);
            expect(greyCells(on), `${league} ${category}`).toEqual([]);
            expectAligned(on);
        }
    }, 120_000);

    test('a sample the read cannot get: the board reads again without it and shows no Plays column', async () => {
        sampleMissing = true;
        const html = await teams('nfl', 'offensive', 'EPAplay_off');
        expect(teamReads.map((r) => r.extraColumns)).toEqual([['EPAplay_off_n'], undefined]);
        expect(html).not.toContain('>Plays</abbr>');
        expect(teamIds(html)).toHaveLength(32);
        expect(html).toContain('NFL Avg');
    }, 60_000);

    test('the adjusted rating has no published sample: no Plays column and no `_n` asked for', async () => {
        const html = await teams('nfl', 'offensive', 'adj_off_epa');
        expect(html).not.toContain('>Plays</abbr>');
        expect(teamReads[0].extraColumns).toBeUndefined();
        expect(html).toContain('NFL Avg');
    }, 60_000);

    test('college: the FBS Avg row over 136 teams', async () => {
        const html = await teams('cfb', 'offensive', 'EPAplay_off');
        expect(html).toContain('<abbr title="The mean of the 136 FBS teams">FBS Avg</abbr>');
        // the college board keeps its own filter select, never the NFL's
        expect(html).not.toContain('id="lb-nfl-filter"');
    }, 60_000);

    test('Chart This: offense vs defense of the sorted metric, from any of the three boards', async () => {
        const href = (html: string) => /id="lb-chart-this" href="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&');
        expect(href(await teams('nfl', 'offensive', 'EPAplay_off'))).toBe(builderUrl('nfl', { season: 2025, x: 'EPAplay_off', y: 'EPAplay_def' }));
        expect(href(await teams('cfb', 'defensive', 'success_def'))).toBe(builderUrl('cfb', { season: 2025, x: 'success_off', y: 'success_def' }));
        expect(href(await teams('cfb', 'differential', 'net_adj_epa'))).toBe(builderUrl('cfb', { season: 2025, x: 'adj_off_epa', y: 'adj_def_epa' }));
        expect(href(await teams('nfl', 'tendencies', 'pass_rate_off'))).toBeUndefined();
    }, 60_000);

    test('NFL division select: the AFC East keeps its four teams in national order with their NFL ranks', async () => {
        const html = await teams('nfl', 'offensive', 'EPAplay_off', '?conference=afc-east');
        const east = fx.nfl.team_summaries.filter((t: any) => t.division === 'AFC East').toSorted((a: any, b: any) => a.EPAplay_off_rank - b.EPAplay_off_rank);
        expect(east).toHaveLength(4);
        expect(teamIds(html)).toEqual(east.map((t: any) => t.team_id));
        for (const t of east) expect(html).toContain(`<td class="text-right" colspan="1">${t.EPAplay_off_rank}</td>`);
        expect(html).toContain('<abbr title="Rank among all NFL teams, kept when the board is filtered">NFL Rk</abbr>');
        expect(html).toMatch(/<option value="\/nfl\/year\/2025\/teams\/offensive\?sort=EPAplay_off&amp;conference=afc-east" selected[^>]*>AFC East<\/option>/);
        // NFL clearing uses this native select, independent of the island that keeps a division across sorts.
        const doc = new JSDOM(html).window.document;
        const select = [...doc.querySelectorAll('select')].find(el => el.id === 'lb-nfl-filter')!;
        const all = [...select.options].find(option => option.textContent === 'All NFL')!;
        const { pathname, search, href } = new URL('https://gameonpaper.com/preview/nfl/year/2025/teams/offensive?conference=afc-east&admin_view=preview');
        const location = { pathname, search, href };
        new Function('window', select.getAttribute('onchange')!).call({ value: all.value }, { location, URL, URLSearchParams });
        expect(location.href).toBe('/preview/nfl/year/2025/teams/offensive?sort=EPAplay_off&admin_view=preview');
        expect(teamIds(await teams('nfl', 'offensive', 'EPAplay_off', new URL(location.href, 'https://gameonpaper.com').search))).toHaveLength(32);
        // the AFC is its sixteen; an unknown value is the whole league
        expect(teamIds(await teams('nfl', 'offensive', 'EPAplay_off', '?conference=afc'))).toHaveLength(16);
        expect(teamIds(await teams('nfl', 'offensive', 'EPAplay_off', '?conference=sec'))).toHaveLength(32);
    }, 60_000);
});

test('public: both boards carry it with no preview and no override', async () => {
    for (const html of [await teams('cfb', 'offensive', 'EPAplay_off', '', {}), await teams('nfl', 'offensive', 'EPAplay_off', '', {}), await passing('', {})]) {
        expect(html).toContain('leaderboard-average');
        expect(html).toContain('data-flag="leaderboards-v2"');
    }
}, 60_000);

describe('team boards, flag off', () => {
    test('no average row, Plays column, Chart This or NFL select; no `_n` or averages read', async () => {
        for (const league of ['nfl', 'cfb'] as const) {
            const html = await teams(league, 'offensive', 'EPAplay_off', '?conference=afc', OFF);
            expect(html).not.toContain('leaderboards-v2');
            expect(html).not.toContain('>Plays</abbr>');
            expect(greyCells(html)).toEqual([]);
            expect(html).not.toContain('Chart This');
            expect(html).not.toContain('id="lb-nfl-filter"');
            for (const r of teamReads) expect(r.extraColumns).toBeUndefined();
        }
        expect(averageReads).toEqual([]);
    }, 60_000);
});

describe('player boards', () => {
    const avg = indexLeagueAverages(fx.nfl.league_averages_passing, 'nfl');

    test('Qualified (the default): the NFL Avg row, the public board\'s shading, the select, no divider', async () => {
        const html = await passing('?sort=EPAplay');
        expect(html).toContain('<abbr title="The mean of the 34 qualified NFL players">NFL Avg</abbr>');
        // the row's EPA/DB cell is the producer's mean, as the board formats a value
        const avgRow = html.split('leaderboard-average')[1].split('</tr>')[0];
        const mean = leagueAverageFor(avg, 'passing', 'EPAplay')!.mean;
        expect(avgRow).toContain(`colspan="1">${formatPlayerMetric('passing', 'EPAplay', mean, '-')}</td>`);
        expect(formatPlayerMetric('passing', 'EPAplay', mean, '-')).toMatch(/^-?\d+\.\d\d$/);
        expect(html).toContain('id="lb-qualified"');
        expect(html).not.toContain('leaderboard-partial-divider');
        expect(greyCells(html)).toEqual([]);
        expect(playerReads).toHaveLength(1);
        // ACC-2026-0409: purple below average, as with the flag off
        expect(shades(html)).toEqual(shades(await passing('?sort=EPAplay', OFF)));
        expect(levels(html).filter((l) => l <= 3).length).toBeGreaterThan(20);
    }, 60_000);

    test('All Players: the qualifiers, then a divider and the non-qualifiers by EPA/DB, unranked and unshaded', async () => {
        const html = await passing('?sort=EPAplay&qualified=all');
        expect(html).toContain('Not qualified (min. 14 dropbacks per team-game): shown, not ranked, most dropbacks first.</td>');
        expect(html).toMatch(/<option value="\/nfl\/year\/2025\/players\/passing\?sort=EPAplay&amp;qualified=all" selected[^>]*>All Players<\/option>/);
        expect(playerReads).toContainEqual({ sortBy: 'dropbacks', ascending: false, limit: 100, filters: { EPAplay_rank__isnull: 'true' } });
        const expected = unqualifiedRows(fx.nfl.passing_unqualified, 'EPAplay');
        const rows = html.split('leaderboard-partial-divider')[1].split('<tr class="leaderboard-partial"').slice(1);
        expect(rows).toHaveLength(expected.length);
        expect(rows.length).toBeGreaterThan(30);
        // most dropbacks first, each row's own player
        expect(rows.map((r) => /<strong>([^<]+)<\/strong>/.exec(r)?.[1].replaceAll('&#39;', "'"))).toEqual(expected.map((p: any) => String(cleanField(p, 'passer_player_name'))));
        for (const [i, row] of rows.entries()) {
            expect(row).toContain('<td class="text-right text-muted" colspan="1">—</td>');
            expect(row).not.toContain('hulk-bg');
            // every value cell muted: Games, the phone copy and the board's columns
            const cells = row.match(/<td class="text-center[^"]*"[\s\S]*?<\/td>/g) ?? [];
            const keys = Object.keys(playerMetricsFor('passing', false, true));
            expect(cells.length).toBe(2 + keys.length);
            // an empty cell has no text to mute: a passer with no attempts has no Cmp % or Yards/Att, and no one else has a blank
            const plain = cells.flatMap((c, j) => (c.includes('text-muted') ? [] : [j]));
            expect(plain.map((j) => keys[j - 2])).toEqual(Number(expected[i].att) > 0 ? [] : ['comppct', 'yards_per_att']);
            for (const j of plain) expect(cells[j]).toMatch(/^<td [^>]*><\/td>$/);
        }
        expect(expected.some((p: any) => !(Number(p.att) > 0))).toBe(true);
        // the qualifiers above it keep their ranks and shading
        expect(html.split('leaderboard-partial-divider')[0]).toContain('hulk-bg');
        expectAligned(html);
        // the NFL division select keeps All Players
        const filtered = await passing('?sort=EPAplay&qualified=all', { ...ON, 'nfl-leaderboard-division-filter': true });
        expect(filtered).toContain('value="/nfl/year/2025/players/passing?sort=EPAplay&amp;conference=afc-east&amp;qualified=all"');
    }, 60_000);

    test('a national board with more qualifiers than it holds offers no All Players (NFL 2025 receiving: 196 > 150)', async () => {
        const n = leagueAverageFor(indexLeagueAverages(fx.nfl.league_averages_receiving, 'nfl'), 'receiving', 'EPAplay')!.n;
        expect(n).toBeGreaterThan(150);
        const html = await passing('?sort=EPAplay&qualified=all', ON, 'receiving');
        expect(html).toContain('NFL Avg');
        expect(html).not.toContain('id="lb-qualified"');
        expect(playerReads.some((r) => r.filters?.EPAplay_rank__isnull)).toBe(false);
    }, 60_000);

    test('a qualifier read that failed: no non-qualifiers listed alone under the divider', async () => {
        qualifiedFail = true;
        const html = await passing('?sort=EPAplay&qualified=all');
        expect(html).not.toContain('leaderboard-partial-divider');
        expect(html).not.toContain('class="leaderboard-partial"');
    }, 60_000);

    test('averages that did not read: no average row and no All Players (its count is unknown)', async () => {
        averagesFail = true;
        const html = await passing('?sort=EPAplay&qualified=all');
        expect(html).not.toContain('leaderboard-average');
        expect(greyCells(html)).toEqual([]);
        expect(html).not.toContain('id="lb-qualified"');
        expect(playerReads.some((r) => r.filters?.EPAplay_rank__isnull)).toBe(false);
    }, 60_000);

    test('a volume sort has no qualifier split: no select, ?qualified=all ignored', async () => {
        const html = await passing('?sort=dropbacks&qualified=all');
        expect(html).not.toContain('id="lb-qualified"');
        expect(html).not.toContain('leaderboard-partial-divider');
    }, 60_000);

    test('Chart This opens the builder\'s Players mode where that flag is on', async () => {
        const href = (html: string) => /id="lb-chart-this" href="([^"]+)"/.exec(html)?.[1].replaceAll('&amp;', '&');
        expect(href(await passing('?sort=EPAplay'))).toBeUndefined();
        expect(href(await passing('?sort=EPAplay', { ...ON, 'chart-builder-players': true })))
            .toBe(playerBuilderUrl('nfl', { season: 2025, category: 'passing', x: 'EPAplay', y: 'success' }));
    }, 60_000);

    test('flag off: ?qualified=all is ignored, one player read, no averages read', async () => {
        const html = await passing('?sort=EPAplay&qualified=all', OFF);
        expect(html).not.toContain('leaderboards-v2');
        expect(html).not.toContain('leaderboard-partial-divider');
        expect(greyCells(html)).toEqual([]);
        expect(playerReads).toHaveLength(1);
        expect(averageReads).toEqual([]);
    }, 60_000);
});

// phones: each menu had a line of its own, which put the first row near the bottom of the screen
describe('the menus share lines, so the table starts where the public board\'s does', () => {
    const chart = { 'chart-builder-v2': true, 'chart-builder-players': true };
    test('on: short placeholders, and the extra menus and Chart This in one wrapping line', async () => {
        for (const [html, ids] of [
            [await passing('', { ...ON, ...chart }), ['lb-nfl-filter', 'lb-qualified', 'lb-chart-this']],
            [await teams('nfl', 'offensive', 'EPAplay_off', '', { ...ON, ...chart }), ['lb-nfl-filter', 'lb-chart-this']],
        ] as const) {
            const tools = html.slice(html.indexOf('<div class="board-menus'), html.indexOf('<thead'));
            for (const id of ids) expect(tools, id).toContain(`id="${id}"`);
            // the season, category and metric menus are in the same row, first
            expect(tools.indexOf('aria-label="Season"')).toBeLessThan(tools.indexOf(ids[0]));
            expect(html.match(/aria-label="Season"/g)).toHaveLength(1);
            expect(html).not.toContain('Choose Season...');
            expect(html).toMatch(/<div class="col-auto mb-3">\s*<select[^>]*aria-label="Season"/);
        }
    }, 60_000);
    test('off: the public menus as they were, with no wrapper', async () => {
        for (const html of [await passing('', OFF), await teams('nfl', 'offensive', 'EPAplay_off', '', OFF)]) {
            expect(html).toContain('Choose Season...');
            expect(html).toContain('col-lg-auto mb-3');
            expect(html).not.toContain('board-menus');
        }
    }, 60_000);
});

test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
    for (const league of ['nfl', 'cfb'] as const) {
        const html = await teams(league, 'offensive', 'EPAplay_off', '', { ...ON, 'hide-columns': true });
        await checkEveryColumn(html, `https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/2025/teams/offensive`, { locked: ['EPA/Play'], away: true });
    }
}, 60_000);
