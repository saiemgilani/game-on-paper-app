import { gunzipSync } from 'node:zlib';
import { allTimeRanks } from '../src/routes/allTime';
import { formatRank, tiedRanks } from '../src/utils/rankDisplay';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { seasonBoardLink } from '../src/utils/seasonBoardLink';
import { selectElement } from '../src/utils/selectElement';
import { leaderRanks, setupLeaderTable, setupLeaderNavigation } from '../src/utils/sortableLeaders';
import { renderLocals } from './helpers/renderLocals';
import { checkEveryColumn, openPicker } from './helpers/columnPicker';
import { metricRail } from '../src/utils/chartBuilder';
import { teamLeadersQuery } from '../src/resources/teamLeaders';
import {
    floorColumn, lowLeads, formatTeamStat, parseTeamLeaders, seasonChartCompanions, teamLeaderColumns, playsColumn, rankPrograms, TEAM_LEADER_METRICS, teamLeadersPath, type TeamLeaderRow,
} from '../src/utils/teamLeaders';

// 'team-leaders' (ACC-2026-0450). Rows are the live Data API's (fixtures/team-leaders.json, 2026-12-22): the top five team-seasons
// by net adjusted EPA in each league, and five schools' whole defensive EPA/play history.
const fx = JSON.parse(readFileSync(new URL('./fixtures/team-leaders.json', import.meta.url)).toString());
const params = (s: string) => new URLSearchParams(s);

test.each(['cfb', 'nfl'] as const)('%s 2025 season ranks match every captured team including ties', league => {
    const file = new URL('./fixtures/team-game-sets-' + league + '-2025.json.gz', import.meta.url);
    const rows: TeamLeaderRow[] = JSON.parse(gunzipSync(readFileSync(file)).toString()).summaries.data;
    expect(rows).toHaveLength(league === 'cfb' ? 136 : 32);
    for (const key of ['net_adj_epa', 'EPAplay_off', 'success_off', 'explosive_off', 'EPAplay_def', 'success_def']) {
        const sorted = rows.toSorted((a, b) => (Number(a[key]) - Number(b[key])) * (lowLeads(key) ? 1 : -1));
        const ranks = sorted.map(row => Number(row[key + '_rank']));
        const ties = tiedRanks(ranks, league);
        expect(allTimeRanks(sorted.map(row => Number(row[key]))), key).toEqual(ranks.map(r => formatRank(r, ties)));
    }
});

describe('controls', () => {
    test('the default is all-time net adjusted EPA, and a URL round-trips', () => {
        expect(parseTeamLeaders(params(''), 'cfb')).toEqual({ metric: 'net_adj_epa', view: { kind: 'all-time' } });
        for (const url of ['/leaders/teams', '/leaders/teams?season=2025&sort=success_off_rush', '/leaders/teams?view=programs&sort=EPAplay_def']) {
            const { metric, view } = parseTeamLeaders(new URL(url, 'https://x.y').searchParams, 'cfb');
            expect(teamLeadersPath('cfb', metric, view)).toBe(url);
        }
    });

    test('a stat or season the board does not list falls back, so no arbitrary column reaches the select', () => {
        for (const bad of ['constructor', 'luck_z', 'net_adj_epa_rank', 'play_stuffed_off_pass', 'EPAplay_off,team_id']) {
            expect(parseTeamLeaders(params(`sort=${encodeURIComponent(bad)}`), 'cfb').metric).toBe('net_adj_epa');
        }
        for (const bad of ['1998', '2025junk', '9999']) expect(parseTeamLeaders(params(`season=${bad}`), 'cfb').view.kind).toBe('all-time');
        expect(parseTeamLeaders(params('season=2003'), 'cfb').view.kind).toBe('all-time');
        expect(parseTeamLeaders(params('season=2003'), 'nfl').view).toEqual({ kind: 'season', season: 2003 });
    });

    test('the menu leaves out the rates that are 100% for everyone and the doubled opportunity rate, and nothing else the builder plots', () => {
        const menu = TEAM_LEADER_METRICS.flatMap((f) => f.metrics.map((m) => m.key));
        const builder = metricRail(undefined, true).flatMap((f) => f.metrics.map((m) => m.key));
        expect(builder.filter((k) => !menu.includes(k)).sort()).toEqual([
            'opportunity_rate_def', 'opportunity_rate_off', 'passrate_def_pass', 'passrate_off_pass', 'rushrate_def_rush', 'rushrate_off_rush']);
        for (const k of ['line_yards_off_pass', 'play_stuffed_def_pass', 'opportunity_rate_off_pass']) expect(menu).not.toContain(k);
    });

    test('a total that is best low is ranked within a season only: over many, the shortest season would win', () => {
        expect(parseTeamLeaders(params('sort=yards_def&season=2025'), 'nfl').metric).toBe('yards_def');
        for (const s of ['yards_def', 'TEPA_def_rush', 'total_gained_yards_def']) {
            expect(parseTeamLeaders(params(`sort=${s}`), 'nfl').metric).toBe('net_adj_epa');
            expect(parseTeamLeaders(params(`view=programs&sort=${s}`), 'cfb').metric).toBe('net_adj_epa');
        }
        for (const s of ['yards_off', 'yardsgame_def', 'yardsplay_def', 'plays_def', 'turnovers_off']) expect(parseTeamLeaders(params(`sort=${s}`), 'cfb').metric).toBe(s);
    });
});

describe('the read', () => {
    test('a stat that is better low is read lowest first, and rows without it are dropped', () => {
        const q = teamLeadersQuery('cfb', 'EPAplay_def', { kind: 'all-time' });
        expect(q.get('order')).toBe('EPAplay_def');
        expect(q.get('EPAplay_def__gte')).toBe('-1000000');
        expect(q.get('plays_def__gte')).toBe('400');
        expect(q.get('season__gte')).toBe('2004');
        expect(teamLeadersQuery('cfb', 'EPAplay_off', { kind: 'all-time' }).get('order')).toBe('-EPAplay_off');
    });

    test('one season has no plays floor; programs read the plays they weight by', () => {
        const season = teamLeadersQuery('nfl', 'success_off_rush', { kind: 'season', season: 2025 });
        expect(season.get('season')).toBe('2025');
        expect([...season.keys()].filter((k) => k.startsWith('plays_'))).toEqual([]);
        expect(teamLeadersQuery('nfl', 'success_off_rush', { kind: 'programs' }).get('select')).toContain('plays_off_rush');
    });

    test('no stat on the menu asks for a rank the live tables lack, which the API answers with a 400', () => {
        // `ranked`: the menu stats with a _rank column in both leagues' live schemas, 2026-12-22
        const menu = TEAM_LEADER_METRICS.flatMap((f) => f.metrics.map((m) => m.key));
        expect(menu.length).toBeGreaterThan(150);
        for (const m of menu) {
            const select = teamLeadersQuery('cfb', m, { kind: 'season', season: 2025 }).get('select')!.split(',');
            expect(select.includes(`${m}_rank`), m).toBe(fx.ranked.includes(m));
        }
    });
});

