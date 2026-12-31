import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { adjustedLine, adjustedSubjects, facedSentence, RECEIVING_NOTE, wellNamedGames, type AdjustedCategory, type AdvGameRow, type DefenseRow } from '../src/utils/cfbPlayerSchedule';
import type { PlayerGameRow, SeasonRow } from '../src/utils/players';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN } from './helpers/plusLock';

// 'cfb-player-schedule-adjustment' (ACC-2026-0300) on real rows; the expected numbers are the Python scoring tool's own (test/fixtures/README.md)
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Packed = { columns: string[]; rows: unknown[][] };
interface Case { category: AdjustedCategory; season: number; team_id: number; name: string; rows: Packed; games: Packed; passing?: Packed; expected: { games: number; plays: number; raw: number; faced: number } }
type Who = 'mccord' | 'nix' | 'jeanty' | 'smith';
const json = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)).toString());
const pack = json('cfb-player-schedule.json') as Record<Who, Case> & { defenses: Record<string, Packed> };
const unpack = <T,>(p: Packed) => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]]))) as T[];
const mccordPage = json('player-cfb-4433971-2024.json');
const parts = (k: Who) => {
    const c = pack[k];
    const rows = unpack<AdvGameRow>(c.rows);
    return { only: c.passing && wellNamedGames(rows, unpack<AdvGameRow>(c.passing)), subject: { category: c.category, teamId: String(c.team_id), name: c.name }, rows, games: unpack<PlayerGameRow>(c.games), defenses: unpack<DefenseRow>(pack.defenses[c.season]), expected: c.expected };
};

describe('the adjusted line', () => {
    test.each(['mccord', 'nix', 'jeanty', 'smith'] as const)('%s: agrees with the tool that scored it', (k) => {
        const { subject, rows, games, defenses, expected, only } = parts(k);
        const line = adjustedLine(subject, rows, games, defenses, only)!;
        expect([line.games, line.plays]).toEqual([expected.games, expected.plays]);
        expect(line.raw).toBeCloseTo(expected.raw, 9);
        expect(line.faced).toBeCloseTo(expected.faced, 9);
        expect(line.adjusted).toBeCloseTo(expected.raw - expected.faced, 9);
    });
    test('a repeated defense has one vote and a disputed rate blocks only its category', () => {
        const { subject, rows, games, defenses } = parts('mccord');
        const first = defenses.find(d => d.epa_pass_def_shrunk != null)!;
        const line = adjustedLine(subject, rows, games, defenses);
        expect(adjustedLine(subject, rows, games, [...defenses, first])).toEqual(line);
        expect(adjustedLine(subject, rows, games, [...defenses, { ...first, epa_pass_def_shrunk: first.epa_pass_def_shrunk! + 1 }])).toBeNull();
        expect(adjustedLine(subject, rows, games, [...defenses, { ...first, epa_rush_def_shrunk: null }])).toEqual(line);
    });

    test('a disputed or self opponent excludes only that game in either read order', () => {
        const { subject, rows, games, defenses } = parts('jeanty');
        const other = { ...games[0], opponent_id: games[1].opponent_id };
        const rest = adjustedLine(subject, rows, games.slice(1), defenses);
        expect(rest?.games).toBe(12);
        for (const list of [[...games, other], [other, ...games], [{ ...games[0], opponent_id: subject.teamId }, ...games.slice(1)]]) {
            expect(adjustedLine(subject, rows, list, defenses)).toEqual(rest);
        }
    });

    test('malformed attempts or sacks cannot change the dropback denominator', () => {
        const { subject, rows, games, defenses } = parts('mccord');
        const rest = adjustedLine(subject, rows.slice(1), games, defenses);
        expect(rest?.plays).toBe(516);
        const withSacks = (Sck: number | null) => adjustedLine(subject, [{ ...rows[0], Sck }, ...rows.slice(1)], games, defenses);
        expect(withSacks(null)).toMatchObject({ games: 12, plays: 556 });
        expect(withSacks(null)).toEqual(withSacks(0));
        const changes: AdvGameRow[] = [{ Sck: -1 }, { Sck: 0.5 }, { Att: 40.5 }, { Att: ' ' }];
        for (const change of changes) {
            expect(adjustedLine(subject, [{ ...rows[0], ...change }, ...rows.slice(1)], games, defenses)).toEqual(rest);
        }
    });

    test('blank receiver labels and more named targets than attempts cannot qualify a game', () => {
        const { rows, only } = parts('smith');
        const passing = unpack<AdvGameRow>(pack.smith.passing!);
        expect(wellNamedGames(rows.map(r => ({ ...r, receiver_player_name: r.receiver_player_name ?? ' ' })), passing)).toEqual(only);
        const id = '401628545';
        expect(only!.has(id)).toBe(true);
        const game = rows.filter(r => String(r.game_id) === id);
        expect(wellNamedGames([...rows, ...game], passing).has(id)).toBe(false);
        const missing = passing.map(r => String(r.game_id) === id ? { ...r, Att: null } : r);
        expect(wellNamedGames(rows, missing).has(id)).toBe(false);
    });

    test('receiving counts only the games that name their receivers', () => {
        const { subject, rows, games, defenses, only } = parts('smith');
        expect([only!.size, new Set(rows.map((r) => r.game_id)).size]).toEqual([10, 14]);
        expect(adjustedLine(subject, rows, games, defenses)!.games).toBeGreaterThan(10);
        expect(wellNamedGames(rows, [])).toEqual(new Set());
    });
    test('under the floor, a name twice in a game, or no defenses: no line', () => {
        const { subject, rows, games, defenses } = parts('nix');
        const his = rows.filter((r) => r.passer_player_name === 'Bo Nix');
        expect(adjustedLine(subject, his.slice(0, 2), games, defenses)).toBeNull();
        expect(adjustedLine(subject, [...rows, his.at(-1)!], games, defenses)).toBeNull();
        expect(adjustedLine(subject, rows, games, [])).toBeNull();
    });
    test('the sentence says which way his number moves', () => {
        const line = (k: 'mccord' | 'nix') => { const p = parts(k); return adjustedLine(p.subject, p.rows, p.games, p.defenses)!; };
        expect(facedSentence(line('nix'))).toBe('The pass defenses he faced allowed 0.02 more EPA/Play than the FBS average, so his number drops.');
        expect(facedSentence(line('mccord'))).toBe('The pass defenses he faced allowed 0.01 less EPA/Play than the FBS average, so his number rises.');
        expect(facedSentence({ ...line('nix'), faced: 0.004 })).toBe('The pass defenses he faced were about average.');
    });
});

