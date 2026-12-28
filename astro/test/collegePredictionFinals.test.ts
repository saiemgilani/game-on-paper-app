import { beforeEach, expect, test, vi } from 'vitest';
import { SESSION } from './helpers/memKV';
import { readTrackerPage } from '../src/resources/predictions';
import { predictionKey, scorePredictions, type PredictionRecord } from '../src/utils/predictionScores';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import PredictionTrackerRoute from '../src/components/routes/PredictionTrackerRoute.astro';
import { finalScore } from '../src/utils/predictions';
import capturedFinals from './fixtures/college-neutral-finals.json';
import type { ESPNScheduleEvent } from '../src/resources/espn';
import { predictionLog } from '../src/utils/predictionLog';

vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const schedule = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (original) => ({
    ...(await original<typeof import('../src/resources/sdv')>()), retrieveBodyFrom: schedule,
}));

// mbb 401909524 from fixtures/pregame-projection.json.gz and the Dec 24 SDV
// schedule. Capture and settlement timestamps control the leak checks.
const record: PredictionRecord = {
    v: 1, season: 2027, seasonType: 2, week: null, gameId: '401909524', league: 'mbb',
    kickoff: '2026-11-12T00:00:00Z', at: Date.parse('2026-11-08T00:00:00Z'),
    pHome: 0.7590900083190818, margin: 7.891623945559637, basis: 2027, neutral: false,
    home: { id: '130', abbr: 'MICH' }, away: { id: '269', abbr: 'MARQ' },
    final: { home: 84, away: 70, at: Date.parse('2026-11-12T02:00:00Z') },
};
const game = { season: 2027, id: 401909524, season_type: 2, status_type_completed: true, status_type_name: 'STATUS_FINAL',
    home_score: 84, away_score: 70, home_id: 130, away_id: 269 };
const key = predictionKey(record.league, record.season, record.gameId);

async function read() {
    const page = await readTrackerPage(new URL('https://gameonpaper.com/mbb/predictions?season=2027'), 'mbb', '/mbb/predictions');
    if ('redirect' in page) throw new Error('Unexpected redirect');
    return page;
}

beforeEach(async () => {
    schedule.mockReset();
    SESSION.m.clear();
    await SESSION.put(key, JSON.stringify(record), { metadata: record });
});

test('a single complete schedule read confirms a matching final', async () => {
    schedule.mockResolvedValue({ data: [game], count: 1, next: null });
    const page = await read();
    expect(page.records).toEqual([record]);
    expect(page.review?.held.size).toBe(0);
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule.mock.calls[0].slice(1, 3)).toMatchObject(['schedule', { season: '2027', status_type_completed: 'true', limit: '10000' }]);
    expect(schedule.mock.calls[0][2].select.split(',')).toContain('season_type');
    expect(scorePredictions(page.records).scored).toBe(1);
});

test('an absent, reversed or disputed final stays out of both metrics and the spread log without changing KV', async () => {
    for (const [reason, data] of [
        ['missing', []],
        ['reversed', [{ ...game, home_id: 269, away_id: 130 }]],
        ['score', [{ ...game, home_score: 83 }]],
        ['unverified', [{ ...game, season_type: 3 }]],
        ['unverified', [{ ...game, status_type_name: 'STATUS_CANCELED' }]],
    ] as const) {
        schedule.mockResolvedValue({ data, count: data.length, next: null });
        const page = await read();
        expect(page.review).toEqual({ held: new Map([[record.gameId, reason]]), unavailable: false });
        expect(page.records[0]).toMatchObject({ gameId: record.gameId, pHome: record.pHome, margin: record.margin });
        expect(page.records[0].final).toBeUndefined();
        expect(scorePredictions(page.records).scored).toBe(0);
        expect(predictionLog(page.records, new Map()).season.all.games).toBe(0);
        expect((await SESSION.getWithMetadata(key)).metadata).toEqual(record);
    }
});

test('the tracker shows a held projection without attributing the disputed score', async () => {
    schedule.mockResolvedValue({ data: [{ ...game, home_id: 269, away_id: 130 }], count: 1, next: null });
    const page = await read();
    const renderers = await loadRenderers([svelteRenderer()]);
    const container = await AstroContainer.create({ renderers });
    const html = await container.renderToString(PredictionTrackerRoute, {
        props: { ...page, league: 'mbb' },
        request: new Request('https://gameonpaper.com/mbb/predictions?season=2027'),
        locals: { league: 'mbb', preview: true } as App.Locals,
    });
    expect(html).toContain('1 final is unverified');
    expect(html).toContain('/mbb/game/401909524');
    expect(html).toContain('Unverified');
    expect(html).toContain('Home and away reversed (1)');
    expect(html).toContain('>Home and away reversed</span>');
    expect(html).not.toContain('MARQ 70, MICH 84');
    expect(html).not.toContain('id="prediction-empty"');
}, 30_000);

test('schedule failures leave the original projection visible without an unverified score', async () => {
    const valid = { data: [game], count: 1, next: null };
    for (const page of [{ ...valid, data: [{ ...game, season: 2026 }] }, { ...valid, next: 'more' },
        { ...valid, count: 2 }, { ...valid, count: 2, data: [game, game] }]) {
        schedule.mockResolvedValue(page);
        expect((await read()).review).toEqual({ held: new Map([[record.gameId, 'unavailable']]), unavailable: true });
    }
    schedule.mockRejectedValue(new Error('timeout'));
    expect((await read()).review).toEqual({ held: new Map([[record.gameId, 'unavailable']]), unavailable: true });
});

test('no schedule read for unsettled forecasts', async () => {
    await SESSION.put(key, '', { metadata: { ...record, final: undefined } });
    expect((await read()).review).toBeUndefined();
    expect(schedule).not.toHaveBeenCalled();
});

test('a tied college score cannot enter calibration even if both sources agree', async () => {
    await SESSION.put(key, '', { metadata: { ...record, final: { ...record.final, away: 84 } } });
    schedule.mockResolvedValue({ data: [{ ...game, away_score: 84 }], count: 1, next: null });
    const page = await read();
    expect(page.review?.held.get(record.gameId)).toBe('unverified');
    expect(scorePredictions(page.records).scored).toBe(0);
});

test('both college feeds reject tied or contradictory winners before storing the final', () => {
    for (const { league, header, schedule } of capturedFinals) {
        if (league !== 'mbb' && league !== 'wbb') throw new Error('Unexpected league');
        const game = header.competitions[0];
        // The public summary puts each ID inside team. The scoreboard repeats
        // the same ID on the competitor and can include a winner flag.
        const competitors = game.competitors.map(c => ({ ...c, id: c.team.id,
            winner: Number(c.score) === Math.max(schedule.home_score, schedule.away_score) }));
        const event = { ...header, competitions: [{ ...game, competitors }] } as unknown as ESPNScheduleEvent;
        expect(finalScore(event, league)).toEqual({ home: schedule.home_score, away: schedule.away_score });
        competitors[0].winner = !competitors[0].winner;
        expect(finalScore(event, league)).toBeNull();
        competitors[0].score = competitors[1].score;
        expect(finalScore(event, league)).toBeNull();
    }
});
