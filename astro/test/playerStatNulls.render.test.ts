import './helpers/basketballPreview';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { formatStat, roundNumber } from '../src/utils/misc';
import { playerMetricsFor, SDV_PLAYER_METRIC_FORMATTING_VALUES, SDV_PLAYER_PERCENT_COLUMNS } from '../src/utils/constants';
import { formatPlayerMetric, rollUpSeasons, type SeasonRow } from '../src/utils/players';
import { withoutRoot } from './helpers/astroRoot';

// The producer leaves EPAplay, success, catchpct and yardsplay null on purpose for every receiver in a season where more
// than 30% of incompletions name no receiver at ESPN (2004-2011, 2021-2024): the rates would read high. The site renders
// blank on null, with no season list of its own. Those cells printed "NaN" / "NaN%" on the receiving board and in the
// team-season page's Receiving players panel (and the panel's catch rate and yards/play, the page's leader line, the
// game page's Players to Watch and the player page's Career row, a number the producer never published). The rows are
// the Data API's own (fixtures/cfb-receiving-2024-nulls.json; 2026 Ohio State, complete, in cfb-team-players-2026-194.json).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const fx = JSON.parse(readFileSync(new URL('./fixtures/cfb-receiving-2024-nulls.json', import.meta.url)).toString());
const osu = JSON.parse(readFileSync(new URL('./fixtures/cfb-team-players-2026-194.json', import.meta.url)).toString());

const reads = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // (season, category, team_id, ...): the board reads no team, the team page and Players to Watch read their own
    retrievePlayerSummaries: async (...a: unknown[]) => {
        reads.calls.push(a);
        const [season, category, team] = [Number(a[0]), String(a[1]), a[2] == null ? null : String(a[2])];
        if (season === 2026) return team === '194' ? osu[category] ?? [] : [];
        if (category !== 'receiving') return [];
        return team === null ? fx.board : team === '2483' ? fx.team_2483 : [];
    },
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrieveTeamOpponentSplits: async () => null,
    retrieveSeasonOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async () => [],
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => (id === '194'
        ? { id, location: 'Ohio State', name: 'Buckeyes', abbreviation: 'OSU', color: 'ba0c2f', alternateColor: 'ffffff' }
        : { id, location: 'Oregon', name: 'Ducks', abbreviation: 'ORE', color: '154733', alternateColor: 'fee123' }),
}));
beforeEach(() => { reads.calls = []; });

/** As the other byte-identity tests: the checkout root, island uids and scoped-style ids are host bytes. */
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

let container: AstroContainer;
beforeAll(async () => {
    const { loadRenderers } = await import('astro:container');
    const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
    container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
});

/** A table row's leaf cells (a cell holding a link or a logo is not one), class and text, by the name it holds. */
function row(html: string, name: string): { cls: string; text: string }[] {
    const tr = html.split('<tr').find((t) => t.includes(`>${name}<`));
    if (!tr) throw new Error(`no row for ${name}`);
    return [...tr.split('</tr>')[0].matchAll(/<td([^>]*)>([^<]*)<\/td>/g)].map((m) => ({ cls: /class="([^"]*)"/.exec(m[1])?.[1] ?? '', text: m[2].trim() }));
}
const RATES = ['EPAplay', 'success', 'catchpct', 'yardsplay'];

async function board(metric: string) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2024, category: 'receiving', metric },
        request: new Request(`https://gameonpaper.com/year/2024/players/receiving?sort=${metric}`),
        locals: { league: 'cfb' } as any,
    });
}
async function teamPage(season: number, id: string) {
    const { default: Page } = await import('../src/pages/year/[year]/team/[id].astro');
    return container.renderToString(Page, {
        params: { year: String(season), id },
        request: new Request(`https://gameonpaper.com/year/${season}/team/${id}`),
        locals: { league: 'cfb', flagOverrides: { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } } as any, // 'image-fallback' (on) off: the capture predates its script
    });
}