describe('programs', () => {
    test('a stat is weighted by its own plays', () => {
        expect(['EPAplay_def', 'success_off_rush', 'EPAplay_margin_pass', 'net_adj_epa', 'adj_def_epa'].map(playsColumn))
            .toEqual(['plays_def', 'plays_off_rush', 'plays_off_pass', 'plays_off', 'plays_def']);
        expect(floorColumn('success_off_rush')).toBe('plays_off');
    });

    test('real rows: the best defense is the lowest, and the average is the plays-weighted one', () => {
        const ranked = rankPrograms(fx.cfb_programs, 'EPAplay_def');
        // recomputed from the same rows in Python (notes/2026-12-22-atlas-leaders-gap fx_teams.py)
        expect(ranked.map((p) => [p.pos_team, p.seasons, p.first, p.value.toFixed(6)])).toEqual([
            ['Alabama', 23, 2004, '-0.116787'], ['Ohio State', 23, 2004, '-0.093060'], ['Georgia', 23, 2004, '-0.069957'],
            ['LSU', 23, 2004, '-0.061822'], ['Boston College', 23, 2004, '-0.040212']]);
    });

    test('a season total or a per-game stat is averaged by season, not by plays', () => {
        const rows = [[2010, 1000, 1000], [2011, 500, 500], [2012, 600, 600]].map(([season, v, plays]): TeamLeaderRow => ({ season, team_id: 1, pos_team: 'A', conference: null, plays_off: plays, yards_off: v }));
        expect(rankPrograms(rows, 'yards_off')[0].value).toBe(700);
        for (const m of ['turnovers_off', 'turnover_margin', 'yardsgame_off_pass']) expect(rankPrograms(rows.map((r) => ({ ...r, plays_off_pass: r.plays_off, [m]: r.yards_off })), m)[0].value, m).toBe(700);
        // per play: (1000*1000 + 500*500 + 600*600) / 2100
        expect(rankPrograms(rows.map((r) => ({ ...r, yardsplay_off: r.yards_off })), 'yardsplay_off')[0].value).toBeCloseTo(766.67, 1);
    });

    test('a renamed school is one program under its latest name; two seasons are not enough; a missing value is not a zero', () => {
        const row = (season: number, team_id: number, pos_team: string, v: number | null, plays = 800): TeamLeaderRow => ({ season, team_id, pos_team, conference: null, EPAplay_off: v, plays_off: plays });
        const ranked = rankPrograms([
            row(2022, 1, 'New Name', 0.1), row(2004, 1, 'Old Name', 0.3, 400), row(2010, 1, 'Old Name', 0.1), row(2011, 1, 'Old Name', null),
            row(2020, 2, 'Short', 0.9), row(2021, 2, 'Short', 0.9)], 'EPAplay_off');
        expect(ranked).toHaveLength(1);
        expect(ranked[0]).toMatchObject({ pos_team: 'New Name', seasons: 3, first: 2004, last: 2022 });
        expect(ranked[0].value).toBeCloseTo(0.14, 10);
    });
});

test('values print in the stat\'s own format', () => {
    expect(formatTeamStat('net_adj_epa', 0.6462)).toBe('0.65');
    expect(formatTeamStat('success_off_rush', 0.4712)).toBe('47.1%');
    expect(formatTeamStat('red_zone_success_off', 0.5)).toBe('50.0%');
    expect(formatTeamStat('EPAplay_def', null)).toBe('-');
    expect(formatTeamStat('EPAplay_def', 0)).toBe('0.00');
});

test('a saved play selection sort keeps its former column in the query and display', () => {
    for (const side of ['off', 'def']) {
        const rate = 'rushrate_' + side;
        for (const sort of ['playsgame', 'passrate', 'yardsplay', 'yards']) {
            const key = sort + '_' + side;
            const columns = teamLeaderColumns(rate, true, key);
            expect(columns).toEqual([...teamLeaderColumns(rate, true), key]);
            const query = teamLeadersQuery('nfl', rate, { kind: 'season', season: 2025 }, true, key);
            expect(query.get('select')!.split(',')).toContain(key);
        }
        expect(teamLeaderColumns(rate, false, 'private_column')).toEqual(teamLeaderColumns(rate, false));
    }
});

test.each(['cfb-summaries-2024', 'nfl-summaries-2025'])('%s split counts pair with their actual share of plays', file => {
    const rows: TeamLeaderRow[] = JSON.parse(readFileSync(new URL('./fixtures/' + file + '.json', import.meta.url), 'utf8')).team_summaries;
    expect(rows).toHaveLength(4);
    for (const side of ['off', 'def']) {
        for (const phase of ['pass', 'rush']) {
            const count = 'plays_' + side + '_' + phase;
            const share = phase + 'rate_' + side;
            for (const row of rows) expect(row[share]).toBeCloseTo(Number(row[count]) / Number(row['plays_' + side]), 10);
            for (const advanced of [true, false]) {
                const display = teamLeaderColumns(count, advanced);
                expect(display.slice(0, 2)).toEqual([count, share]);
                expect(seasonChartCompanions(display)[0]).toBe(share);
            }
        }
        const legacy = teamLeaderColumns('rushrate_' + side, true, 'passrate_' + side);
        expect(legacy).toContain('passrate_' + side);
        expect(seasonChartCompanions(legacy)).not.toContain('passrate_' + side);
    }
});

test.each(['cfb-summaries-2024', 'nfl-summaries-2025'])('%s per-game split volume reflects the same play selection', file => {
    const rows: TeamLeaderRow[] = JSON.parse(readFileSync(new URL('./fixtures/' + file + '.json', import.meta.url), 'utf8')).team_summaries;
    expect(rows).toHaveLength(4);
    for (const side of ['off', 'def']) {
        for (const phase of ['pass', 'rush']) {
            const metric = 'playsgame_' + side + '_' + phase;
            const share = phase + 'rate_' + side;
            for (const row of rows) expect(row[share]).toBeCloseTo(Number(row[metric]) / Number(row['playsgame_' + side]), 10);
            for (const advanced of [true, false]) {
                const columns = teamLeaderColumns(metric, advanced);
                expect(columns.slice(0, 2)).toEqual([metric, share]);
                expect(seasonChartCompanions(columns)[0]).toBe(share);
                for (const base of ['plays', 'playsgame']) {
                    const axes = seasonChartCompanions(teamLeaderColumns(base + '_' + side + '_' + phase, advanced));
                    expect(axes.slice(0, 2)).toEqual([share, base + '_' + side]);
                }
                const yardage = seasonChartCompanions(teamLeaderColumns('yardsgame_' + side + '_' + phase, advanced));
                expect(yardage).toContain(metric);
                expect(yardage.indexOf(metric)).toBeLessThan(yardage.indexOf('plays_' + side + '_' + phase));
            }
        }
    }
});

test('a per-game figure and its total are available for explicit chart sorts but never the default pair', () => {
    for (const side of ['off', 'def']) {
        for (const split of ['', '_rush', '_pass']) {
            for (const [count, rate] of [['plays', 'playsgame'], ['drives', 'drivesgame'], ['yards', 'yardsgame'], ['TEPA', 'EPAgame']]) {
                const keys = [count, rate].map(base => base + '_' + side + split);
                for (const key of keys) {
                    const axes = seasonChartCompanions(teamLeaderColumns(key, false));
                    // EPA per game is Plus in the builder, so a free total never offers it as an axis
                    if (key.startsWith('TEPA')) expect(axes).not.toContain(rate + '_' + side + split);
                    else expect(axes).toContain(keys.find(k => k !== key));
                    expect(keys).not.toContain(axes[0]);
                }
            }
        }
    }
});

test('a margin defaults to another margin while each component remains available for sorting', () => {
    for (const split of ['', '_rush', '_pass']) {
        for (const [base, other] of [['EPAplay', 'success'], ['success', 'EPAplay'], ['TEPA', 'EPAplay']]) {
            const axes = seasonChartCompanions(teamLeaderColumns(base + '_margin' + split, false));
            expect(axes[0]).toBe(other + '_margin' + split);
            if (base === 'TEPA') expect(axes[1]).toBe('success_margin' + split);
            for (const side of ['off', 'def']) expect(axes).toContain(base + '_' + side + split);
        }
    }
});

test('margin fallbacks stay on the same split and provide both play counts', () => {
    for (const split of ['', '_rush', '_pass']) {
        for (const base of ['EPAplay', 'success', 'TEPA', 'yardsplay']) {
            const columns = teamLeaderColumns(base + '_margin' + split, false);
            expect(columns).toContain('plays_off' + split);
            expect(columns).toContain('plays_def' + split);
            if (base === 'EPAplay' || base === 'success') {
                expect(seasonChartCompanions(columns)[1]).toBe('yardsplay_margin' + split);
            }
        }
    }
});

test('production and possession comparisons offer matched game pace on either side', () => {
    for (const suffix of ['_off', '_def', '_off_pass', '_def_rush']) {
        for (const base of ['EPAgame', 'drivesgame']) {
            const axes = seasonChartCompanions(teamLeaderColumns(base + suffix, false));
            expect(axes).toContain('playsgame' + suffix);
            expect(axes.indexOf('playsgame' + suffix)).toBeLessThan(axes.indexOf('plays' + suffix));
        }
        expect(seasonChartCompanions(teamLeaderColumns('EPAdrive' + suffix, false))).toContain('drivesgame' + suffix);
    }
});

