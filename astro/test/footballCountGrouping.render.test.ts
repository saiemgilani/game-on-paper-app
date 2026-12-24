/**
 * 'football-count-grouping' (ACC-2026-0382): with the flag on, the football stat surfaces print whole counts grouped by
 * thousands ("4,193"); rates, percentages and decimals read as before. With it off, a surface is byte-for-byte today's,
 * which the byte-identity captures (test/__consistency_byte_identity__, __class_filter_byte_identity__,
 * __nfl_player_boards_byte_identity__) hold for the boards; the off cases below pin the same for the team table.
 */
import { renderLocals } from './helpers/renderLocals';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { groupCount } from '../src/utils/misc';
import { formatPlayerMetric } from '../src/utils/players';
import { formatPlayerAxis } from '../src/utils/chartBuilder';
import { formatNgs } from '../src/utils/ngs';
import { readFileSync } from 'node:fs';
import { loadJson } from './helpers/tables';

const nfl = loadJson('nfl-summaries-2025.json');

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => nfl.team_summaries,
    retrievePlayerSummaries: async () => nfl.passing,
}));

// public since 2026-12-22 (owner), so `off` is an override and `on` is what every viewer gets
const ON = { 'football-count-grouping': true };
const on = (league: NonNullable<App.Locals['league']>) => renderLocals({ league, flagOverrides: ON });
const off = (league: NonNullable<App.Locals['league']>) => renderLocals({ league, flagOverrides: { 'football-count-grouping': false } });

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

describe('groupCount', () => {
    test('groups a whole count by thousands when on', () => {
        expect(groupCount(4191, true)).toBe('4,191');
        expect(groupCount('4191', true)).toBe('4,191');
        expect(groupCount(-1234, true)).toBe('-1,234');
        expect(groupCount(999, true)).toBe('999');
    });
    test('off, or not a number: the value exactly as it came', () => {
        expect(groupCount(4191, false)).toBe(4191);
        expect(groupCount('4191', false)).toBe('4191');
        for (const v of [null, undefined, '', 'NA']) expect(groupCount(v, true)).toBe(v);
    });
});

describe('formatPlayerMetric and formatPlayerAxis group counts only', () => {
    test('a count column is grouped; a rate, a percentage and a decimal are not', () => {
        expect(formatPlayerMetric('passing', 'sack_adj_yards', 4191, '—', true)).toBe('4,191');
        expect(formatPlayerMetric('passing', 'sack_adj_yards', 4191)).toBe('4191');
        for (const [k, v] of [['EPAplay', 0.2777], ['success', 0.4567], ['TEPA', 1234.567], ['yardsdropback', 7.41]] as const) {
            expect(formatPlayerMetric('passing', k, v, '—', true), k).toBe(formatPlayerMetric('passing', k, v));
        }
        expect(formatPlayerMetric('passing', 'TEPA', 1234.567, '—', true)).toBe('1234.57');
        expect(formatPlayerMetric('passing', 'sack_adj_yards', null, '—', true)).toBe('—');
    });
    test('the player chart builder reads the same way', () => {
        expect(formatPlayerAxis('passing', 'dropbacks', 1301, true)).toBe('1,301');
        expect(formatPlayerAxis('passing', 'dropbacks', 1301)).toBe('1301');
        expect(formatPlayerAxis('passing', 'success', 0.4567, true)).toBe('45.7%');
        expect(formatPlayerAxis('passing', 'EPAplay', 0.2777, true)).toBe(formatPlayerAxis('passing', 'EPAplay', 0.2777));
    });
});