describe('the receiving board, 2024: an unpublished value is a blank, unshaded cell', () => {
    test('Tetairoa McMillan\'s EPA/play, success rate, catch rate and yards/play are blank, not NaN', async () => {
        const html = await board('TEPA');
        expect(withoutRoot(html)).not.toContain('NaN');
        expect(withoutRoot(html)).not.toContain('Infinity');
        // leaf cells: Rk, the phones' copy of the sorted EPA, Games, then the board's columns in order
        const cells = row(html, 'Tetairoa McMillan');
        const keys = Object.keys(playerMetricsFor('receiving', true, true));
        expect(cells).toHaveLength(3 + keys.length);
        const at = (k: string) => cells[3 + keys.indexOf(k)];
        for (const k of RATES) {
            expect(keys).toContain(k);
            expect(at(k).text, k).toBe('');
            expect(at(k).cls, k).not.toMatch(/hulk-bg-level-/);
        }
        // the published ones print and shade as before: TEPA 120.10, the FBS leader
        expect(cells[0].text).toBe('1');
        expect(at('TEPA').text).toBe('120.10');
        expect(at('TEPA').cls).toContain('hulk-bg-level-9');
        expect(cells[1].text).toBe('120.10');
        expect(at('yards').text).toBe('1,308');
        expect(html).not.toContain('id="lb-metric-unpublished"');
    });

    test('every row of the board is blank in those four columns, and the order is the read\'s', async () => {
        const html = await board('TEPA');
        const keys = Object.keys(playerMetricsFor('receiving', true, true));
        const names = fx.board.map((r: any) => r.receiver_player_name);
        const at = names.map((n: string) => html.indexOf(`<strong>${n}</strong>`));
        expect(at).toEqual([...at].sort((x: number, y: number) => x - y));
        for (const n of names) {
            const cells = row(html, n);
            expect(RATES.map((k) => cells[3 + keys.indexOf(k)].text)).toEqual(['', '', '', '']);
        }
    });

    // a row with no value for the sorted metric is dropped from the board, so sorting a season by a rate the producer
    // withheld for every row leaves no rows: the board says so, keyed on the rows read, not on a season list
    for (const [metric, title] of [['EPAplay', 'EPA/Tgt'], ['success', 'Rec SR%'], ['catchpct', 'Catch %'], ['yardsplay', 'Yards/Tgt']]) {
        test(`sorted by ${metric}, the empty board says no player has a published ${title}`, async () => {
            expect(playerMetricsFor('receiving')[metric].title).toBe(title);
            const html = await board(metric);
            expect(withoutRoot(html)).not.toContain('NaN');
            for (const r of fx.board) expect(html).not.toContain(`<strong>${r.receiver_player_name}</strong>`);
            expect(html).toContain(`<p class="text-muted" id="lb-metric-unpublished">No 2024 player has a published ${title}, so this board is empty. Sort by another column.</p>`);
        });
    }
});

describe('the team-season page, 2024 Oregon: the Receiving players panel and the leader line', () => {
    test('the panel prints no NaN: Tez Johnson\'s catch rate, yards/play, EPA/play and SR% are blank', async () => {
        const html = await teamPage(2024, '2483');
        expect(reads.calls.some((a) => a[1] === 'receiving' && String(a[2]) === '2483')).toBe(true);
        expect(withoutRoot(html)).not.toContain('NaN');
        expect(withoutRoot(html)).not.toContain('Infinity');
        const start = html.indexOf('id="receiving-players-panel"');
        expect(start).toBeGreaterThan(-1);
        const panel = html.slice(start);
        // Name, Catches, Targets, Catch Rate, Yds, TD, Fum, Yds/play, EPA/play, EPA, SR%
        const t = fx.team_2483[0];
        expect(t.receiver_player_name).toBe('Tez Johnson');
        expect(row(panel, 'Tez Johnson').map((c) => c.text)).toEqual(
            ['Tez Johnson', String(t.comp), String(t.targets), '', String(t.yards), String(t.passing_td), String(t.fumbles), '', '', roundNumber(t.TEPA, 2, 2), '']);
        for (const r of fx.team_2483) {
            const cells = row(panel, r.receiver_player_name).map((c) => c.text);
            expect([cells[3], cells[7], cells[8], cells[10]]).toEqual(['', '', '', '']);
        }
    });

    test('the leader line leaves the unpublished EPA/play out rather than printing 0.00', async () => {
        const html = await teamPage(2024, '2483');
        const t = fx.team_2483[0];
        const line = /<h5[^>]*>Tez Johnson<\/h5>\s*<p class="mx-2"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
        expect(line).toBeDefined();
        expect(line).not.toContain('EPA/Play');
        expect(line).toMatch(new RegExp(`^\\d+ \\w+, ${t.yards} yds, ${t.passing_td} TD$`));
    });

    test('the leader line\'s "Cat" is his catches (comp), not his targets (plays)', async () => {
        const html = await teamPage(2024, '2483');
        const t = fx.team_2483[0];
        expect([t.comp, t.plays]).toEqual([70, 76]);
        const line = /<h5[^>]*>Tez Johnson<\/h5>\s*<p class="mx-2"[^>]*>([^<]*)<\/p>/.exec(html)?.[1];
        expect(line).toBe(`${t.comp} Cat, ${t.yards} yds, ${t.passing_td} TD`);
    });
});