test('both shared play-selection sorts can show the opposite share without charting it', () => {
    for (const side of ['off', 'def']) {
        const metric = 'passrate_' + side;
        const local = 'rushrate_' + side;
        const columns = teamLeaderColumns(metric, false, local);
        expect(columns).toEqual([...teamLeaderColumns(metric, false), local]);
        expect(seasonChartCompanions(columns)).not.toContain(local);
        const query = teamLeadersQuery('nfl', metric, { kind: 'season', season: 2025 }, false, local);
        expect(query.get('select')!.split(',')).toContain(local);
    }
});

test('play selection pairs with efficiency and volume for that type of play', () => {
    for (const side of ['off', 'def']) {
        for (const phase of ['pass', 'rush']) {
            const rate = phase + 'rate_' + side;
            const split = '_' + side + '_' + phase;
            const columns = [rate, 'EPAplay' + split, 'success' + split, 'plays' + split, 'plays_' + side];
            for (const advanced of [true, false]) {
                const actual = teamLeaderColumns(rate, advanced);
                expect(actual.slice(0, columns.length)).toEqual(columns);
                expect(actual).toContain('playsgame' + split);
                const choices = seasonChartCompanions(actual);
                expect(choices).toContain('playsgame' + split);
                expect(choices.indexOf('playsgame' + split)).toBeLessThan(choices.indexOf('plays' + split));
                expect(seasonChartCompanions(actual)[0]).toBe(columns[1]);
                expect(actual.slice(1).some(key => key.startsWith('passrate') || key.startsWith('rushrate'))).toBe(false);
            }
        }
    }
});

test('drive volume and available yardage retain the paired denominator by side and split', () => {
    for (const side of ['off', 'def']) {
        for (const split of ['', '_rush', '_pass']) {
            const suffix = '_' + side + split;
            expect(teamLeaderColumns('drives' + suffix, false)[1]).toBe('drivesgame' + suffix);
            expect(teamLeaderColumns('drivesgame' + suffix, false)[1]).toBe('drives' + suffix);
        }
        const totals = ['total_gained_yards_' + side, 'total_available_yards_' + side];
        expect(teamLeaderColumns(totals[0], false).slice(0, 2)).toEqual(totals);
        expect(teamLeaderColumns('available_yards_pct_' + side, true).slice(1, 3)).toEqual(totals);
        const free = seasonChartCompanions(teamLeaderColumns(totals[0], true));
        expect(free).toContain(totals[1]);
        expect(free).not.toContain('available_yards_pct_' + side);
    }
});

