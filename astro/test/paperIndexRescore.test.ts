import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { ProcessedGame } from '../src/resources/footballGame';
import { PAPER_INDEX_IMPORTANCE, PAPER_INDEX_WEIGHTS, currentPaperIndex } from '../src/utils/paperIndex';
import { loadGzJson } from './helpers/tables';

type PaperIndex = NonNullable<ProcessedGame['paperIndex']>;
interface RealGame { season: number; game_id: number; home_id: number; saved: PaperIndex; today: PaperIndex; published: number }
const games: RealGame[] = JSON.parse(readFileSync(new URL('./fixtures/paper-index-refit.json', import.meta.url), 'utf8'));

/** a `NAME = {"cfb": {...}, "nfl": {...}}` literal of python/paper_index.py */
function pythonTable(name: string): unknown {
    const source = readFileSync(new URL('../../python/paper_index.py', import.meta.url), 'utf8');
    const body = new RegExp(`^${name} = (\\{[\\s\\S]*?^\\})`, 'm').exec(source)?.[1];
    if (!body) throw new Error(`${name} not found in paper_index.py`);
    return JSON.parse(body.replace(/#.*$/gm, '').replace(/,(\s*\})/g, '$1'));
}

describe('the Worker scores with the processor\'s weights', () => {
    test('WEIGHTS and IMPORTANCE equal python/paper_index.py', () => {
        expect(PAPER_INDEX_WEIGHTS).toEqual(pythonTable('WEIGHTS'));
        expect(PAPER_INDEX_IMPORTANCE).toEqual(pythonTable('IMPORTANCE'));
    });
});

// what the processor saved before the December 14 refit, what it answers now, and the share cfb_paper_index_games publishes
describe('a copy saved before a refit', () => {
    test.each(games)('$season game $game_id agrees with the published share', ({ saved, today, published }) => {
        // the season's file and the processor are one model: any gap on a page is the saved copy's
        expect(today.homeShare).toBeCloseTo(published, 9);
        const now = currentPaperIndex(saved, 'cfb');
        // 0.0005: a team with no scoring chance stands in the league average, which the refit moved by 0.008 points
        expect(Math.abs(now.homeShare - published)).toBeLessThan(0.0005);
        expect(now.margins).toEqual(saved.margins);
        expect(now.importance).toEqual(today.importance);
        for (const [name, push] of Object.entries(today.impact!)) expect(Math.abs(now.impact![name] - push)).toBeLessThan(0.002);
        expect(Object.keys(now.byPeriod)).toEqual(Object.keys(today.byPeriod));
        for (const [period, part] of Object.entries(today.byPeriod)) expect(Math.abs(now.byPeriod[period].homeShare - part.homeShare)).toBeLessThan(0.0005);
    });
    test('the fixture holds games where the old weights named the other team', () => {
        const flipped = games.filter((g) => (g.saved.homeShare > 0.5) !== (g.published > 0.5));
        expect(flipped.length).toBeGreaterThanOrEqual(3);
        for (const g of flipped) expect(currentPaperIndex(g.saved, 'cfb').homeShare > 0.5).toBe(g.published > 0.5);
    });
    test('today\'s copy, a league without a fit and a copy missing a margin are left alone', () => {
        const { today, saved } = games[0];
        expect(currentPaperIndex(today, 'cfb')).toBe(today);
        expect(currentPaperIndex(saved, 'nba')).toBe(saved);
        const { havoc: _havoc, ...margins } = saved.margins;
        const partial = { ...saved, margins };
        expect(currentPaperIndex(partial, 'cfb')).toBe(partial);
    });
});

const bucket = new Map<string, ArrayBuffer>();
vi.mock('cloudflare:workers', () => ({ env: { PRO_BUCKET: {
    get: async (k: string) => { const b = bucket.get(k); return b ? { body: new Blob([b]).stream() } : null; },
} } }));

describe('a settled final read from its saved copy', () => {
    beforeEach(() => bucket.clear());
    test('renders today\'s share, not the saved one', async () => {
        const { retrieveSettledGame, settledKey } = await import('../src/resources/python');
        const sample = loadGzJson('usage-cfb-400869270.json.gz');
        const game = games.find((g) => (g.saved.homeShare > 0.5) !== (g.published > 0.5))!;
        const payload = {
            plays: [{ id: 1, winProbability: sample.plays[0].winProbability }], teamInfo: sample.teamInfo,
            header: { competitions: sample.header.competitions }, paperIndex: game.saved,
        };
        const gz = await new Response(new Blob([JSON.stringify(payload)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
        bucket.set(settledKey('cfb', '400869270'), gz);
        const read = await retrieveSettledGame('cfb', '400869270');
        expect(Math.abs(read!.paperIndex!.homeShare - game.published)).toBeLessThan(0.0005);
    });
});