describe('the team-season page, 2026 Ohio State (every rate published): the player panels are byte for byte main\'s', () => {
    test('passing, rushing and receiving panels', async () => {
        for (const c of ['passing', 'rushing', 'receiving']) {
            expect(osu[c].length, c).toBeGreaterThan(0);
            expect(osu[c].every((r: any) => r.EPAplay !== null && r.success !== null), c).toBe(true);
        }
        const html = await teamPage(2026, '194');
        const start = html.indexOf('id="passing-players-panel"');
        const end = html.indexOf('id="back-to-top"');
        expect(start).toBeGreaterThan(-1);
        expect(end).toBeGreaterThan(start);
        // written by main's code (3ff223efc); Att has counted interceptions since (comppct_n)
        await expect(normalize(html.slice(start, end))).toMatchFileSnapshot('./__player_stat_nulls__/team-2026-194-player-panels.html');
    });
});

describe('Players to Watch (the game page), 2024 Oregon', () => {
    test('the receiver\'s line leaves the unpublished EPA/play out rather than printing 0.00', async () => {
        const { default: Card } = await import('../src/components/game/PlayersToWatch.astro');
        const team = { id: '2483', abbreviation: 'ORE', location: 'Oregon', displayName: 'Oregon Ducks' };
        const html = await container.renderToString(Card, {
            props: { homeTeam: team, awayTeam: { ...team, id: '0', abbreviation: 'X' }, metricYear: 2024 },
            locals: { league: 'cfb' } as any,
        });
        const line = /Receiving:<\/span>\s*<strong>[^<]*<\/strong>\s*<span class="text-muted d-block">([^<]*)<\/span>/.exec(html)?.[1];
        expect(line).toBeDefined();
        expect(line).not.toMatch(/EPA\/play|NaN/);
    });

    test('the receiver\'s "rec" is his catches (comp), not his targets (plays)', async () => {
        const { default: Card } = await import('../src/components/game/PlayersToWatch.astro');
        const team = { id: '2483', abbreviation: 'ORE', location: 'Oregon', displayName: 'Oregon Ducks' };
        const html = await container.renderToString(Card, {
            props: { homeTeam: team, awayTeam: { ...team, id: '0', abbreviation: 'X' }, metricYear: 2024 },
            locals: { league: 'cfb' } as any,
        });
        const m = /Receiving:<\/span>\s*<strong>([^<]*)<\/strong>\s*<span class="text-muted d-block">([^<]*)<\/span>/.exec(html)!;
        const r = fx.team_2483.find((x: any) => x.receiver_player_name === m[1]);
        expect(r.comp).not.toBe(r.plays);
        expect(m[2]).toBe(`${r.comp} rec, ${r.yards} yds`);
    });
});