describe('render', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    async function render(lg: 'cfb' | 'nfl', props: Record<string, unknown>, locals: Record<string, unknown> = {}, search = '') {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeadersPage.astro');
        return container.renderToString(Page, {
            props: { metric: 'net_adj_epa', view: { kind: 'all-time' }, stamp: null, ...props },
            request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/leaders/teams` + search), locals: { league: lg, preview: true, ...locals } as App.Locals,
        });
    }
    const body = (html: string) => html.match(/<table[^>]*id="team-leaders"[\s\S]*?<\/table>/)?.[0].split(/<tbody[^>]*>/)[1].split('<tr').slice(1) ?? [];

    test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
        await checkEveryColumn(await render('cfb', { rows: fx.cfb_all_time }), 'https://gameonpaper.com/leaders/teams', { locked: ['Net Adj EPA/Play'] });
    }, 60_000);

    test('all-time: each row links its own season, and the head matches the cells', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time });
        const rows = body(html);
        expect(rows).toHaveLength(5);
        expect(rows[0]).toContain('/year/2019/team/99');
        expect(rows[0]).toContain('LSU');
        expect(rows[0]).toContain('hulk-bg-level');
        const head = html.match(/id="team-leaders"[\s\S]*?<\/thead>/)![0];
        expect(rows[0].match(/<td/g)!.length).toBe(head.match(/<th[ >]/g)!.length);
        expect(html).toContain('data-flag="team-leaders"');
        expect(html).not.toContain('team-leaders-total');
    }, 60_000);

    test('an NFL season link retains its division and metric with real 2025 teams', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const link = seasonBoardLink('nfl', 2025, 'defensive', 'EPAplay_def', {
            conference: { slug: 'nfc-west', name: 'NFC West', column: 'division' },
        })!;
        expect(link.path).toBe('/nfl/leaders/teams?season=2025&sort=EPAplay_def&conference=NFC%20West');
        expect(link.columns.map(([key]) => key)).toContain('sr-pct');
        const url = new URL(link.path, 'https://gameonpaper.com');
        const props = parseTeamLeaders(url.searchParams, 'nfl');
        const { window } = new JSDOM(await render('nfl', { ...props, rows }), { url: url.href });
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        setupLeaderTable(root);
        setupLeaderNavigation(root.closest<HTMLElement>('[data-flag="team-leaders"]')!);
        const hidden = link.columns.find(([key]) => key === 'sr-pct')![1];
        window.history.replaceState(null, '', url.href + '&hide=' + hidden);
        const picker = selectElement(root, '[data-sort-column]')!;
        picker.value = 'plays_def';
        picker.dispatchEvent(new window.Event('change'));
        expect(root.querySelector('[aria-sort]')?.getAttribute('data-order')).toBe('plays_def');
        root.querySelector<HTMLButtonElement>('[data-sort-reverse]')!.click();
        expect(root.querySelector('[aria-sort]')?.getAttribute('aria-sort')).toBe('ascending');
        const original = window.document.querySelector<HTMLAnchorElement>('[data-original-board]')!;
        original.focus();
        expect(original.href).toBe('https://gameonpaper.com/nfl/year/2025/teams/defensive?sort=EPAplay_def&conference=nfc-west&hide=sr-pct#leaders?lsort=plays_def&ldir=asc');
        // This capture contains four teams, two from the NFC West.
        expect(rows).toHaveLength(4);
        expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(2);
        expect(root.querySelectorAll('tbody tr[data-group="NFC West"]:not([hidden])')).toHaveLength(2);
        root.querySelector<HTMLButtonElement>('[data-clear-leaders]')!.click();
        expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(rows.length);
        window.close();
    }, 60_000);

    test('a saved passing board restores the requested rushing sort without a direction', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const url = new URL('https://gameonpaper.com/nfl/leaders/teams?season=2025&sort=passrate_def&lsort=rushrate_def');
        const props = parseTeamLeaders(url.searchParams, 'nfl');
        const html = await render('nfl', { ...props, rows }, {}, url.search);
        const { window } = new JSDOM(html, { url: url.href });
        setupLeaderTable(window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        expect(window.document.querySelector('th[aria-sort]')?.getAttribute('data-order')).toBe('rushrate_def');
        expect(new URL(window.location.href).searchParams.get('lsort')).toBe('rushrate_def');
        window.close();
    }, 60_000);

    test('only preview offers the season link, translating a hidden rate to its defensive column', async () => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const url = 'https://gameonpaper.com/nfl/year/2025/teams/defensive?sort=EPAplay_def&conference=nfc-west&hide=sr-pct';
        const legacy = (preview: boolean) => container.renderToString(Page, {
            props: { season: 2025, category: 'defensive', metric: 'EPAplay_def', teamRows: { rows }, averageRows: [] },
            request: new Request(url), locals: renderLocals({ league: 'nfl', preview, flagOverrides: { 'leaderboards-v2': true } }),
        });
        expect(await legacy(false)).not.toContain('id="lb-team-leaders"');
        const html = await legacy(true);
        const { window } = new JSDOM(html, { url, runScripts: 'outside-only' });
        const link = window.document.querySelector<HTMLAnchorElement>('#lb-team-leaders')!;
        window.eval(link.nextElementSibling!.textContent!);
        const target = new URL(link.href);
        expect(target.searchParams.get('conference')).toBe('NFC West');
        expect(target.hash).toBe('');
        expect(target.searchParams.get('hide')).toMatch(/def/);
        window.history.replaceState(null, '', '#leaders?lsort=plays_def');
        link.dispatchEvent(new window.Event('focus'));
        expect(new URL(link.href).searchParams.get('lsort')).toBe('plays_def');
        expect(new URL(link.href).searchParams.has('ldir')).toBe(false);
        window.history.replaceState(null, '', '?sort=EPAplay_def&conference=nfc-west#leaders?q=San+Fran&lsort=plays_def&ldir=asc&hide='
            + target.searchParams.get('hide') + '.def-plays&flags=bad&sort=wrong');
        link.focus();
        expect(new URL(link.href).hash).toBe('#leader-controls');
        expect(Object.fromEntries(new URL(link.href).searchParams)).toEqual({
            season: '2025', sort: 'EPAplay_def', conference: 'NFC West', hide: 'def-plays', q: 'San Fran', lsort: 'plays_def', ldir: 'asc',
        });
        link.blur();
        window.history.replaceState(null, '', '?sort=EPAplay_def&conference=nfc-west');
        link.focus();
        expect(new URL(link.href).searchParams.get('hide')).toBe('');
        window.close();
    }, 60_000);

    test('Back refreshes mobile sort choices after another page changes hidden columns', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const page = await openPicker(await render('nfl', { rows, metric: 'yards_off', view: { kind: 'season', season: 2025 } }));
        const { window } = page.dom;
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        setupLeaderTable(root);
        const option = root.querySelector<HTMLOptionElement>('[data-sort-column] option[value="yardsgame_off"]')!;
        const key = 'gop-hidden-columns:' + page.root.dataset.board;
        const restore = () => window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
        window.localStorage.setItem(key, JSON.stringify(['off-yards-game']));
        restore();
        expect(option.disabled).toBe(true);
        expect(option.hidden).toBe(true);
        const changes = new window.MutationObserver(() => {});
        changes.observe(option, { attributes: true });
        restore();
        expect(changes.takeRecords()).toHaveLength(0);
        changes.disconnect();
        window.localStorage.removeItem(key);
        restore();
        expect(option.disabled).toBe(false);
        expect(option.hidden).toBe(false);
        window.close();
    });

    test('season charts prefer efficiency over a rescaled total but still honor a manual sort', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const metric = 'yards_off';
        const url = 'https://gameonpaper.com/nfl/leaders/teams?season=2025&sort=' + metric;
        const { window } = new JSDOM(await render('nfl', { rows, metric, view: { kind: 'season', season: 2025 } }), { url });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const y = () => new URL(root.querySelector<HTMLAnchorElement>('[data-chart-board]')!.href).searchParams.get('y');
        expect(y()).toBe('yardsplay_off');
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        expect(y()).toBe('yardsplay_off');
        root.querySelector<HTMLButtonElement>('th[data-order="yardsgame_off"] button')!.click();
        expect(y()).toBe('yardsgame_off');
        // A restored page already has the requested axis. Keep its text node
        // and relative URL intact instead of rewriting the same chart.
        const mutations = new window.MutationObserver(() => {});
        mutations.observe(root.querySelector('[data-chart-board]')!, { subtree: true, childList: true, attributes: true });
        window.dispatchEvent(new window.Event('pageshow'));
        expect(mutations.takeRecords()).toHaveLength(0);
        mutations.disconnect();
        window.close();
    });

    test('season shortcuts reset local sort and a shared view copies no admin state', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const url = 'https://gameonpaper.com/nfl/leaders/teams?season=2025&conference=NFC+West&hide=&lsort=plays_def&ldir=asc&admin_view=preview&flags=gop-plus:on';
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const picker = await openPicker(html, { url, stored: { 'gop-hidden-columns:team-leaders': ['def-plays'] } });
        expect(picker.hide()).toBeNull(); // the picker consumed the shared show-all override
        const { window } = picker.dom;
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const chart = new URL(root.querySelector<HTMLAnchorElement>('[data-chart-board]')!.href);
        expect(chart.pathname).toBe('/nfl/charts/builder');
        expect(chart.searchParams.get('x')).toBe('net_adj_epa');
        expect(chart.searchParams.get('y')).toBe('plays_def');
        const styles = vi.spyOn(window, 'getComputedStyle');
        root.querySelector<HTMLButtonElement>('[data-columns-button]')!.click();
        expect(styles).not.toHaveBeenCalled();
        styles.mockRestore();
        const companion = root.querySelector<HTMLElement>('th[data-order="adj_def_epa"]')!;
        companion.querySelector('button')!.click();
        const changed = new URL(root.querySelector<HTMLAnchorElement>('[data-chart-board]')!.href);
        expect(changed.searchParams.get('y')).toBe('adj_def_epa');
        expect(root.querySelector('[data-chart-axis]')!.textContent).toBe(companion.dataset.label);
        const plays = root.querySelector<HTMLButtonElement>('th[data-order="plays_def"] button')!;
        plays.click();
        plays.click();
        const shortcuts = root.querySelectorAll<HTMLAnchorElement>('a[data-leader-view="metric"]');
        expect(Array.from(shortcuts, a => new URL(a.href).searchParams.get('sort')))
            .toEqual([null, 'EPAplay_off', 'EPAplay_def', 'havoc_off', 'havoc_def']);
        shortcuts[3].focus();
        expect(new URL(shortcuts[3].href).searchParams.get('conference')).toBe('NFC West');
        expect(new URL(shortcuts[3].href).searchParams.has('lsort')).toBe(false);
        expect(new URL(shortcuts[3].href).searchParams.get('hide')).toBe('');
        root.querySelector<HTMLButtonElement>('[data-copy-board]')!.click();
        const field = root.querySelector<HTMLInputElement>('[data-board-link]')!;
        expect(field.hidden).toBe(false);
        window.dispatchEvent(new window.StorageEvent('storage'));
        expect(field.hidden).toBe(false);
        expect(root.querySelector('[data-copy-status]')!.textContent).toBe('Copy the selected link');
        expect(Object.fromEntries(new URL(field.value).searchParams)).toEqual({
            season: '2025', conference: 'NFC West', lsort: 'plays_def', ldir: 'asc', hide: '',
        });
        const save = root.querySelector<HTMLButtonElement>('[data-save-board]')!;
        save.click();
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        expect(open.href).toBe(field.value + '#leader-controls');
        expect(open.textContent).toContain('2025 / ' + root.querySelector('option[data-metric=""]')!.textContent);
        expect(open.textContent).toContain('NFC West');
        expect(open.hidden).toBe(false);
        expect(window.localStorage.getItem('gop:team-leaders:/nfl/leaders/teams')).toBe(new URL(field.value).search);
        root.querySelector<HTMLButtonElement>('[data-clear-leaders]')!.click();
        expect(open.href).toBe(field.value + '#leader-controls');
        root.querySelector<HTMLButtonElement>('[data-remove-board]')!.click();
        expect(open.hidden).toBe(true);
        expect(window.document.activeElement).toBe(save);
        const query = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        query.value = rows[0].pos_team;
        save.click();
        expect(open.textContent).toContain('“' + query.value + '”');
        expect(root.querySelector('[data-copy-status]')!.textContent).toBe('Board saved on this device');
        expect(root.querySelector('#leader-controls [data-sort-column]')).toBeTruthy();
        open.focus();
        expect(window.document.activeElement).toBe(open);
        const prior = new URL(open.href);
        prior.searchParams.set('season', '2023');
        prior.searchParams.set('conference', 'NFC West');
        window.localStorage.setItem('gop:team-leaders:/nfl/leaders/teams', prior.search);
        window.dispatchEvent(new window.StorageEvent('storage'));
        expect(open.textContent).toContain('2023');
        expect(root.querySelector('[data-copy-status]')!.textContent).toBe('');
        expect(open.textContent).not.toContain('NFC West');
        // A suspended tab can miss a storage event without entering the back/forward cache.
        prior.searchParams.set('season', '2024');
        window.localStorage.setItem('gop:team-leaders:/nfl/leaders/teams', prior.search);
        Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'hidden' });
        window.document.dispatchEvent(new window.Event('visibilitychange'));
        expect(open.textContent).toContain('2023');
        Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'visible' });
        window.document.dispatchEvent(new window.Event('visibilitychange'));
        expect(open.textContent).toContain('2024');
        expect(window.document.activeElement).toBe(open);
        prior.searchParams.set('season', '2022');
        window.localStorage.setItem('gop:team-leaders:/nfl/leaders/teams', prior.search);
        window.document.dispatchEvent(new window.Event('resume'));
        expect(open.textContent).toContain('2022');
        expect(window.document.activeElement).toBe(open);
        window.localStorage.clear();
        window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
        expect(open.hidden).toBe(true);
        expect(window.document.activeElement).toBe(save);
        expect(field.hidden).toBe(true);
        window.close();
    });

    test('saved links recheck the displayed board before opening in this tab or another', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/nfl/leaders/teams';
        window.localStorage.setItem(key, '?season=2024&lsort=plays_def');
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        const activate = (button = 0) => open.dispatchEvent(new window.MouseEvent(button ? 'auxclick' : 'click', {
            button, cancelable: true, bubbles: true,
        }));
        window.localStorage.setItem(key, '?season=2023&lsort=team&ldir=asc');
        expect(activate()).toBe(false);
        expect(open.textContent).toContain('Team, ascending');
        expect(open.textContent).toContain('2023');
        window.localStorage.setItem(key, '?season=2022&lsort=team&ldir=desc');
        window.dispatchEvent(new window.Event('focus'));
        expect(open.textContent).toContain('Team, descending');
        const read = vi.spyOn(window.Storage.prototype, 'getItem').mockImplementationOnce(() => { throw new Error('blocked'); });
        expect(activate()).toBe(false);
        expect(root.querySelector('[data-copy-status]')!.textContent).toContain('Device storage unavailable');
        read.mockRestore();
        open.focus();
        window.localStorage.removeItem(key);
        expect(activate(1)).toBe(false);
        expect(open.hidden).toBe(true);
        expect(open.hasAttribute('href')).toBe(false);
        expect(open.querySelector('[data-saved-name]')!.textContent).toBe('');
        expect(window.document.activeElement).toBe(root.querySelector('[data-save-board]'));
        window.close();
    });

    test('a stale tab cannot remove or replace a board updated before the storage event', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/nfl/leaders/teams';
        window.localStorage.setItem(key, '?season=2024&lsort=plays_def');
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        for (const [action, season] of [['remove', '2023'], ['save', '2022']]) {
            const value = '?season=' + season + '&lsort=plays_def';
            window.localStorage.setItem(key, value);
            root.querySelector<HTMLButtonElement>('[data-' + action + '-board]')!.click();
            expect(window.localStorage.getItem(key)).toBe(value);
            expect(open.textContent).toContain(season);
            expect(root.querySelector('[data-copy-status]')!.textContent).toContain('another tab');
        }
        window.localStorage.removeItem(key);
        const save = root.querySelector<HTMLButtonElement>('[data-save-board]')!;
        save.click();
        expect(window.localStorage.getItem(key)).toBeNull();
        expect(open.hidden).toBe(true);
        save.click();
        expect(open.hidden).toBe(false);
        expect(open.textContent).toContain('2025');
        window.close();
    });

    test.each(['save', 'remove'])('does not confirm a %s superseded before reading the board back', async action => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/nfl/leaders/teams';
        window.localStorage.setItem(key, '?season=2024&lsort=plays_def');
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const read = window.localStorage.getItem.bind(window.localStorage);
        const readBack = vi.spyOn(window.Storage.prototype, 'getItem');
        const replacement = '?season=2023&lsort=plays_def';
        try {
            readBack.mockImplementationOnce(read).mockImplementationOnce(k => {
                window.localStorage.setItem(key, replacement);
                return read(k);
            });
            root.querySelector<HTMLButtonElement>('[data-' + action + '-board]')!.click();
            expect(read(key)).toBe(replacement);
            expect(root.querySelector('[data-open-board]')!.textContent).toContain('2023');
            expect(root.querySelector('[data-copy-status]')!.textContent).toContain('another tab');
        } finally {
            readBack.mockRestore();
            window.close();
        }
    });

    test('returning to a saved board retries storage even if its contents are unchanged', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025', pretendToBeVisual: true });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const wake = () => window.document.dispatchEvent(new window.Event('visibilitychange'));
        const status = root.querySelector('[data-copy-status]')!;
        const read = vi.spyOn(window.Storage.prototype, 'getItem');
        const fail = () => { throw new Error('storage disabled'); };
        try {
            root.querySelector<HTMLButtonElement>('[data-save-board]')!.click();
            wake();
            expect(status.textContent).toBe('Board saved on this device');
            read.mockImplementationOnce(fail);
            wake();
            expect(status.textContent).toContain('Device storage unavailable');
            wake();
            expect(status.textContent).toBe('');
            root.querySelector<HTMLButtonElement>('[data-copy-board]')!.click();
            read.mockImplementationOnce(fail);
            wake();
            wake();
            expect(status.textContent).toBe('Copy the selected link');
            const field = root.querySelector<HTMLInputElement>('[data-board-link]')!;
            expect(field.hidden).toBe(false);
            expect(field.selectionEnd).toBe(field.value.length);
        } finally {
            read.mockRestore();
            window.close();
        }
    });

    test('the controls a script shows keep their place from the start, so the table never moves under them', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { metric: 'net_adj_epa', view: { kind: 'season', season: 2025 }, rows });
        // no script at all: they stay hidden and take no room
        const still = new JSDOM(html).window.document;
        expect([...still.querySelectorAll('[data-hold-space]')].map(e => (e as HTMLElement).hidden)).toEqual([true, true, true, true, true]);
        // only the page's own inline script for this runs here
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025', runScripts: 'outside-only' });
        const scripts = [...window.document.querySelectorAll('script')].filter(e => e.textContent.includes('data-hold-space'));
        expect(scripts).toHaveLength(2);
        for (const script of scripts) window.eval(script.textContent);
        const held = [...window.document.querySelectorAll<HTMLElement>('[data-hold-space]')];
        expect(held.map(e => [e.hidden, e.classList.contains('invisible')])).toEqual(held.map(() => [false, true]));
        const before = window.document.querySelector('[data-leader-status]')!.textContent;
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        expect(held.map(e => [e.hidden, e.classList.contains('invisible')])).toEqual(held.map(() => [false, false]));
        expect(before).toBe(`${rows.length} of ${rows.length} rows · Net Adj EPA/Play, descending`);
        expect(window.document.querySelector('[data-leader-status]')!.textContent).toBe(before);
        window.close();
    });

    test('a replacement over quota keeps the old board and still allows copying the new view', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/leaders/teams' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/leaders/teams';
        const original = '?season=2023&lsort=plays_def';
        window.localStorage.setItem(key, original);
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        const previous = open.href;
        const write = vi.spyOn(window.Storage.prototype, 'setItem').mockImplementationOnce(() => {
            throw new window.DOMException('full', 'QuotaExceededError');
        });
        try {
            root.querySelector<HTMLButtonElement>('[data-save-board]')!.click();
            expect(root.querySelector('[data-copy-status]')!.textContent).toContain('Device storage unavailable');
            expect(window.localStorage.getItem(key)).toBe(original);
            expect(open.href).toBe(previous);
            expect(open.textContent).toContain('2023');
            root.querySelector<HTMLButtonElement>('[data-copy-board]')!.click();
            const field = root.querySelector<HTMLInputElement>('[data-board-link]')!;
            expect(field.hidden).toBe(false);
            expect(field.selectionEnd).toBe(field.value.length);
            expect(new URL(field.value).searchParams.has('season')).toBe(false);
        } finally {
            write.mockRestore();
            window.close();
        }
    });

    test('hiding every chart comparison labels the default until a companion returns', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderNavigation(root);
        const chart = root.querySelector<HTMLAnchorElement>('[data-chart-board]')!;
        const fallback = chart.querySelector<HTMLElement>('[data-chart-default]')!;
        expect(fallback.hidden).toBe(true);
        for (const key of JSON.parse(chart.dataset.axes!)) {
            root.querySelector<HTMLElement>('th[data-order="' + key + '"]')!.style.display = 'none';
        }
        const picker = root.querySelector<HTMLElement>('[data-flag="hide-columns"]')!;
        picker.dispatchEvent(new window.Event('change'));
        expect(fallback.hidden).toBe(false);
        expect(new URL(chart.href).searchParams.get('y')).toBe('adj_off_epa');
        root.querySelector<HTMLElement>('th[data-order="adj_def_epa"]')!.style.display = '';
        picker.dispatchEvent(new window.Event('change'));
        expect(fallback.hidden).toBe(true);
        expect(new URL(chart.href).searchParams.get('y')).toBe('adj_def_epa');
        window.close();
    });

    test('a delayed clipboard result cannot overwrite a changed board or a newer copy', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/leaders/teams' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const status = root.querySelector<HTMLElement>('[data-copy-status]')!;
        const field = root.querySelector<HTMLInputElement>('[data-board-link]')!;
        const button = root.querySelector<HTMLButtonElement>('[data-copy-board]')!;
        const search = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        const first = Promise.withResolvers<void>();
        const second = Promise.withResolvers<void>();
        const writeText = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockResolvedValue(undefined);
        Object.defineProperty(window.navigator, 'clipboard', { value: { writeText } });
        setupLeaderNavigation(root);
        button.click();
        search.value = 'Alabama';
        search.dispatchEvent(new window.Event('input', { bubbles: true }));
        first.resolve();
        await Promise.resolve();
        expect(status.textContent).toBe('');
        button.click();
        button.click();
        await Promise.resolve();
        expect(status.textContent).toBe('Board link copied');
        second.reject(new Error('Permission denied'));
        await Promise.resolve();
        expect(status.textContent).toBe('Board link copied');
        expect(field.hidden).toBe(true);
        // A clipboard permission prompt can outlive a competing save in
        // another tab. Preserve the newer conflict guidance either way.
        const key = 'gop:team-leaders:/leaders/teams';
        for (const season of ['2023', '2024']) {
            const pending = Promise.withResolvers<void>();
            writeText.mockReturnValueOnce(pending.promise);
            button.click();
            const other = '?season=' + season + '&lsort=plays_def';
            window.localStorage.setItem(key, other);
            root.querySelector<HTMLButtonElement>('[data-save-board]')!.click();
            if (season === '2023') pending.resolve();
            else pending.reject(new Error('Permission denied'));
            await Promise.resolve();
            expect(window.localStorage.getItem(key)).toBe(other);
            expect(status.textContent).toContain('another tab');
            expect(field.hidden).toBe(true);
        }
        window.close();
    });

    test('college tier, default and unsupported season links', () => {
        expect(seasonBoardLink('cfb', 2025, 'differential', 'net_adj_epa', { tier: 'p4' })?.path)
            .toBe('/leaders/teams?season=2025&conference=p4');
        expect(seasonBoardLink('cfb', 2025, 'drive-efficiency', 'fei_net', {})).toBeNull();
        expect(seasonBoardLink('cfb', 2025, 'offensive', 'constructor', {})).toBeNull();
    });

    test('a blank stored sort cannot advertise a saved view or erase the stored record on load', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/leaders/teams' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/leaders/teams';
        const invalid = '?season=2024&lsort=%20';
        window.localStorage.setItem(key, invalid);
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        const remove = root.querySelector<HTMLButtonElement>('[data-remove-board]')!;
        const save = root.querySelector<HTMLButtonElement>('[data-save-board]')!;
        expect(open.hidden && remove.hidden).toBe(true);
        expect(save.textContent).toBe('Save on this device');
        expect(window.localStorage.getItem(key)).toBe(invalid);
        save.click();
        expect(open.hidden || remove.hidden).toBe(false);
        expect(new URL(open.href).searchParams.get('lsort')?.trim()).toBeTruthy();
        window.close();
    });

    test('the canonical URL keeps the view, a total says what it favors, and a stat with no better side shows no season rank', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time, metric: 'plays_def' });
        expect(html).toMatch(/<link rel="canonical" href="[^"]*\/leaders\/teams\?sort=plays_def"/);
        expect(html).toContain('id="team-leaders-total"');
        expect(await render('cfb', { rows: fx.cfb_all_time, metric: 'playsgame_def' })).not.toContain('Season Rk');
        expect(await render('cfb', { rows: fx.cfb_all_time })).toContain('Season Rk');
    }, 60_000);

    test('preview and public boards share presentation choices without persisting preview controls', async () => {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeadersPage.astro');
        const url = 'https://gameonpaper.com/preview/nfl/leaders/teams?admin_view=preview&flags=team-leaders:on';
        const html = await container.renderToString(Page, {
            props: { metric: 'net_adj_epa', view: { kind: 'all-time' }, rows: fx.nfl_all_time, stamp: null },
            request: new Request(url), locals: { league: 'nfl', preview: true } as App.Locals,
        });
        const { window } = new JSDOM(html, { url });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/nfl/leaders/teams';
        window.localStorage.setItem(key, '?season=2023&lsort=plays_def');
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const open = root.querySelector<HTMLAnchorElement>('[data-open-board]')!;
        expect(open.textContent).toContain('2023');
        root.querySelector<HTMLButtonElement>('[data-save-board]')!.click();
        expect(open.pathname).toBe('/preview/nfl/leaders/teams');
        expect(window.localStorage.getItem(key)).toBe(open.search);
        expect(open.search).not.toMatch(/admin_view|flags|2023/);
        expect(window.localStorage.getItem('gop:team-leaders:/preview/nfl/leaders/teams')).toBeNull();
        window.close();
    });

    test('programs link the team page; the NFL calls them franchises', async () => {
        const html = await render('cfb', { rows: fx.cfb_programs, metric: 'EPAplay_def', view: { kind: 'programs' } });
        expect(body(html)[0]).toContain('href="/team/333"');
        expect(await render('nfl', { rows: [], view: { kind: 'programs' } })).toContain('Franchise Leaders');
    }, 60_000);

    test('a reader without Plus gets five rows of an all-time view and the Plus card, and a board no longer than that whole', async () => {
        const locals = { plusTeaser: true, flagOverrides: { 'gop-plus': true, 'team-leaders': true } };
        const many = Array.from({ length: 20 }, (_, i) => ({ ...fx.cfb_all_time[0], team_id: 9000 + i, net_adj_epa: 1 - i / 100 }));
        const html = await render('cfb', { rows: many }, locals);
        expect(body(html)).toHaveLength(5);
        expect(html).toContain('id="plus-teaser"');
        expect(html).toContain('the rest of the top 100');
        expect(html).toContain('"isAccessibleForFree":false');
        // nothing of a row past the cut, its logo rule included
        expect(html).toContain('9004');
        expect(html).not.toContain('9005');
        // once Plus launched the menu marks the views it holds, and no season
        expect(html).toMatch(/>All-Time \(Plus\)</);
        expect(html).toMatch(/>Program averages \(Plus\)</);
        expect(html).toMatch(/>2025</);
        const short = await render('cfb', { rows: fx.cfb_all_time }, locals);
        expect(body(short)).toHaveLength(5);
        expect(short).not.toContain('id="plus-teaser"');
        const whole = await render('cfb', { rows: many });
        expect(body(whole)).toHaveLength(20);
        expect(whole).not.toContain('(Plus)');
        const programs = Array.from({ length: 24 }, (_, i) => ({ ...fx.cfb_all_time[0], team_id: 9000 + Math.floor(i / 3), season: 2020 + (i % 3), EPAplay_def: i / 100, plays_def: 800 }));
        const averaged = await render('cfb', { rows: programs, metric: 'EPAplay_def', view: { kind: 'programs' } }, locals);
        expect(body(averaged)).toHaveLength(5);
        expect(averaged).toContain('9004');
        expect(averaged).not.toContain('9005');
        expect(averaged).toContain('See every program with Game on Paper Plus');
    }, 60_000);

    test.each(['cfb', 'nfl'] as const)('%s companion sorts keep the original ranks and URL, including filters', async league => {
        const rows: TeamLeaderRow[] = fx[league + '_all_time'];
        const url = 'https://gameonpaper.com' + (league === 'nfl' ? '/nfl' : '') + '/leaders/teams?hide=plays&lsort=bogus&ldir=asc';
        const { window } = new JSDOM(await render(league, { rows }), { url });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderNavigation(root);
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        const th = root.querySelector<HTMLElement>('[data-order="adj_def_epa"]')!;
        const button = th.querySelector('button')!;
        const cells = () => Array.from(root.querySelectorAll('#team-leaders tbody tr'), row => row.children[0].textContent);
        const ranks = rows.map((r, i) => ({ value: Number(r.adj_def_epa), rank: String(i + 1) }));
        const ordered = (low: boolean) => ranks.toSorted((a, b) =>
            low ? a.value - b.value : b.value - a.value).map(r => r.rank);
        expect(root.querySelector('[aria-sort]')?.getAttribute('data-order')).toBe('net_adj_epa');
        button.focus();
        button.click();
        expect(th.getAttribute('aria-sort')).toBe('ascending');
        expect(cells()).toEqual(ordered(true));
        expect(window.document.activeElement).toBe(button);
        button.click();
        expect(cells()).toEqual(ordered(false));
        expect(root.querySelectorAll('[aria-sort]')).toHaveLength(1);
        const search = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        search.value = rows[0].pos_team;
        search.dispatchEvent(new window.Event('input'));
        expect(root.querySelector('[data-leader-status]')?.textContent).toMatch(/descending/);
        expect(root.querySelector('#team-leaders tbody tr[hidden]')).not.toBeNull();
        const link = root.querySelector<HTMLAnchorElement>('a[data-leader-view]')!;
        link.dispatchEvent(new window.Event('contextmenu'));
        const params = new URL(link.href).searchParams;
        expect(params.get('q')).toBe(search.value);
        expect(params.get('hide')).toBe('plays');
        expect(params.get('lsort')).toBe('adj_def_epa');
        expect(params.get('ldir')).toBe('desc');
        expect(params.has('sort')).toBe(false);
        window.close();
    });

    test.each(['cfb', 'nfl'] as const)('%s alphabetical, rank and hidden sorts survive filters', async league => {
        const rows: TeamLeaderRow[] = fx[league + '_all_time'];
        const { window } = new JSDOM(await render(league, { rows }), { url: 'https://gameonpaper.com/leader?hide=plays&lsort=conference&ldir=asc' });
        const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
        const conference = root.querySelector<HTMLElement>('[data-order="conference"]')!;
        conference.style.display = 'none';
        setupLeaderTable(root);
        expect(new URL(window.location.href).searchParams.get('lsort')).toBe('net_adj_epa');
        conference.style.display = '';
        const sort = (key: string) => root.querySelector<HTMLButtonElement>('[data-order="' + key + '"] button')!.click();
        const cellText = (i: number) => Array.from(root.querySelectorAll('tbody tr'), row => row.children[i].textContent.trim());
        const original = cellText(2);
        const alpha = original.toSorted((a, b) => a.localeCompare(b, 'en'));
        sort('team');
        expect(cellText(2)).toEqual(alpha);
        sort('team');
        expect(cellText(2)).toEqual(alpha.reverse());
        sort('rank');
        expect(cellText(2)).toEqual(original);
        sort('conference');
        expect(root.querySelector('[aria-sort]')?.getAttribute('data-order')).toBe('conference');
        const input = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        input.value = 'absent-team';
        input.dispatchEvent(new window.Event('input'));
        expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(0);
        root.querySelector<HTMLButtonElement>('[data-clear-leaders]')!.click();
        expect(root.querySelectorAll('tbody tr:not([hidden])')).toHaveLength(rows.length);
        expect(window.document.activeElement).toBe(input);
        expect(window.location.search).toContain('hide=plays');
        expect(window.location.search).toContain('lsort=conference');
        window.close();
    });

    test.each(['cfb', 'nfl'] as const)('%s one-season ranks follow the sorted stat, best first', async league => {
        const rows: TeamLeaderRow[] = JSON.parse(readFileSync(new URL(`./fixtures/team-summaries-${league}-2025.json`, import.meta.url), 'utf8')).data;
        // the API answers in the opening stat's order
        rows.sort((a, b) => Number(b.success_margin) - Number(a.success_margin));
        const season = { rows, metric: 'success_margin', view: { kind: 'season', season: 2025 } };
        const page = await render(league, season);
        const board = (query: string) => {
            const { window } = new JSDOM(page, { url: 'https://gameonpaper.com/leaders/teams?sort=success_margin' + query });
            const root = window.document.querySelector<HTMLElement>('[data-sortable-leaders]')!;
            setupLeaderTable(root);
            const table = root.querySelector<HTMLTableElement>('#team-leaders')!;
            const shown = () => {
                const column = table.querySelector<HTMLTableCellElement>('th[aria-sort]')!.cellIndex;
                return Array.from(table.tBodies[0].rows, r => ({ rank: r.cells[0].textContent.trim(), value: r.cells[column].dataset.value ?? '' }));
            };
            const click = (key: string) => root.querySelector<HTMLButtonElement>(`[data-order="${key}"] button`)!.click();
            return { window, root, table, shown, click, by: () => root.querySelector('[data-ranked-by]')!.textContent };
        };
        const { window, root, table, shown, click, by } = board('');
        const opening = shown();
        const openingLabel = by();
        expect(opening[0].rank).toBe('1');
        const label = (key: string) => root.querySelector<HTMLElement>(`[data-order="${key}"]`)!.dataset.label;
        // one more than the teams strictly better, whichever way the rows run
        const expected = (low: boolean) => (r: { value: string }) => {
            if (!r.value) return '-';
            const others = shown().filter(o => o.value).map(o => Number(o.value));
            const better = others.filter(o => low ? o < Number(r.value) : o > Number(r.value)).length;
            return `${others.filter(o => o === Number(r.value)).length > 1 ? 'T-' : ''}${better + 1}`;
        };
        const stats = Array.from(table.querySelectorAll<HTMLElement>('th[data-first]'))
            .filter(h => !['rank', 'team', 'conference', 'success_margin'].includes(h.dataset.order!));
        expect(stats.some(h => h.dataset.first === 'asc') && stats.some(h => h.dataset.first === 'desc')).toBe(true);
        const withData = new Set<string>();
        for (const { dataset: { order, first } } of stats) {
            click(order!);
            const best = shown();
            expect(best.map(r => r.rank), order).toEqual(best.map(expected(first === 'asc')));
            // a stat the file does not carry: every rank is a dash
            const held = best.some(r => r.value);
            expect(best[0].rank, order).toMatch(held ? /^(T-)?1$/ : /^-$/);
            if (held) withData.add(first!);
            expect(by()).toBe(label(order!));
            click(order!);
            const worst = shown();
            expect(worst.map(r => r.rank), order).toEqual(worst.map(expected(first === 'asc')));
            expect(worst[0].rank, order).not.toMatch(/^(T-)?1$/);
        }
        // both a higher-is-better and a lower-is-better stat were really ranked
        expect([...withData].sort()).toEqual(['asc', 'desc']);

        // a link to the sorted board arrives with the same ranks, and a filter never renumbers them
        const low = 'success_def';
        click(low);
        const linked = board(`&lsort=${low}&ldir=asc`);
        expect(linked.shown()).toEqual(shown());
        expect(linked.by()).toBe(label(low));
        linked.window.close();
        const before = shown();
        const search = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        search.value = rows[5].pos_team;
        search.dispatchEvent(new window.Event('input'));
        expect(table.querySelector('tbody tr[hidden]')).not.toBeNull();
        expect(shown()).toEqual(before);

        // names have no best side: the opening stat's ranks come back, as they do for Rk itself
        click('team');
        expect(by()).toBe(openingLabel);
        click('rank');
        click('success_margin');
        expect(shown()).toEqual(opening);
        window.close();
    });

    test('ranks share a tie, skip the places it takes and leave a missing value out', () => {
        expect(leaderRanks(['0.2', '0.5', '0.2', undefined, '', '-0.1'], false)).toEqual(['T-2', '1', 'T-2', '-', '-', '4']);
        expect(leaderRanks(['0.2', '0.5', '0.2', undefined, '', '-0.1'], true)).toEqual(['T-2', '4', 'T-2', '-', '-', '1']);
    });

    test('only a one-season board ranks by the sorted column; the others say whose ranks they keep', async () => {
        const allTime = await render('cfb', { rows: fx.cfb_all_time });
        expect(allTime).toContain('Ranks stay with');
        expect(allTime).not.toContain('data-rerank');
        const season = await render('cfb', { rows: fx.cfb_all_time, view: { kind: 'season', season: 2025 } });
        expect(season).toContain('data-rerank');
        expect(season).not.toContain('Ranks stay with');
        expect(new JSDOM(season).window.document.querySelector('[data-leader-status]')?.closest('[data-sortable-leaders]')?.textContent.replace(/\s+/g, ' '))
            .toMatch(/Ranks are by [^.]+\. Scroll sideways/);
    });

    test('when history is throttled, links carry the visible order and filters including clears', async () => {
        const rows = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url), 'utf8')).team_summaries;
        const html = await render('nfl', { rows, view: { kind: 'season', season: 2025 } });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/nfl/leaders/teams?season=2025&q=stale' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const link = root.querySelector<HTMLAnchorElement>('a[data-leader-view="view"]')!;
        const read = () => {
            link.dispatchEvent(new window.Event('contextmenu'));
            return new URL(link.href).searchParams;
        };
        const blocked = vi.spyOn(window.history, 'replaceState').mockImplementation(() => { throw new window.DOMException('limit', 'SecurityError'); });
        const search = root.querySelector<HTMLInputElement>('[data-leader-search]')!;
        const group = selectElement(root, '[data-leader-conference]')!;
        search.value = 'Seattle';
        search.dispatchEvent(new window.Event('input'));
        group.selectedIndex = 1;
        group.dispatchEvent(new window.Event('change'));
        root.querySelector<HTMLButtonElement>('[data-order="adj_def_epa"] button')!.click();
        expect(read().get('q')).toBe('Seattle');
        expect(read().get('conference')).toBe(group.value);
        expect(read().get('lsort')).toBe('adj_def_epa');
        expect(read().get('ldir')).toBe('asc');
        search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', isComposing: true }));
        expect(search.value).toBe('Seattle');
        search.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
        expect(read().has('q')).toBe(false);
        expect(read().get('conference')).toBe(group.value);
        root.querySelector<HTMLButtonElement>('[data-clear-leaders]')!.click();
        expect(read().has('conference')).toBe(false);
        blocked.mockRestore();
        search.dispatchEvent(new window.Event('input'));
        expect(root.querySelector('[data-leader-unsynced]')).toBeNull();
        const selectors = [...root.getElementsByTagName('select')].filter(s => s.hasAttribute('data-leader-view'));
        expect(selectors).toHaveLength(2);
        const initial = selectors.map(s => s.value);
        selectors.forEach(s => { s.selectedIndex = (s.selectedIndex + 1) % s.length; });
        window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
        expect(selectors.map(s => s.value)).toEqual(initial);
        window.close();
    });

    test('metric search narrows only the rendered menu and restores every destination', async () => {
        const props = { rows: fx.cfb_all_time, view: { kind: 'season', season: 2025 } };
        const { window } = new JSDOM(await render('cfb', props), { url: 'https://gameonpaper.com/leader' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderNavigation(root);
        const input = root.querySelector<HTMLInputElement>('[data-metric-filter] input')!;
        const menu = selectElement(root, '#leader-metric')!;
        const destinations = () => Array.from(menu.options, o => o.value);
        const original = destinations();
        const selected = menu.value;
        for (const term of ['EPA', 'no such metric', 'rush', '']) {
            input.value = term;
            input.dispatchEvent(new window.Event('input'));
            expect(menu.disabled).toBe(term === 'no such metric');
            if (term) expect(menu.options.length).toBeLessThan(original.length);
            expect(Array.from(menu.options).every(o => o.disabled || original.includes(o.value))).toBe(true);
        }
        expect(destinations()).toEqual(original);
        expect(menu.value).toBe(selected);
        for (const [phrase, label] of [['epa per play', 'EPA/Play'], ['success pct', 'Success %']]) {
            input.value = phrase;
            window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
            expect(Array.from(menu.options).some(o => o.text.includes(label))).toBe(true);
            expect(menu.options.length).toBeLessThan(original.length);
        }
        const edits = new window.MutationObserver(() => {});
        edits.observe(menu, { childList: true, subtree: true });
        input.value = '  SUCCESS   %';
        input.dispatchEvent(new window.Event('input'));
        expect(edits.takeRecords()).toHaveLength(0);
        edits.disconnect();
        input.focus();
        const press = (key: string, isComposing = false) => input.dispatchEvent(
            new window.KeyboardEvent('keydown', { key, isComposing, cancelable: true }));
        press('Enter', true);
        expect(window.document.activeElement).toBe(input);
        press('Enter');
        expect(window.document.activeElement).toBe(menu);
        input.focus();
        press('Escape');
        expect(input.value).toBe('');
        expect(destinations()).toEqual(original);
        expect(menu.value).toBe(selected);
        window.close();
    });

    test.each(['cfb', 'nfl'] as const)('%s paid companions and metric options are absent from the entire free board', async league => {
        const props = { rows: fx[league + '_all_time'], metric: 'play_stuffed_off_rush', view: { kind: 'season', season: 2025 } };
        const free = await render(league, props);
        const paid = await render(league, props, { plus: { tier: 'plus' } });
        for (const key of ['opportunity_rate_off_rush', 'line_yards_off_rush']) {
            expect(free).not.toContain(key);
            expect(paid).toContain(`data-order="${key}"`);
        }
        for (const key of ['havoc_off', 'havoc_def', 'play_stuffed_off_rush']) expect(free).toContain('sort=' + key);
    });

    test('a failed read after removal recovers focus on the next successful sync', async () => {
        const html = await render('cfb', { rows: fx.cfb_all_time });
        const { window } = new JSDOM(html, { url: 'https://gameonpaper.com/leaders/teams' });
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        const key = 'gop:team-leaders:/leaders/teams';
        window.localStorage.setItem(key, '?season=2023&lsort=plays_def');
        setupLeaderNavigation(root);
        const remove = root.querySelector<HTMLButtonElement>('[data-remove-board]')!;
        const status = root.querySelector('[data-copy-status]')!;
        const get = window.localStorage.getItem.bind(window.localStorage);
        const read = vi.spyOn(window.Storage.prototype, 'getItem');
        try {
            read.mockImplementationOnce(get).mockImplementationOnce(() => { throw new Error('read unavailable'); });
            remove.focus();
            remove.click();
            expect(get(key)).toBeNull();
            expect(status.textContent).toContain('Device storage unavailable');
            window.dispatchEvent(new window.StorageEvent('storage', { key }));
            expect(status.textContent).toBe('');
            expect(remove.hidden).toBe(true);
            expect(window.document.activeElement).toBe(root.querySelector('[data-save-board]'));
        } finally {
            read.mockRestore();
            window.close();
        }
    });

    test('a failed read says so, and an empty one is not a failure', async () => {
        expect(await render('nfl', { rows: null })).toContain('id="team-leaders-unavailable"');
        const empty = await render('nfl', { rows: [] });
        expect(empty).toContain('id="team-leaders-empty"');
        expect(empty).not.toContain('team-leaders-unavailable');
    }, 60_000);
});

test('off, both pages ask for the 404 before any read (the container has no /404, so the rewrite throws)', async () => {
    const read = vi.fn(() => { throw new Error('read while off'); });
    vi.stubGlobal('fetch', read);
    const container = await AstroContainer.create();
    const pages = [await import('../src/pages/leaders/teams.astro'), await import('../src/pages/nfl/leaders/teams.astro')];
    for (const { default: page } of pages) {
        await expect(container.renderToString(page, { locals: { league: 'cfb' } as App.Locals, request: new Request('https://gameonpaper.com/leaders/teams') })).rejects.toThrow(/route \/404/);
    }
    expect(read).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
}, 60_000);
