import { expect, test } from 'vitest';
import { teamLeadersQuery } from '../src/resources/teamLeaders';
import { isPlusBuilderMetric, isPlusTeamMetric } from '../src/utils/chartBuilder';
import { rendersForPlus, skipsCache } from '../src/utils/cacheKey';
import { FLAGS } from '../src/utils/features';
import { isPlusGatedPage } from '../src/utils/plus';
import {
    parseTeamLeaders, seasonLeaderChart, TEAM_LEADERS_DEFAULT, teamLeaderColumns, teamLeaderMetrics,
} from '../src/utils/teamLeaders';
import { compareLeaderValues } from '../src/utils/sortableLeaders';

const season = { kind: 'season', season: 2025 } as const;
const menu = (advanced: boolean) => teamLeaderMetrics(season, advanced).flatMap(f => f.metrics.map(m => m.key));

test.each(['nfl', 'cfb'] as const)('%s season menu, query, rankings and charts share the preview policy', league => {
    const prefix = league === 'nfl' ? '/nfl' : '';
    const free = menu(false);
    const all = menu(true);
    expect(free).toHaveLength(162);
    expect(all).toHaveLength(187);
    // 27 of the free Team Leaders stats are Plus in the chart builder (ACC-2026-0712)
    expect(free.filter(k => !isPlusBuilderMetric(k, true))).toHaveLength(135);
    const gate = (path: string, params: URLSearchParams) => isPlusGatedPage(prefix + path, { preview: true }, params);
    for (const metric of all) {
        const paid = !free.includes(metric);
        const paidChart = paid || isPlusBuilderMetric(metric, true);
        for (const key of [metric, metric + '_rank']) {
            expect(isPlusTeamMetric(key), key).toBe(paid);
            const url = new URLSearchParams({ season: '2025', sort: key });
            expect(parseTeamLeaders(url, league, true).metric).toBe(metric);
            expect(parseTeamLeaders(url, league, false).metric).toBe(paid ? TEAM_LEADERS_DEFAULT : metric);
            expect(gate('/charts/builder', new URLSearchParams({ x: key })), key).toBe(paidChart);
            expect(gate('/charts/builder', new URLSearchParams({ y: key })), key).toBe(paidChart);
            expect(gate('/leaders/teams', new URLSearchParams({ season: '2025', sort: key })), key).toBe(paid);
        }
        for (const advanced of [false, true]) {
            const primary = paid && !advanced ? TEAM_LEADERS_DEFAULT : metric;
            const params = new URLSearchParams({ season: '2025', sort: metric });
            expect(parseTeamLeaders(params, league, advanced).metric).toBe(primary);
            const display = teamLeaderColumns(metric, advanced);
            expect(display[0]).toBe(primary);
            expect(new Set(display).size).toBe(display.length);
            const chart = new URL(seasonLeaderChart(league, season.season, display)!, 'https://gameonpaper.com');
            expect(chart.pathname).toBe(prefix + '/charts/builder');
            expect(chart.searchParams.get('season')).toBe('2025');
            expect(chart.searchParams.get('x')).toBe(primary);
            expect(display.slice(1)).toContain(chart.searchParams.get('y'));
            // a free stat that is Plus in the builder links to a Plus chart, which the page marks (plusMark)
            expect(gate('/charts/builder', chart.searchParams)).toBe(isPlusBuilderMetric(primary, true));
            const query = teamLeadersQuery(league, metric, season, advanced);
            expect(query.get('order')?.replace(/^-/, '')).toBe(primary);
            const select = query.get('select')!.split(',');
            expect(select).toEqual(expect.arrayContaining(display));
            if (!advanced) expect(select.filter(isPlusTeamMetric)).toEqual([]);
        }
    }
});

test('the two overall Havoc columns are shared only when Team Leaders is enabled', () => {
    for (const side of ['off', 'def']) {
        const raw = 'havoc_' + side;
        const query = new URLSearchParams({ x: raw });
        expect(isPlusGatedPage('/charts/builder', { flagOverrides: { 'team-leaders': false } }, query)).toBe(true);
        expect(isPlusGatedPage('/charts/builder', { preview: true }, query)).toBe(false);
        for (const suffix of ['_pass', '_rush_rank']) expect(isPlusTeamMetric(raw + suffix)).toBe(true);
        const alias = new URLSearchParams({ sort: 'opportunity_rate_' + side + '_rank', season: '2025' });
        expect(parseTeamLeaders(alias, 'cfb', true).metric).toBe('opportunity_rate_' + side + '_rush');
        expect(parseTeamLeaders(alias, 'nfl', false).metric).toBe(TEAM_LEADERS_DEFAULT);
        for (const base of ['opportunity_rate', 'line_yards']) {
            for (const suffix of ['', '_rank', '_rush', '_rush_rank']) expect(isPlusTeamMetric(base + '_' + side + suffix)).toBe(true);
        }
    }
});