describe('the player page\'s Career row: a rate a rolled-up season leaves unpublished is not rebuilt', () => {
    const seasons: SeasonRow[] = fx.player_4685472_seasons.data;
    const recv = seasons.filter((r) => r.category === 'receiving');

    test('McMillan\'s receiving career (2022-2024, every rate withheld): counts sum, the rates stay unset', () => {
        expect(recv.map((r) => r.season)).toEqual([2024, 2023, 2022]);
        const career = rollUpSeasons(recv)!;
        for (const k of ['plays', 'TEPA', 'yards', 'comp', 'targets', 'games']) {
            expect(career[k] as number, k).toBeCloseTo(recv.reduce((t, r) => t + Number(r[k]), 0), 6);
        }
        for (const k of RATES) {
            expect(career[k], k).toBeUndefined();
            expect(formatPlayerMetric('receiving', k, career[k]), k).toBe('—');
        }
        // the per-game rates the producer did publish for every season still roll up
        expect(career.EPAgame as number).toBeCloseTo(Number(career.TEPA) / Number(career.games), 10);
    });

    test('the rendered Career row reads "—" for them, not "0%" and a rebuilt catch rate', async () => {
        const { default: Table } = await import('../src/components/player/PlayerSeasonTable.astro');
        const html = await container.renderToString(Table, { props: { rows: seasons, season: null, espnId: '4685472' }, locals: { league: 'cfb' } as any });
        const careers = html.split('<strong>Career</strong>').slice(1).map((s) => [...s.split('</tr>')[0].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1].trim()));
        // passing (2024, 2022) and receiving (2022-2024) have two or more rows; rushing has one
        const keys = ['games', ...Object.keys(playerMetricsFor('receiving'))];
        const recvCareer = careers.find((c) => c.length === 1 + keys.length && c[1 + keys.indexOf('targets')] === String(recv.reduce((t, r) => t + Number(r.targets), 0)));
        expect(recvCareer).toBeDefined();
        for (const k of RATES) expect(recvCareer![1 + keys.indexOf(k)], k).toBe('—');
        expect(html).not.toMatch(/NaN|>0%</);
    });
});

describe('formatStat and formatPlayerMetric: one rule for a value', () => {
    // the expressions each surface printed with before this change, on complete 2026 rows
    const OLD_BOARD = (c: string, k: string, v: unknown) => {
        const [m, p, f] = SDV_PLAYER_METRIC_FORMATTING_VALUES[c][k] || [1, 2, 2];
        return roundNumber(parseFloat(v as string) * m, p, f) + (SDV_PLAYER_PERCENT_COLUMNS.includes(k) ? '%' : '');
    };
    test('a published value prints exactly as the leaderboard, the player page and the team panels printed it', () => {
        let n = 0;
        for (const c of ['passing', 'rushing', 'receiving']) {
            for (const r of osu[c]) {
                for (const k of ['games', ...Object.keys(playerMetricsFor(c, true))]) {
                    if (r[k] == null) continue;
                    expect(formatPlayerMetric(c, k, r[k], ''), `${c} ${k}`).toBe(OLD_BOARD(c, k, r[k]));
                    expect(formatPlayerMetric(c, k, r[k]), `${c} ${k}`).toBe(OLD_BOARD(c, k, r[k]));
                    n++;
                }
                // Team{Passing,Rushing,Receiving}Table's cells
                expect(formatStat(r.EPAplay, 2, 2)).toBe(roundNumber(parseFloat(r.EPAplay), 2, 2));
                expect(formatStat(r.TEPA, 2, 2)).toBe(roundNumber(parseFloat(r.TEPA), 2, 2));
                expect(formatStat(r.success, 2, 0, 100, '%')).toBe(`${roundNumber(parseFloat(r.success) * 100, 2, 0)}%`);
                const perPlay = c === 'passing' ? 'yardsdropback' : 'yardsplay';
                expect(formatStat(r[perPlay], 2, 2)).toBe(roundNumber(parseFloat(r[perPlay] || 0), 2, 2));
                if (c === 'receiving') expect(formatStat(r.catchpct, 2, 0, 100, '%')).toBe(`${roundNumber(parseFloat(r.catchpct || 0) * 100, 2, 0)}%`);
            }
        }
        expect(n).toBeGreaterThan(300);
    });

    test('null, "NA", undefined, an empty or malformed string and a non-finite number are blank', () => {
        for (const v of [null, 'NA', undefined, '', '12abc', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'Infinity']) {
            expect(formatStat(v, 2, 2), String(v)).toBe('');
            expect(formatStat(v, 2, 0, 100, '%'), String(v)).toBe('');
            expect(formatPlayerMetric('receiving', 'EPAplay', v), String(v)).toBe('—');
        }
        // finite, but roundNumber's x * 10 ** power10 overflows: blank, not "Infinity"
        expect([formatStat(1e308, 2, 2), formatStat(1e307, 2, 0, 100, '%'), formatPlayerMetric('receiving', 'TEPA', 1e308)]).toEqual(['', '', '—']);
        expect(formatStat(0, 2, 0, 100, '%')).toBe('0%');
        expect(formatStat(' 0.5 ', 2, 0, 100, '%')).toBe('50%');
    });
});