describe('what is asked for', () => {
    const rows = mccordPage.seasons.data as SeasonRow[];
    test("a passer's runs are left out, and so is a season under half the floor", () => {
        expect(rows.some((r) => r.category === 'rushing' && Number(r.season) === 2024)).toBe(true);
        expect(adjustedSubjects(rows, 2024)).toEqual([{ category: 'passing', teamId: '183', name: 'Kyle McCord' }]);
        const back = rows.filter((r) => r.category === 'rushing' && Number(r.season) === 2024).map((r) => ({ ...r, plays: 25 }));
        expect(adjustedSubjects(back, 2024).map((s) => s.category)).toEqual(['rushing']);
        expect(adjustedSubjects(back.map((r) => ({ ...r, plays: 24 })), 2024)).toEqual([]);
        expect(adjustedSubjects(rows, 2009)).toEqual([]);
    });
});

const feed: { who: 'mccord' | 'smith'; calls: { table: string; query: Record<string, string> }[]; fail: boolean; empty: boolean } = { who: 'mccord', calls: [], fail: false, empty: false };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => mccordPage.seasons.data,
    retrievePlayerGames: async () => mccordPage.games.data,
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
        if (table === 'adjusted_breakdowns') return unpack(pack.defenses['2024']);
        return unpack(feed.who === 'smith' && table === 'adv_passing' ? pack.smith.passing! : pack[feed.who].rows);
    },
}));
vi.mock('../src/utils/liveQa', async (orig) => ({
    ...(await orig<typeof import('../src/utils/liveQa')>()),
    livePlayerGames: async (games: unknown[]) => ({ live: {}, games }),
}));