describe('the surfaces', () => {
    test('the player board: counts grouped under the flag, today\'s cells without it', async () => {
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const render = (locals: App.Locals) => container.renderToString(Table, {
            props: { season: 2025, category: 'passing', metric: 'EPAplay' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
            locals,
        });
        const grouped = await render(on('nfl'));
        // D.Maye: 4,193 sack-adjusted yards; his EPA/dropback stays a decimal
        expect(grouped).toContain('colspan="1">4,193</td>');
        expect(grouped).not.toContain('colspan="1">4193</td>');
        expect(grouped).toContain('data-flag="football-count-grouping"');
        const today = await render(off('nfl'));
        expect(today).toContain('colspan="1">4193</td>');
        expect(today).not.toContain('4,193');
        expect(today).not.toContain('football-count-grouping');
    }, 60_000);

    test('the team page passing table: yards grouped under the flag, today\'s cells without it', async () => {
        const { default: Table } = await import('../src/components/team/tables/TeamPassingTable.astro');
        const players = [{ ...nfl.passing[0], passer_player_name: 'D.Maye', comp: 1500, att: 2100, yards: 4191, passing_td: 31, pass_int: 8, sacked: 47 }];
        const render = (locals: App.Locals) => container.renderToString(Table, { props: { players }, locals });
        const grouped = await render(on('nfl'));
        expect(grouped).toContain('>4,191</td>');
        expect(grouped).toContain('>1,500/2,100 (71% Comp)</td>');
        expect(grouped).toContain('data-flag="football-count-grouping"');
        const today = await render(off('nfl'));
        expect(today).toContain('>4191</td>');
        expect(today).toContain('>1500/2100 (71% Comp)</td>');
        expect(today).not.toContain('football-count-grouping');
        // college: `att` leaves the 8 interceptions out, `comppct_n` counts them
        const college = [{ ...players[0], comp: 60, att: 92, comppct_n: 100 }];
        expect(await container.renderToString(Table, { props: { players: college }, locals: off('cfb') })).toContain('>60/100 (60% Comp)</td>');
    }, 60_000);
});

describe('the player page season table', () => {
    // McMillan's CFB receiving seasons (2022-2024): his Career row sums past a thousand yards
    const fx = JSON.parse(readFileSync(new URL('./fixtures/cfb-receiving-2024-nulls.json', import.meta.url)).toString());
    const seasons = fx.player_4685472_seasons.data;
    const yards = seasons.filter((r: any) => r.category === 'receiving').reduce((t: number, r: any) => t + Number(r.yards), 0);
    test('the Career row\'s yards grouped under the flag, today\'s cells without it', async () => {
        expect(yards).toBeGreaterThan(999);
        const { default: Table } = await import('../src/components/player/PlayerSeasonTable.astro');
        const render = (locals: App.Locals) => container.renderToString(Table, { props: { rows: seasons, season: null, espnId: '4685472' }, locals });
        const grouped = await render(on('cfb')), today = await render(off('cfb'));
        expect(grouped).toContain(`>${yards.toLocaleString('en-US')}<`);
        expect(today).toContain(`>${yards}<`);
        expect(today).not.toContain(yards.toLocaleString('en-US'));
        expect(today).not.toContain('football-count-grouping');
    }, 60_000);
});

describe('formatNgs groups its whole-number columns only', () => {
    const yds = { digits: 0 } as any, ryoe = { digits: 0, signed: true } as any, perAtt = { digits: 2, signed: true } as any, pct = { digits: 1, scale: 100 } as any;
    test('on: 1921 -> 1,921, a signed count keeps its sign, rates and percentages unchanged', () => {
        expect(formatNgs(1921, yds, true)).toBe('1,921');
        expect(formatNgs(1234.4, ryoe, true)).toBe('+1,234');
        expect(formatNgs(-1234, ryoe, true)).toBe('-1,234');
        expect(formatNgs(-0.3, ryoe, true)).toBe(formatNgs(-0.3, ryoe));
        expect(formatNgs(0.4567, perAtt, true)).toBe('+0.46');
        expect(formatNgs(0.4567, pct, true)).toBe('45.7');
    });
    test('off: today\'s text', () => {
        expect(formatNgs(1921, yds)).toBe('1921');
        expect(formatNgs(1234.4, ryoe)).toBe('+1234');
    });
    test('groupCount leaves a fractional value as it came', () => {
        expect(groupCount(1234.5, true)).toBe(1234.5);
    });
});

// every surface the flag covers reads it itself (a render test covers the board and the team passing table); this pins the
// rest, so dropping one surface's wiring fails here rather than silently printing ungrouped counts
describe('every covered surface reads the flag', () => {
    const SURFACES = [
        'components/charts/ChartBuilder.svelte', 'components/game/PlayersToWatch.astro', 'components/leaderboards/PlayerLeaderboardTable.astro',
        'components/player/PlayerCompare.astro', 'components/player/PlayerPage.astro', 'components/player/PlayerSeasonTable.astro',
        'components/routes/ChartBuilderRoute.astro', 'components/routes/SeasonTeamRoute.astro', 'components/search/SeasonSearchPage.astro',
        'components/team/TeamSplitsTable.astro', 'components/team/tables/TeamPassingTable.astro', 'components/team/tables/TeamReceivingTable.astro',
        'components/team/tables/TeamRushingTable.astro', 'pages/nfl/year/[year]/ngs/[board].astro',
    ];
    test.each(SURFACES)('%s', (file) => {
        // comments stripped, so a surface that keeps only its explanatory comment fails
        const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
        // the island takes the flag as its `group` prop (ChartBuilderRoute reads it) and hands it to the formatter
        const reads = file.endsWith('.svelte') ? /formatPlayerAxis\([^)]*\bgroup\)/ : /isFeatureEnabled\(\s*'football-count-grouping'/;
        expect(reads.test(src)).toBe(true);
    });
});
