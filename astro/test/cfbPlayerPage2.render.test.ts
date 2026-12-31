import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { nextStop, playerCareer, type CareerRows } from '../src/utils/cfbPlayerCareer';
import { similarGroup, similarSeasons, type SimilarRow } from '../src/utils/cfbSimilarSeasons';
import type { PlayerGameRow, SeasonRow } from '../src/utils/players';
import { axisTeam, runningValue } from '../src/utils/runningValue';
import { withoutRoot } from './helpers/astroRoot';

// 'cfb-player-careers', 'cfb-similar-seasons', 'cfb-running-value'. Real rows throughout (test/fixtures/README.md).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const json = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)).toString());
const careers = json('cfb-player-career.json') as Record<string, { usage: any[]; draft: any[]; seasonRows: SeasonRow[] }>;
const rowsOf = (id: string): CareerRows => ({ usage: careers[id].usage, draft: careers[id].draft[0] ?? null });
const career = (id: string, position: string) => playerCareer(rowsOf(id), careers[id].seasonRows, position)!;
const pack = json('cfb-similar-seasons.json') as Record<string, { columns: string[]; rows: unknown[][] }>;
const unpack = (k: string) => pack[k].rows.map((r) => Object.fromEntries(pack[k].columns.map((c, i) => [c, r[i]]))) as SimilarRow[];
const smith = json('player-cfb-4433971-2024.json');