describe('a receiver', () => {
    test("reads his school's receiving and passing rows, and the panel says what the number is not", async () => {
        const { retrieveScheduleAdjustment } = await import('../src/resources/cfbPlayerSchedule');
        const { default: Panel } = await import('../src/components/player/CfbPlayerSchedule.astro');
        const { games, expected } = parts('smith');
        feed.calls = []; feed.who = 'smith';
        const season = [{ category: 'receiving', season: 2024, team_id: 194, receiver_player_name: 'Jeremiah Smith', plays: 113 }] as unknown as SeasonRow[];
        const lines = await retrieveScheduleAdjustment(season, games, 2024);
        feed.who = 'mccord';
        expect(lines).toHaveLength(1);
        expect(lines![0]).toMatchObject({ category: 'receiving', games: expected.games, plays: expected.plays });
        expect(feed.calls.map((c) => c.table).toSorted()).toEqual(['adjusted_breakdowns', 'adv_passing', 'adv_receiving']);
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const html = await container.renderToString(Panel, { props: { season: 2024, lines, unavailable: '' }, locals: { league: 'cfb' } as any });
        expect(html).toContain('Plays are targets from the box score');
        expect(html).toContain(RECEIVING_NOTE);
        expect(html).toContain('The pass defenses he faced allowed 0.05 less EPA/Play than the FBS average, so his number rises.');
    });
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => { feed.calls = []; feed.fail = false; feed.empty = false; });
    async function page(season: number | null, on: boolean) {
        const { loadPlayerSections } = await import('../src/routes/player');
        const { default: Page } = await import('../src/components/player/PlayerPage.astro');
        const flagOverrides = { 'cfb-player-schedule-adjustment': on };
        const { sections } = await loadPlayerSections(mccordPage.identity, season, 'cfb', { flagOverrides } as any);
        return withoutRoot(await container.renderToString(Page, { props: { player: mccordPage.identity, season, sections } as any, locals: { league: 'cfb', flagOverrides } as any,
            request: new Request(`https://gameonpaper.com/players/4433971${season ? `?season=${season}` : ''}`) }));
    }
    test('off, or the career view: no read and no panel', async () => {
        for (const html of [await page(2024, false), await page(null, true)]) expect(html).not.toContain('id="player-schedule"');
        expect(feed.calls).toEqual([]);
    });
    test('on: the numbers, the sentence, and the two reads', async () => {
        const html = await page(2024, true);
        const table = html.split('id="player-schedule-table"')[1].split('</table>')[0];
        const cells = [...table.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
        expect(cells).toEqual(['12', '557', '+0.30', '-0.01', '+0.31']);
        expect(html).toContain('allowed 0.01 less EPA/Play than the FBS average');
        expect(html.split('id="player-schedule"')[1].split('id="player-schedule-note"')[1].split('</p>')[0]).toContain('dropbacks');
        expect(html).not.toContain(RECEIVING_NOTE);
        expect(feed.calls.map((c) => [c.table, c.query.season, c.query.pos_team_id]).toSorted()).toEqual([['adjusted_breakdowns', '2024', undefined], ['adv_passing', '2024', '183']]);
    });
    test('a failed read says so; no rows is no panel', async () => {
        feed.fail = true;
        expect(await page(2024, true)).toContain('id="player-schedule-unavailable"');
        feed.fail = false; feed.empty = true;
        expect(await page(2024, true)).not.toContain('id="player-schedule"');
    });
});

test('once Plus opened, the adjusted number is free and the rest of the panel is held back', async () => {
    feed.who = 'mccord'; feed.fail = false; feed.empty = false;
    const { loadPlayerSections } = await import('../src/routes/player');
    const { default: Panel } = await import('../src/components/player/CfbPlayerSchedule.astro');
    const { sections } = await loadPlayerSections(mccordPage.identity, 2024, 'cfb', { flagOverrides: { 'cfb-player-schedule-adjustment': true } } as any) as any;
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const draw = (locals: object) => container.renderToString(Panel, { props: { season: 2024, lines: sections.schedule, unavailable: '' }, locals: { league: 'cfb', ...locals } as any });
    const [whole, free] = [await draw({}), await draw(PLUS_OPEN)];
    expect(whole).toContain('allowed 0.01 less EPA/Play than the FBS average');
    expect(whole).not.toContain('id="player-schedule-plus"');
    expect(free).toContain('id="player-schedule-plus"');
    const cells = [...free.split('<tbody')[1].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    expect(cells).toEqual(['+0.31']);
    expect(free).not.toMatch(/allowed 0\.01|\+0\.30|557/);
});
