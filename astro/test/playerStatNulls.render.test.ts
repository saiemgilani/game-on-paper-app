import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { formatStat, roundNumber } from '../src/utils/misc';
import { playerMetricsFor } from '../src/utils/constants';

// The producer leaves EPAplay, success, catchpct and yardsplay null on purpose for every receiver in a season where more
// than 30% of incompletions name no receiver at ESPN (2004-2011, 2021-2024): the rates would read high. The site renders
// blank on null, with no season list of its own. Those cells printed "NaN" / "NaN%" on the receiving board and in the team-season page's Receiving
// players panel (and the panel's catch rate and yards/play, and the page's leader line, a 0 the producer never
// published). The rows are the Data API's own (fixtures/cfb-receiving-2024-nulls.json).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const fx = JSON.parse(readFileSync(new URL('./fixtures/cfb-receiving-2024-nulls.json', import.meta.url)).toString());

const reads = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // (season, category, team_id, ...): the board reads no team, the team page reads its own
    retrievePlayerSummaries: async (...a: unknown[]) => {
        reads.calls.push(a);
        if (a[1] !== 'receiving') return [];
        return a[2] == null ? fx.board : String(a[2]) === '2483' ? fx.team_2483 : [];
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
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Oregon', name: 'Ducks', abbreviation: 'ORE', color: '154733', alternateColor: 'fee123' }),
}));
beforeEach(() => { reads.calls = []; });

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

describe('the receiving board, 2024: an unpublished value is a blank, unshaded cell', () => {
    async function board() {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        return container.renderToString(Page, {
            props: { season: 2024, category: 'receiving', metric: 'TEPA' },
            request: new Request('https://gameonpaper.com/year/2024/players/receiving'),
            locals: { league: 'cfb' } as any,
        });
    }

    test('Tetairoa McMillan\'s EPA/play, success rate, catch rate and yards/play are blank, not NaN', async () => {
        const html = await board();
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('Infinity');
        // leaf cells: Rk, the phones' copy of the sorted EPA, Games, then the board's columns in order
        const cells = row(html, 'Tetairoa McMillan');
        const keys = Object.keys(playerMetricsFor('receiving', true));
        expect(cells).toHaveLength(3 + keys.length);
        const at = (k: string) => cells[3 + keys.indexOf(k)];
        for (const k of ['EPAplay', 'success', 'catchpct', 'yardsplay']) {
            expect(keys).toContain(k);
            expect(at(k).text, k).toBe('');
            expect(at(k).cls, k).not.toMatch(/hulk-bg-level-/);
        }
        // the published ones print and shade as before: TEPA 120.10, the FBS leader
        expect(cells[0].text).toBe('1');
        expect(at('TEPA').text).toBe('120.10');
        expect(at('TEPA').cls).toContain('hulk-bg-level-9');
        expect(cells[1].text).toBe('120.10');
        expect(at('yards').text).toBe('1308');
    });

    test('every row of the board is blank in those four columns, and the order is the read\'s', async () => {
        const html = await board();
        const keys = Object.keys(playerMetricsFor('receiving', true));
        const names = fx.board.map((r: any) => r.receiver_player_name);
        expect(names.map((n: string) => html.indexOf(`<strong>${n}</strong>`))).toEqual(names.map((n: string) => html.indexOf(`<strong>${n}</strong>`)).toSorted((x: number, y: number) => x - y));
        for (const n of names) {
            const cells = row(html, n);
            expect(['EPAplay', 'success', 'catchpct', 'yardsplay'].map((k) => cells[3 + keys.indexOf(k)].text)).toEqual(['', '', '', '']);
        }
    });
});

describe('the team-season page, 2024 Oregon: the Receiving players panel and the leader line', () => {
    async function page() {
        const { default: Page } = await import('../src/pages/year/[year]/team/[id].astro');
        return container.renderToString(Page, {
            params: { year: '2024', id: '2483' },
            request: new Request('https://gameonpaper.com/year/2024/team/2483'),
            locals: { league: 'cfb' } as any,
        });
    }

    test('the panel prints no NaN: Tez Johnson\'s catch rate, yards/play, EPA/play and SR% are blank', async () => {
        const html = await page();
        expect(reads.calls.some((a) => a[1] === 'receiving' && String(a[2]) === '2483')).toBe(true);
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('Infinity');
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
        const html = await page();
        const t = fx.team_2483[0];
        expect(html).toContain(`${t.plays} Cat, ${t.yards} yds, ${t.passing_td} TD`);
        expect(html).not.toContain(' EPA/Play, 76 Cat');
    });
});

describe('formatStat', () => {
    test('a finite value prints exactly as roundNumber(parseFloat(v) * multiplier) did', () => {
        for (const r of [...fx.board, ...fx.team_2483]) {
            for (const [k, m, p, f] of [['TEPA', 1, 2, 2], ['EPAgame', 1, 2, 2], ['yardsgame', 1, 2, 1], ['playsgame', 1, 2, 1], ['comp_pct', 100, 2, 0]] as const) {
                if (r[k] == null) continue;
                expect(formatStat(r[k], p, f, m)).toBe(roundNumber(parseFloat(r[k]) * m, p, f));
                expect(formatStat(String(r[k]), p, f, m, '%')).toBe(roundNumber(parseFloat(r[k]) * m, p, f) + '%');
            }
        }
        expect(formatStat(0, 2, 0, 100, '%')).toBe('0%');
        expect(formatStat(-0.001, 2, 2)).toBe('0.00');
    });

    test('null, "NA", undefined, an empty string and a non-finite number are blank', () => {
        for (const v of [null, 'NA', undefined, '', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 'Infinity']) {
            expect(formatStat(v, 2, 2), String(v)).toBe('');
            expect(formatStat(v, 2, 0, 100, '%'), String(v)).toBe('');
        }
    });
});