test('stuff rate stays free, with blocking metrics added only for subscribers', () => {
    const base = ['play_stuffed_off_rush', 'success_off_rush', 'EPAplay_off_rush', 'explosive_off_rush', 'plays_off_rush'];
    expect(teamLeaderColumns(base[0], false)).toEqual(base);
    expect(teamLeaderColumns(base[0], true)).toEqual([...base, 'line_yards_off_rush', 'opportunity_rate_off_rush']);
    expect(teamLeaderColumns('missing', false)[0]).toBe(TEAM_LEADERS_DEFAULT);
    expect(teamLeaderColumns('EPAplay_margin_pass', false)).toContain('EPAplay_def_pass');
    expect(teamLeaderColumns('EPAdrive_def', false)).toContain('yardsdrive_def');
    for (const side of ['off', 'def']) {
        for (const advanced of [false, true]) {
            expect(teamLeaderColumns('EPAplay_' + side, advanced).slice(0, 4)).toEqual([
                'EPAplay_' + side, 'adj_' + side + '_epa', 'success_' + side, 'havoc_' + side,
            ]);
        }
    }
    expect(teamLeaderColumns('EPAplay_off', true)).toContain('early_down_EPA_off');
    expect(teamLeaderColumns('EPAplay_def', false)).toContain('havoc_def');
});

test('raw numeric order retains stable ties and puts missing or invalid values last either way', () => {
    const rows = [undefined, '', '-1', '10.001', null, '10.000', 'NaN', '10', 'Infinity'];
    const sorted = (asc: boolean) => rows.toSorted((a, b) => compareLeaderValues(a ?? undefined, b ?? undefined, asc));
    expect(sorted(true)).toEqual(['-1', '10.000', '10', '10.001', '', null, 'NaN', 'Infinity', undefined]);
    expect(sorted(false)).toEqual(['10.001', '10.000', '10', '-1', '', null, 'NaN', 'Infinity', undefined]);
});

test('every Team Leaders URL bypasses the shared cache once Plus is on, and none does before', async () => {
    const before = { 'gop-plus': FLAGS['gop-plus'], 'team-leaders': FLAGS['team-leaders'], nfl: FLAGS.nfl };
    try {
        FLAGS['gop-plus'] = FLAGS['team-leaders'] = FLAGS.nfl = 'on';
        for (const prefix of ['', '/nfl']) {
            const url = 'https://gameonpaper.com' + prefix + '/leaders/teams?season=2025';
            const req = new Request(url, { headers: { cookie: 'session=example' } });
            const all = ['', '&sort=line_yards_def_rush', '&sort=havoc_def'];
            FLAGS['gop-plus'] = 'on';
            for (const q of all) expect(skipsCache(new Request(url + q)), q).toBe(true);
            expect(await rendersForPlus(req, async () => false)).toBe(false);
            expect(await rendersForPlus(req, async () => true)).toBe(true);
            FLAGS['gop-plus'] = 'off';
            for (const q of all) expect(skipsCache(new Request(url + q)), q).toBe(false);
        }
    } finally {
        Object.assign(FLAGS, before);
    }
});

test('the default balances both sides and season totals stay beside matching rates and volume', () => {
    for (const advanced of [false, true]) {
        expect(teamLeaderColumns(TEAM_LEADERS_DEFAULT, advanced)).toEqual([
            'net_adj_epa', 'adj_off_epa', 'adj_def_epa', 'EPAplay_off', 'EPAplay_def', 'plays_off', 'plays_def',
        ]);
        for (const unit of ['off', 'def']) {
            const faced = unit === 'off' ? 'def_strength_faced' : 'off_strength_faced';
            expect(teamLeaderColumns('adj_' + unit + '_epa', advanced)).toContain(faced);
            expect(teamLeaderColumns(faced, advanced)).toContain('adj_' + unit + '_epa');
            for (const split of ['', '_rush', '_pass']) {
                const suffix = '_' + unit + split;
                for (const [total, rate] of [['TEPA', 'EPAgame'], ['yards', 'yardsgame']]) {
                    expect(teamLeaderColumns(total + suffix, advanced)).toEqual(expect.arrayContaining([rate + suffix, 'plays' + suffix]));
                }
            }
        }
    }
});
