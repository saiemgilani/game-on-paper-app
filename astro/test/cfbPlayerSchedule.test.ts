import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { adjustedLine, adjustedSubjects, facedSentence, type AdjustedCategory, type AdvGameRow, type DefenseRow } from '../src/utils/cfbPlayerSchedule';
import type { PlayerGameRow, SeasonRow } from '../src/utils/players';
import { withoutRoot } from './helpers/astroRoot';

// 'cfb-player-schedule-adjustment' (ACC-2026-0300) on real rows; the expected numbers are the Python scoring tool's own (test/fixtures/README.md)
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Packed = { columns: string[]; rows: unknown[][] };
interface Case { category: AdjustedCategory; season: number; team_id: number; name: string; rows: Packed; games: Packed; expected: { games: number; plays: number; raw: number; faced: number } }
const json = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)).toString());
const pack = json('cfb-player-schedule.json') as Record<'mccord' | 'nix' | 'jeanty', Case> & { defenses: Record<string, Packed> };
const unpack = <T,>(p: Packed) => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]]))) as T[];
const smith = json('player-cfb-4433971-2024.json');
const parts = (k: 'mccord' | 'nix' | 'jeanty') => {
    const c = pack[k];
    return { subject: { category: c.category, teamId: String(c.team_id), name: c.name }, rows: unpack<AdvGameRow>(c.rows), games: unpack<PlayerGameRow>(c.games), defenses: unpack<DefenseRow>(pack.defenses[c.season]), expected: c.expected };
};

describe('the adjusted line', () => {
    test.each(['mccord', 'nix', 'jeanty'] as const)('%s: agrees with the tool that scored it', (k) => {
        const { subject, rows, games, defenses, expected } = parts(k);
        const line = adjustedLine(subject, rows, games, defenses)!;
        expect([line.games, line.plays]).toEqual([expected.games, expected.plays]);
        expect(line.raw).toBeCloseTo(expected.raw, 9);
        expect(line.faced).toBeCloseTo(expected.faced, 9);
        expect(line.adjusted).toBeCloseTo(expected.raw - expected.faced, 9);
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
        expect(facedSentence(line('nix'))).toBe('Against the pass, the defenses he faced allowed 0.02 EPA a play more than the average FBS defense, so his number drops by that much.');
        expect(facedSentence(line('mccord'))).toBe('Against the pass, the defenses he faced allowed 0.01 EPA a play less than the average FBS defense, so his number rises by that much.');
        expect(facedSentence({ ...line('nix'), faced: 0.004 })).toBe('Against the pass, the defenses he faced were about average.');
    });
});

describe('what is asked for', () => {
    const rows = smith.seasons.data as SeasonRow[];
    test("a passer's runs are left out, and so is a season under half the floor", () => {
        expect(rows.some((r) => r.category === 'rushing' && Number(r.season) === 2024)).toBe(true);
        expect(adjustedSubjects(rows, 2024)).toEqual([{ category: 'passing', teamId: '183', name: 'Kyle McCord' }]);
        const back = rows.filter((r) => r.category === 'rushing' && Number(r.season) === 2024).map((r) => ({ ...r, plays: 25 }));
        expect(adjustedSubjects(back, 2024).map((s) => s.category)).toEqual(['rushing']);
        expect(adjustedSubjects(back.map((r) => ({ ...r, plays: 24 })), 2024)).toEqual([]);
        expect(adjustedSubjects(rows, 2009)).toEqual([]);
    });
});

const feed: { calls: { table: string; query: Record<string, string> }[]; fail: boolean; empty: boolean } = { calls: [], fail: false, empty: false };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => smith.seasons.data,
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
        return unpack(table === 'adjusted_breakdowns' ? pack.defenses['2024'] : pack.mccord.rows);
    },
}));
vi.mock('../src/utils/liveQa', async (orig) => ({
    ...(await orig<typeof import('../src/utils/liveQa')>()),
    livePlayerGames: async (games: unknown[]) => ({ live: {}, games }),
}));

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => { feed.calls = []; feed.fail = false; feed.empty = false; });
    async function page(season: number | null, on: boolean) {
        const { loadPlayerSections } = await import('../src/routes/player');
        const { default: Page } = await import('../src/components/player/PlayerPage.astro');
        const flagOverrides = { 'cfb-player-schedule-adjustment': on };
        const { sections } = await loadPlayerSections(smith.identity, season, 'cfb', { flagOverrides } as any);
        return withoutRoot(await container.renderToString(Page, { props: { player: smith.identity, season, sections } as any, locals: { league: 'cfb', flagOverrides } as any,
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
        expect(html).toContain('allowed 0.01 EPA a play less than the average FBS defense');
        expect(html.split('id="player-schedule"')[1].split('id="player-schedule-note"')[1].split('</p>')[0]).toContain('dropbacks');
        expect(feed.calls.map((c) => [c.table, c.query.season, c.query.pos_team_id]).toSorted()).toEqual([['adjusted_breakdowns', '2024', undefined], ['adv_passing', '2024', '183']]);
    });
    test('a failed read says so; no rows is no panel', async () => {
        feed.fail = true;
        expect(await page(2024, true)).toContain('id="player-schedule-unavailable"');
        feed.fail = false; feed.empty = true;
        expect(await page(2024, true)).not.toContain('id="player-schedule"');
    });
});
