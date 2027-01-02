import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { expect, test } from 'vitest';
import CalibrationNote from '../src/components/routes/CalibrationNote.astro';
import { calibrationSummary, PREDICTION_LEAGUES, scorePredictions, type PredictionRecord } from '../src/utils/predictionScores';

function game(gameId: string, pHome: number, margin: number, points = 3): PredictionRecord {
    return {
        v: 1, league: 'cfb', season: 2030, seasonType: 2, week: 1, gameId,
        kickoff: '2030-10-01T16:00:00Z', at: Date.UTC(2030, 9, 1), basis: 2029,
        home: { id: '1', abbr: 'A' }, away: { id: '2', abbr: 'B' }, neutral: false,
        margin, pHome, final: { home: points, away: 2, at: Date.UTC(2030, 9, 2) },
    };
}

const sample = [
    game('1', 0.65, 5), game('2', 0.35, -2), game('3', 0.9, 8),
    game('4', 0.7, 3, 2), game('5', 0.5, 0), game('6', 0.49, 1),
    { ...game('7', 0.55, 2), final: undefined },
    { ...game('8', 0.85, 6), at: Date.UTC(2030, 9, 1, 16) },
];

test.each(PREDICTION_LEAGUES)('%s keeps the calibration denominator distinct from scored and decided games', league => {
    const scores = scorePredictions(sample.map(g => ({ ...g, league })));
    expect(scores).toMatchObject({ pending: 1, excluded: 1, decided: 4, scored: 6 });
    const summary = calibrationSummary(scores);
    expect(summary).toMatchObject({ binned: 3, noDecision: 2, unbinned: 1 });
    expect(summary.bins.map(b => [b.n, b.observed])).toEqual([[2, 0.5], [1, 1]]);
    expect(summary.bins[0].interval[0]).toBeCloseTo(0.09453, 4);
    expect(summary.bins[0].interval[1]).toBeCloseTo(0.90547, 4);
    // Two picks in the first bin miss by 15 points, one in the next by 10.
    expect(summary.weightedAbsoluteGap).toBeCloseTo((2 * 0.15 + 0.10) / 3);
});

test('readers see the weighted gap and reasons for exclusions', async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(CalibrationNote, { props: { score: scorePredictions(sample) } });
    expect(html).toContain('3 of 6 scored games');
    expect(html).toContain('13.3 percentage points');
    expect(html).toContain('2 ties or even projections');
    expect(html).toContain('1 pick with a win chance below 50%');
});

test('no confidence ranges is distinct from a perfect forecast', async () => {
    const container = await AstroContainer.create();
    const render = (r: PredictionRecord) => container.renderToString(CalibrationNote, { props: { score: scorePredictions([r]) } });
    const empty = await render(game('1', 0.5, 0));
    expect(empty).toContain('No games qualify');
    expect(empty).not.toContain('percentage points');
    expect(await render(game('2', 1, 2))).toContain('0.0 percentage points');
});
