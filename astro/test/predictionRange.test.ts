// ACC-2026-0725: wins against the projected chances, on the prediction tracker ('prediction-expected-wins'). The chances and results are real: every 2024
// game of the eight teams in coach-hot-seat.json.gz. No published forecast is scored here; the page scores those itself, from its own records.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { expect, test, vi } from 'vitest';
import PredictionTrackerRoute from '../src/components/routes/PredictionTrackerRoute.astro';
import { expectedWins, winRange } from '../src/utils/predictionRange';
import { scorePredictions, type PredictionRecord } from '../src/utils/predictionScores';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/coach-hot-seat.json.gz', import.meta.url))).toString()) as { columns: string[]; games: unknown[][] };
const played = raw.games.map((g) => Object.fromEntries(raw.columns.map((c, i) => [c, g[i]])) as { season: number; chance: number | null; won: boolean }).filter((g) => g.chance !== null);
const records: PredictionRecord[] = played.filter((g) => g.season === 2024).map((g, i) => ({
    v: 1, league: 'cfb', season: 2026, seasonType: 2, week: 5, gameId: String(i + 1), kickoff: '2026-10-03T19:00:00Z', home: { id: '61', abbr: 'UGA' }, away: { id: '333', abbr: 'BAMA' },
    neutral: false, margin: g.chance! - 0.5, pHome: g.chance!, basis: 2026, at: Date.parse('2026-10-02T19:00:00Z'), final: { home: g.won ? 1 : 0, away: g.won ? 0 : 1, at: Date.parse('2026-10-03T23:00:00Z') },
}));
const score = scorePredictions(records), rows = expectedWins(records, score.calibration);

test('the range is the exact one', () => {
    // worked out apart from this code: each group's chances convolved one at a time in numpy, and 200,000 simulated seasons, which agree
    expect(rows.slice(0, 5).map((r) => [r.games, Number(r.expected.toFixed(3)), r.low, r.high])).toEqual([[27, 14.886, 11, 19], [20, 12.99, 9, 16], [20, 15.243, 12, 18], [21, 17.77, 15, 20], [18, 17.142, 15, 18]]);
    const all = played.map((g) => Math.max(g.chance!, 1 - g.chance!));
    expect([all.length, winRange(all)]).toEqual([2319, { low: 1694, high: 1759 }]);
    expect([winRange([]), winRange([1, 1]), winRange([0.5])]).toEqual([{ low: 0, high: 0 }, { low: 2, high: 2 }, { low: 0, high: 1 }]);
});
test('it is over the games the calibration table is over', () => {
    for (const [i, b] of score.calibration.entries()) {
        expect([rows[i].label, rows[i].games]).toEqual([b.label, b.n]);
        expect(rows[i].expected / b.n).toBeCloseTo(b.predicted!, 9);
        expect(rows[i].wins / b.n).toBeCloseTo(b.observed!, 9);
    }
    expect(rows.at(-1)).toMatchObject({ label: 'All games', games: score.decided, wins: score.correct });
    const late = records.map((r) => ({ ...r, at: Date.parse(r.kickoff) })), open = records.map(({ final: _, ...r }) => r);
    for (const none of [late, open, records.map((r) => ({ ...r, margin: 0 })), records.map((r) => ({ ...r, final: { home: 7, away: 7, at: 0 } }))]) expect(expectedWins(none, scorePredictions(none).calibration)).toEqual([]);
});
test('the page shows it with the flag on only', async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const page = (on: boolean) => container.renderToString(PredictionTrackerRoute, {
        props: { league: 'cfb', season: 2026, records, conferences: new Map() } as any, request: new Request('https://gameonpaper.com/predictions'),
        locals: { league: 'cfb', preview: true, flagOverrides: { 'prediction-expected-wins': on } } as any,
    });
    const h = await page(true);
    expect(/id="prediction-luck-table"[\s\S]*?<\/table>/.exec(h)![0].match(/<tr/g)).toHaveLength(7);
    expect(h).toMatch(/<td[^>]*>11<\/td>\s*<td[^>]*>19<\/td>/);
    expect(await page(false)).not.toContain('prediction-luck');
});