const feed: { calls: { table: string; query: Record<string, string> }[]; fail: boolean; empty: boolean } = { calls: [], fail: false, empty: false };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => careers['4426338'].seasonRows,
    retrievePlayerGames: async () => smith.games.data,
    retrievePlayerSplits: async () => [],
    retrievePlayerGamePercentiles: async () => ({}),
    retrievePlayerSplitPercentiles: async () => ({}),
    retrieveTeamSummaries: async () => [],
    retrieveRankedRows: async () => [],
    retrievePlayerPassPlays: async () => null,
    retrievePlayerUsage: async () => [],
    retrieveRowsFrom: async (_s: unknown, table: string, query: Record<string, string>) => {
        feed.calls.push({ table, query });
        if (feed.fail) throw new Error('down');
        if (feed.empty) return [];
        if (table === 'passing') return unpack('passing');
        if (table === 'players') return careers['4426338'].draft;
        return query.position_group === 'QB' ? unpack('qbRushing') : careers['4426338'].usage;
    },
}));
vi.mock('../src/utils/liveQa', async (orig) => ({
    ...(await orig<typeof import('../src/utils/liveQa')>()),
    livePlayerGames: async (games: unknown[]) => ({ live: {}, games }),
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.calls = []; feed.fail = false; feed.empty = false; });
const ON = { 'cfb-player-careers': true, 'cfb-similar-seasons': true, 'cfb-running-value': true };

async function page(season: number | null, flagOverrides: Record<string, boolean>, locals: Record<string, unknown> = {}, position = 'QB') {
    const { loadPlayerSections } = await import('../src/routes/player');
    const { default: Page } = await import('../src/components/player/PlayerPage.astro');
    const player = { ...smith.identity, espn_id: 4426338, display_name: 'Bo Nix', full_name: 'Bo Nix', position, team_id: 2483 };
    const { sections } = await loadPlayerSections(player, season, 'cfb', { flagOverrides });
    const html = await container.renderToString(Page, { props: { player, season, sections } as any, locals: { league: 'cfb', flagOverrides, ...locals } as any,
        request: new Request(`https://gameonpaper.com/players/4426338${season ? `?season=${season}` : ''}`) });
    return withoutRoot(html);
}
const text = (html: string, id: string) => html.split(`id="${id}"`)[1]?.replace(/^[^>]*>/, '').split('</p>')[0].replace(/\s+/g, ' ').trim();

test('Bo Nix’s 2023 full roster position selects the same preview panels as QB', async () => {
    // Dec 24 SDV replay of the 2023 passing, usage_players and team_summaries projections.
    const score = vi.spyOn(await import('../src/resources/playerScores'), 'retrievePlayerScore').mockResolvedValue({
        position: 'QB', line: 0.5610151847378516, spread: 4.995829855047983, average: 0.08884788257890958,
        rank: 2, count: 236, player: { id: '4426338', name: 'Bo Nix', teamId: 2483, position: 'QB', plays: 496,
            epa: 234.3048394843936, value: 14.576415263155571, error: 2.811120772930256, power: true, score: 100, band: 11.253869144842028 },
    });
    const flags = { ...ON, 'cfb-player-scores': true, 'gop-plus': false };
    const full = await page(2023, flags, {}, 'Quarterback');
    const short = await page(2023, flags);
    for (const name of ['cfb-similar-seasons', 'cfb-player-scores']) {
        expect(full).toContain(`data-flag="${name}"`);
        expect(short).toContain(`data-flag="${name}"`);
    }
    for (const html of [full, short]) {
        const table = html.split('id="similar-seasons"')[1].split('</table>')[0];
        expect(table.match(/<tr/g)).toHaveLength(12);
        expect(table).toContain('C.J. Stroud');
    }
    expect(score).toHaveBeenCalledWith('QB', '4426338', 2023);
    expect(full).toContain('Quarterback');
    const hidden = await page(2023, { 'cfb-player-scores': false, 'cfb-similar-seasons': false }, {}, 'Quarterback');
    expect(hidden).not.toMatch(/data-flag="cfb-(similar-seasons|player-scores)"/);
    expect(score).toHaveBeenCalledTimes(2);
    score.mockRestore();
});

describe('careers', () => {
    test('a transfer quarterback: five seasons, one move, and the draft', () => {
        const c = career('4426338', 'QB');
        expect(c.seasons.map((s) => [s.season, s.teamId, s.moved])).toEqual([[2019, '2', false], [2020, '2', false], [2021, '2', false], [2022, '2483', true], [2023, '2483', false]]);
        expect(c.schools).toBe(2);
        expect(c.next).toBe('Drafted in the 1st round of the 2024 NFL Draft, 12th overall, by DEN.');
        expect(c.seasons.at(-1)!.values.dropbacks).toBe(447);
    });
    test('a partial draft record is not evidence of an undrafted player', () => {
        const draft = rowsOf('4426338').draft!;
        for (const change of [{ draft_pick: null }, { draft_round: -1 }, { draft_pick: 12.5 }, { draft_year: null }]) {
            expect(nextStop({ ...draft, ...change })).toBeNull();
        }
    });
    test('invalid school or season keys cannot add a transfer', () => {
        const rows = rowsOf('4426338'), passing = careers['4426338'].seasonRows;
        const expected = playerCareer(rows, passing, 'QB');
        const usage = [...rows.usage, { ...rows.usage[0], season: 2024, pos_team_id: '' }, { ...rows.usage[0], season: NaN }];
        expect(playerCareer({ ...rows, usage }, [...passing, { ...passing[0], season: 2024, team_id: 0 }], 'QB')).toEqual(expected);
    });
    test('a transfer cannot combine passing and rushing from different schools', () => {
        const rows = structuredClone(rowsOf('4426338'));
        rows.usage[0].pos_team_id = rows.usage.at(-1)!.pos_team_id;
        const season = playerCareer(rows, careers['4426338'].seasonRows, 'QB')!.seasons[0];
        expect(season).toMatchObject({ teamId: '2', games: 12, values: { dropbacks: 370, rushes: null, epa: null } });
    });
    test('unknown rush EPA leaves combined EPA blank, zero carries preserves passing EPA', () => {
        const rows = structuredClone(rowsOf('4426338')), passing = careers['4426338'].seasonRows;
        rows.usage[0].rush_epa = null;
        const first = () => playerCareer(rows, passing, 'QB')!.seasons[0].values;
        expect(first().epa).toBeNull();
        rows.usage[0].rushes = 0;
        expect(first().epa).toBe(passing[0].TEPA);
    });
    test('a malformed game count cannot change dropbacks per game', () => {
        const rows = structuredClone(rowsOf('4426338'));
        rows.usage[0].games = 13.5;
        const first = playerCareer(rows, careers['4426338'].seasonRows, 'QB')!.seasons[0];
        expect(first.games).toBe(12);
        expect(first.values.dropbacksGame).toBeCloseTo(370 / 12);
    });
    test('three schools and no draft row', () => {
        const c = career('5044387', 'QB');
        expect(c.schools).toBe(3);
        expect(c.next).toBeNull();
    });
    test('a receiver has no EPA per target in the seasons that undercount targets', () => {
        const c = career('4366031', 'WR');
        for (const s of c.seasons.filter((x) => [2021, 2022, 2023, 2024].includes(x.season))) {
            expect(s.thinTargets).toBe(true);
            expect(s.values.epaTarget ?? null).toBeNull();
        }
    });
    test('no rows is no panel, and an undrafted player is said to be one', () => {
        expect(playerCareer({ usage: [], draft: null }, [], 'QB')).toBeNull();
        expect(nextStop({ espn_id: '1', draft_year: null, draft_round: null, draft_pick: null, draft_team: null, rookie_season: 2025 } as any)).toMatch(/^Undrafted\./);
    });
});

describe('similar seasons', () => {
    // the same matches from an independent polars run over the same rows (Ashton Jeanty 2024 against the 2023-24 backs)
    test('agrees with the polars reference', () => {
        const s = similarSeasons(unpack('rb'), 'RB', '4890973', 2024)!;
        expect(s.pool).toBe(443);
        expect(s.matches.slice(0, 4).map((m) => [m.name, m.season, m.match])).toEqual([['Kaleb Johnson', 2024, 47], ['RJ Harvey', 2024, 42], ['Tre Stewart', 2024, 27], ['Cam Skattebo', 2024, 25]]);
        expect(s.matches).toHaveLength(10);
        expect(s.own.values.ru).toBeCloseTo(371 / 14, 2);
    });
    test('never his own other seasons, never a season under the floor', () => {
        const s = similarSeasons(unpack('rb'), 'RB', '4890973', 2023)!;
        expect(s.matches.some((m) => m.id === '4890973')).toBe(false);
        expect(similarSeasons(unpack('rb'), 'RB', '999', 2024)).toBeNull();
        expect(similarSeasons(unpack('rb').slice(0, 20), 'RB', String(unpack('rb')[0].player_id), Number(unpack('rb')[0].season))).toBeNull();
    });
    test('positions', () => { expect([similarGroup('FB'), similarGroup('WR'), similarGroup('LB'), similarGroup(null)]).toEqual(['RB', 'WR', null, null]); });
});

describe('running value', () => {
    const games = smith.games.data as PlayerGameRow[];
    test('ends on the season total, in date order', () => {
        const r = runningValue(games)!;
        const played = games.filter((g) => g.epa != null && Number(g.plays) > 0);
        expect(r.points).toHaveLength(played.length);
        expect(r.points.at(-1)!.total).toBeCloseTo(played.reduce((s, g) => s + Number(g.epa), 0), 6);
        expect(r.points.every((p, i) => i === 0 || p.x > r.points[i - 1].x)).toBe(true);
        expect(r.ticks.length).toBeGreaterThanOrEqual(3);
        expect(runningValue(games.slice(0, 1))).toBeNull();
        expect(['UNC', 'Holy Cross', 'Southeast Missouri State'].map(axisTeam)).toEqual(['UNC', 'Holy Cross', 'Southeast…']);
    });
});

describe('the page', () => {
    test('off: no read and no panel', async () => {
        const html = await page(2023, { 'cfb-player-careers': false, 'cfb-similar-seasons': false, 'cfb-running-value': false, 'cfb-player-war': false }) + await page(null, { 'cfb-player-careers': false });
        expect(html).not.toMatch(/id="(similar-seasons|running-value|player-career)"/);
        expect(feed.calls).toEqual([]);
    });
    test('the career view without Plus once it opened: the card, and no season line', async () => {
        const html = await page(null, { ...ON, 'gop-plus': true });
        expect(html).toContain('id="player-career-plus"');
        expect(html).not.toContain('player-career-next');
        expect(html).not.toContain('12th overall');
    });
    test('the career view', async () => {
        const html = await page(null, ON);
        expect(html).toContain('id="player-career"');
        expect(text(html, 'player-career-next')).toBe('Played for 2 schools. Drafted in the 1st round of the 2024 NFL Draft, 12th overall, by DEN.');
        expect(html).not.toContain('id="similar-seasons"');
        expect(html).not.toMatch(/NaN|undefined|Infinity/);
    });
    test('a season view, whole while Plus is not launched', async () => {
        const html = await page(2023, { ...ON, 'gop-plus': false });
        const table = html.split('id="similar-seasons"')[1].split('</table>')[0];
        expect(table.match(/<tr/g)).toHaveLength(12);
        expect(table).toContain('C.J. Stroud');
        expect(text(html, 'running-value-summary')).toMatch(/EPA over \d+ games\. Best: \+/);
        expect(html).not.toContain('similar-seasons-plus');
    });
    test('without Plus: three matches, no line, and nothing of the rest in the HTML', async () => {
        const whole = await page(2023, { ...ON, 'gop-plus': false });
        const html = await page(2023, { ...ON, 'gop-plus': true });
        const names = (h: string) => [...h.split('id="similar-seasons"')[1].split('</table>')[0].matchAll(/href="\/players\/(\d+)\?season=(\d+)"/g)].map((m) => `${m[1]}?season=${m[2]}`);
        expect(names(whole)).toHaveLength(10);
        expect(names(html)).toEqual(names(whole).slice(0, 3));
        for (const n of names(whole).slice(3)) expect(html).not.toContain(n);
        expect(html).toContain('id="similar-seasons-plus"');
        expect(html).toContain('id="running-value-plus"');
        expect(html).not.toContain('running-value-summary');
    });
    test('a failed read says so; a season outside the pool says why', async () => {
        feed.fail = true;
        expect(await page(2023, ON)).toContain('id="similar-seasons-unavailable"');
        expect(await page(null, ON)).toContain('id="player-career-unavailable"');
        feed.fail = false; feed.empty = true;
        expect(text(await page(2023, ON), 'similar-seasons-empty')).toContain('it takes 100 dropbacks');
    });
});
