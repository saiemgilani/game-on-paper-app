/**
 * The model prediction tracker ('prediction-tracker', preview; college football: the NFL pregame page has no projection). The site's pregame projection (the pregame page's
 * GameEssentials number: Net Adj EPA/play margin and its win probability) is recorded BEFORE kickoff by a cron
 * snapshot and scored once the game is final. Nothing is ever recorded for a game that has started: no backfill from
 * after-the-fact data. In-memory KV with metadata; the scoreboard and team summaries are stubbed; no network.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const board = vi.hoisted(() => ({ events: [] as any[], summaries: new Map<number, any[]>(), summaryCalls: 0 }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    getCurrentScoreboard: async () => board.events,
}));
// the network guard fails any non-local read; this makes an unmocked SDV read fail loudly here too (CLAUDE.md)
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => { throw new Error(`unexpected fetch in test: ${url}`); },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async ({ season }: { season: number }) => { board.summaryCalls++; return board.summaries.get(season) ?? []; },
}));

import { SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { FLAGS } from '../src/utils/features';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';
import {
    buildPrediction, isLeakFree, predictionKey, scorePredictions, shouldSnapshot, summaryYearFor, type PredictionRecord,
} from '../src/utils/predictions';
import { listPredictions, runPredictionSnapshot } from '../src/resources/predictions';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T15:00:00Z');

/** A scoreboard event as ESPN's cdn scoreboard ships it (the fields the snapshot reads). */
function event(id: string, opts: { home: string; away: string; date: string; state: 'pre' | 'in' | 'post'; hs?: number; as?: number; neutral?: boolean; week?: number }) {
    const status = { type: { state: opts.state, completed: opts.state === 'post', name: opts.state === 'pre' ? 'STATUS_SCHEDULED' : opts.state === 'in' ? 'STATUS_IN_PROGRESS' : 'STATUS_FINAL', detail: '' } };
    return {
        id, date: opts.date, season: { year: 2026, type: 2, slug: 'regular-season' }, week: { number: opts.week ?? 14 }, status,
        competitions: [{
            id, date: opts.date, neutralSite: opts.neutral ?? false, status,
            competitors: [
                { id: opts.home, homeAway: 'home', score: String(opts.hs ?? 0), team: { id: opts.home, abbreviation: `H${opts.home}`, location: `Home ${opts.home}` } },
                { id: opts.away, homeAway: 'away', score: String(opts.as ?? 0), team: { id: opts.away, abbreviation: `A${opts.away}`, location: `Away ${opts.away}` } },
            ],
        }],
    };
}

const render = async (file: string, url: string, locals: Record<string, unknown> = { preview: true, league: 'cfb' }) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import(/* @vite-ignore */ file);
    return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${url}`), locals: locals as any });
};

const rec = (o: Partial<PredictionRecord> & { pHome: number; hs?: number; as?: number }): PredictionRecord => ({
    v: 1, league: 'cfb', season: 2026, seasonType: 2, week: 10, gameId: String(Math.random()).slice(2, 10),
    kickoff: '2026-11-01T18:00:00Z', home: { id: '1', abbr: 'H' }, away: { id: '2', abbr: 'A' }, neutral: false,
    margin: 0, basis: 2026, at: Date.parse('2026-11-01T12:00:00Z'),
    ...(o.hs !== undefined ? { final: { home: o.hs, away: o.as ?? 0, at: Date.parse('2026-11-01T22:00:00Z') } } : {}),
    ...o,
});

beforeEach(() => {
    SESSION.m.clear();
    board.events = [];
    board.summaries = new Map([[2026, [{ team_id: 10, net_adj_epa: 0.20 }, { team_id: 20, net_adj_epa: 0.05 }, { team_id: 30, net_adj_epa: -0.1 }, { team_id: 40, net_adj_epa: 0.0 }]]]);
    board.summaryCalls = 0;
});
afterEach(() => { FLAGS['prediction-tracker'] = 'preview'; });

describe('the snapshot (pure)', () => {
    test('a scheduled game gets the pregame page projection: home margin, its win probability, the summary season', () => {
        const e = event('101', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' });
        const r = buildPrediction(e as any, 'cfb', new Map([['10', 0.20], ['20', 0.05]]), NOW)!;
        const margin = calculatePredictedPointMargin(0.05, 0.20, false, 'cfb')!;
        expect(r.margin).toBeCloseTo(margin, 9);
        expect(r.pHome).toBeCloseTo(calculatePredictedWinProb(margin, 'cfb')!, 9);
        expect(r).toMatchObject({ gameId: '101', league: 'cfb', season: 2026, week: 14, neutral: false, basis: summaryYearFor(2026), at: NOW });
        expect(r.home).toEqual({ id: '10', abbr: 'H10' });
        // the record rides in KV key metadata, which holds at most 1024 bytes, with its final score attached later
        const worst = { ...r, home: { id: '99999999', abbr: 'ABCDEF' }, away: { id: '99999999', abbr: 'ABCDEF' }, recordedKickoff: r.kickoff, final: { home: 100, away: 100, at: NOW } };
        expect(JSON.stringify(worst).length).toBeLessThan(700);
        // neutral site: no home edge
        const n = buildPrediction(event('102', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', neutral: true }) as any, 'cfb', new Map([['10', 0.20], ['20', 0.05]]), NOW)!;
        expect(n.margin).toBeCloseTo(calculatePredictedPointMargin(0.05, 0.20, true, 'cfb')!, 9);
    });

    test('nothing for a game that has started or is final, or whose kickoff has passed, or with a team the page has no number for', () => {
        const nums = new Map([['10', 0.2], ['20', 0.05]]);
        expect(buildPrediction(event('1', { home: '10', away: '20', date: '2026-11-28T14:00:00Z', state: 'in' }) as any, 'cfb', nums, NOW)).toBeNull();
        expect(buildPrediction(event('2', { home: '10', away: '20', date: '2026-11-28T14:00:00Z', state: 'post' }) as any, 'cfb', nums, NOW)).toBeNull();
        expect(buildPrediction(event('3', { home: '10', away: '20', date: '2026-11-28T14:59:00Z', state: 'pre' }) as any, 'cfb', nums, NOW)).toBeNull();
        expect(buildPrediction(event('4', { home: '10', away: '99', date: '2026-11-28T20:00:00Z', state: 'pre' }) as any, 'cfb', nums, NOW)).toBeNull();
    });

    test('keys sort by league and season, and the cron runs every 30 minutes only while the flag is not off', () => {
        expect(predictionKey('cfb', 2026, '101')).toBe('pred:v1:cfb:2026:101');
        expect([0, 30, 60].map((m) => shouldSnapshot(m, 'preview'))).toEqual([true, true, true]);
        expect([1, 15, 29].map((m) => shouldSnapshot(m, 'preview'))).toEqual([false, false, false]);
        expect(shouldSnapshot(0, 'on')).toBe(true);
        expect(shouldSnapshot(0, 'off')).toBe(false);
    });
});

describe('the snapshot job', () => {
    test('records scheduled games, never started or final ones, and settles a recorded game once it is final', async () => {
        board.events = [
            event('201', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' }),
            event('202', { home: '30', away: '40', date: '2026-11-28T14:00:00Z', state: 'in' }),
            event('203', { home: '10', away: '30', date: '2026-11-27T20:00:00Z', state: 'post', hs: 31, as: 10 }),
        ];
        expect(await runPredictionSnapshot('cfb', () => NOW)).toEqual({ recorded: 1, settled: 0 });
        expect([...SESSION.m.keys()]).toEqual(['pred:v1:cfb:2026:201']);  // no backfill for 202 or 203

        // the same run again: nothing changed, nothing written
        const before = SESSION.m.get('pred:v1:cfb:2026:201');
        expect(await runPredictionSnapshot('cfb', () => NOW + 30 * 60_000)).toEqual({ recorded: 0, settled: 0 });
        expect(SESSION.m.get('pred:v1:cfb:2026:201')).toBe(before);

        // after the game: final scores are attached; the projection is untouched
        board.events = [event('201', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post', hs: 24, as: 27 })];
        expect(await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR)).toEqual({ recorded: 0, settled: 1 });
        const [r] = await listPredictions('cfb', 2026);
        expect(r.final).toMatchObject({ home: 24, away: 27 });
        expect(r.at).toBe(NOW);
        expect(isLeakFree(r)).toBe(true);
        expect(await runPredictionSnapshot('cfb', () => NOW + 10 * HOUR)).toEqual({ recorded: 0, settled: 0 });
    });

    test('a stale scoreboard that still says pre after the scheduled start records nothing', async () => {
        board.events = [event('501', { home: '10', away: '20', date: '2026-11-28T14:30:00Z', state: 'pre' })];
        expect(await runPredictionSnapshot('cfb', () => NOW)).toEqual({ recorded: 0, settled: 0 });
        expect(SESSION.m.size).toBe(0);
    });

    test('a new projection before kickoff replaces the old one; no summaries read when nothing is scheduled', async () => {
        board.events = [event('301', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        board.summaries.set(2026, [{ team_id: 10, net_adj_epa: 0.30 }, { team_id: 20, net_adj_epa: 0.05 }]);
        expect(await runPredictionSnapshot('cfb', () => NOW + HOUR)).toEqual({ recorded: 1, settled: 0 });
        const [moved] = await listPredictions('cfb', 2026);
        expect(moved.at).toBe(NOW + HOUR);
        expect(moved.margin).toBeCloseTo(calculatePredictedPointMargin(0.05, 0.30, false, 'cfb')!, 9);
        board.events = [event('302', { home: '10', away: '20', date: '2026-11-27T20:00:00Z', state: 'post', hs: 1, as: 0 })];
        board.summaryCalls = 0;
        await runPredictionSnapshot('cfb', () => NOW);
        expect(board.summaryCalls).toBe(0);
    });
});

describe('the snapshot job: what bots and outages can do to it', () => {
    test('a final whose real kickoff was before the snapshot (a stale scoreboard time) is settled as excluded, never scored', async () => {
        // the cached scoreboard says 20:00, so a 15:00 snapshot looks pregame; the game really started at 14:00
        board.events = [event('901', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        expect(await runPredictionSnapshot('cfb', () => NOW)).toEqual({ recorded: 1, settled: 0 });
        board.events = [event('901', { home: '10', away: '20', date: '2026-11-28T14:00:00Z', state: 'post', hs: 30, as: 3 })];
        expect(await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR)).toEqual({ recorded: 0, settled: 1 });
        const [r] = await listPredictions('cfb', 2026);
        expect(r.kickoff).toBe('2026-11-28T14:00:00.000Z');  // the final event's start is the one that counts
        expect(r.final).toMatchObject({ home: 30, away: 3 });
        expect(isLeakFree(r)).toBe(false);
        expect(scorePredictions([r])).toMatchObject({ scored: 0, excluded: 1 });
        // and the page says so even with nothing scored
        const html = await render('../src/pages/predictions.astro', '/predictions?season=2026');
        expect(html).toContain('No games scored yet');
        expect(html).toContain('id="prediction-excluded"');
    }, 60_000);

    test('a kickoff that passes while the run is reading is no projection', async () => {
        // built at +1 s, checked again at +2 s, kickoff in between
        board.events = [event('601', { home: '10', away: '20', date: '2026-11-28T15:00:01.500Z', state: 'pre' })];
        let t = NOW;
        expect(await runPredictionSnapshot('cfb', () => (t += 1000))).toEqual({ recorded: 0, settled: 0 });
        expect(SESSION.m.size).toBe(0);
    });

    test('a record settled since the list was read is never replaced by a pending one', async () => {
        board.events = [event('602', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        const key = 'pred:v1:cfb:2026:602';
        const settled = { ...(await listPredictions('cfb', 2026))[0], final: { home: 1, away: 0, at: NOW } };
        // the list this run reads still has the pending copy; the key itself is settled (an overlapping run)
        const list = SESSION.list.bind(SESSION);
        (SESSION as any).list = async (o: any) => ({ ...(await list(o)), keys: (await list(o)).keys.map((k: any) => ({ ...k, metadata: { ...k.metadata, final: undefined, margin: 99 } })) });
        await SESSION.put(key, '{}', { metadata: settled } as any);
        board.summaries.set(2026, [{ team_id: 10, net_adj_epa: 0.4 }, { team_id: 20, net_adj_epa: 0.05 }]);
        try {
            expect(await runPredictionSnapshot('cfb', () => NOW + HOUR)).toEqual({ recorded: 0, settled: 0 });
        } finally { (SESSION as any).list = list; }
        expect((await listPredictions('cfb', 2026))[0].final).toMatchObject({ home: 1, away: 0 });
    });

    test('a completed but cancelled, forfeited, abandoned or postponed game is never settled, whatever its placeholder score', async () => {
        board.events = [event('606', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        for (const name of ['STATUS_CANCELED', 'STATUS_FORFEIT', 'STATUS_ABANDONED', 'STATUS_POSTPONED']) {
            const off = event('606', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post', hs: 0, as: 0 });
            off.status.type.name = name;  // completed: true, as ESPN sometimes marks them
            board.events = [off];
            expect(await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR), name).toEqual({ recorded: 0, settled: 0 });
        }
        expect((await listPredictions('cfb', 2026))[0].final).toBeUndefined();
        // an overtime final is STATUS_FINAL too, and settles
        const ot = event('606', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post', hs: 31, as: 28 });
        (ot.status.type as any).detail = 'Final/OT';
        board.events = [ot];
        expect(await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR)).toEqual({ recorded: 0, settled: 1 });
    });

    test('a completed game with a missing score is not final; a null rating is no rating', async () => {
        board.events = [event('603', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        const done = event('603', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post' });
        done.competitions[0].competitors[0].score = null as any;
        board.events = [done];
        expect(await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR)).toEqual({ recorded: 0, settled: 0 });
        SESSION.m.clear();
        board.summaries.set(2026, [{ team_id: 10, net_adj_epa: null }, { team_id: 20, net_adj_epa: 0.05 }]);
        board.events = [event('604', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        expect(await runPredictionSnapshot('cfb', () => NOW)).toEqual({ recorded: 0, settled: 0 });
    });

    test('a schedule correction with the same numbers (another opponent, week or basis) is written again', async () => {
        board.summaries.set(2026, [{ team_id: 10, net_adj_epa: 0.2 }, { team_id: 20, net_adj_epa: 0.05 }, { team_id: 21, net_adj_epa: 0.05 }]);
        board.events = [event('605', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        board.events = [event('605', { home: '10', away: '21', date: '2026-11-28T20:00:00Z', state: 'pre', week: 15 })];
        expect(await runPredictionSnapshot('cfb', () => NOW + HOUR)).toEqual({ recorded: 1, settled: 0 });
        expect((await listPredictions('cfb', 2026))[0]).toMatchObject({ away: { id: '21' }, week: 15 });
    });
});

describe('scoring', () => {
    test('accuracy, Brier, margin error and calibration over final, leak-free records only', () => {
        const rows = [
            rec({ pHome: 0.8, margin: 10, hs: 30, as: 20 }),   // favourite (home) won
            rec({ pHome: 0.3, margin: -6, hs: 24, as: 17 }),   // favourite (away) lost
            rec({ pHome: 0.55, margin: 1, hs: 20, as: 20 }),   // a tie: in Brier at 0.5, out of accuracy
            rec({ pHome: 0.9, margin: 20 }),                   // not final yet
            rec({ pHome: 0.9, margin: 20, hs: 0, as: 50, at: Date.parse('2026-11-01T18:00:00Z') }),  // snapped at kickoff: excluded
        ];
        const s = scorePredictions(rows);
        expect(s.scored).toBe(3);
        expect(s.pending).toBe(1);
        expect(s.excluded).toBe(1);
        expect(s.decided).toBe(2);
        expect(s.correct).toBe(1);
        expect(s.brier).toBeCloseTo(((0.8 - 1) ** 2 + (0.3 - 1) ** 2 + (0.55 - 0.5) ** 2) / 3, 9);
        expect(s.marginMae).toBeCloseTo((0 + 13 + 1) / 3, 9);
        const bins = Object.fromEntries(s.calibration.map((b) => [b.label, b]));
        expect(bins['70-80%']).toMatchObject({ n: 1, observed: 0 });  // the away favourite at 0.3 (70%) lost
        expect(bins['80-90%']).toMatchObject({ n: 1, observed: 1 });  // a bin's lower edge is in it: 0.8 is 80-90%
        expect(bins['50-60%']).toMatchObject({ n: 0 });  // the tie has no favourite outcome
        expect(s.byWeek).toEqual([expect.objectContaining({ week: 10, seasonType: 2, scored: 3, correct: 1 })]);
    });

    test('equal ratings at a neutral site: no projected winner, though the win-probability approximation reads 0.4999998', async () => {
        const e = event('801', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', neutral: true });
        const r = buildPrediction(e as any, 'cfb', new Map([['10', 0.1], ['20', 0.1]]), NOW)!;
        expect(r.margin).toBe(0);
        expect(r.pHome).not.toBe(0.5);  // calculateNormCdf(0) is not exactly a half
        const s = scorePredictions([{ ...r, final: { home: 21, away: 14, at: NOW + 9 * HOUR } }]);
        expect(s).toMatchObject({ scored: 1, decided: 0, correct: 0, accuracy: null });
        expect(s.calibration.every((b) => b.n === 0)).toBe(true);
        await SESSION.put(predictionKey('cfb', 2026, '801'), '{}', { metadata: { ...r, final: { home: 21, away: 14, at: NOW + 9 * HOUR } } } as any);
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/predictions.astro');
        const html = await container.renderToString(Page, { request: new Request('https://gameonpaper.com/predictions?season=2026'), locals: { preview: true, league: 'cfb' } as any });
        const row = html.split('href="/game/801"')[1].split('</tr>')[0];
        expect(row).toContain('Even');
        expect(row).toContain('H10 by 0.0');
    }, 60_000);

    test('an exactly even projection names no winner: in the Brier score, out of accuracy and calibration', () => {
        const s = scorePredictions([rec({ pHome: 0.5, margin: 0, hs: 21, as: 14 })]);
        expect(s).toMatchObject({ scored: 1, decided: 0, correct: 0, accuracy: null });
        expect(s.brier).toBeCloseTo(0.25, 9);
        expect(s.calibration.every((b) => b.n === 0)).toBe(true);
    });

    test('an empty season scores nothing and divides by nothing', () => {
        const s = scorePredictions([]);
        expect(s).toMatchObject({ scored: 0, correct: 0, brier: null, marginMae: null, accuracy: null });
    });
});

describe('the page', () => {
    async function run(path: string, preview = false) {
        const cookies = preview ? `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}` : '';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: cookies ? { cookie: cookies } : {} }),
            locals: {}, cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        let rewrittenTo: string | undefined = 'never-called';
        await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
        return rewrittenTo;
    }
    const render = async (file: string, url: string, locals: Record<string, unknown> = { preview: true, league: 'cfb' }) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import(/* @vite-ignore */ file);
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${url}`), locals: locals as any });
    };

    test("flag off: /predictions is the site's 404", async () => {
        expect(await run('/predictions')).toBe('/404');
        expect(await run('/predictions', true)).toBeUndefined();
        FLAGS['prediction-tracker'] = 'off';
        expect(await run('/predictions', true)).toBe('/404');
    });

    test('scored games: the totals, the calibration table and chart, the games; no betting language anywhere', async () => {
        board.events = [event('401', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        board.events = [event('401', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post', hs: 35, as: 14 })];
        await runPredictionSnapshot('cfb', () => NOW + 9 * HOUR);
        const html = await render('../src/pages/predictions.astro', '/predictions?season=2026');
        expect(html).toContain('id="prediction-summary"');
        expect(html).toContain('id="prediction-calibration"');
        expect(html).toContain('<svg');
        expect(html).toContain('href="/game/401"');
        expect(html).toMatch(/Brier/);
        expect(html).toContain('recorded before kickoff');
        // a recorded game ESPN never finished reads "No result" once it is two days past its start, not "Pending"
        await SESSION.put('pred:v1:cfb:2026:499', '{}', { metadata: { ...rec({ pHome: 0.6, gameId: '499', kickoff: '2026-01-01T18:00:00Z', at: Date.parse('2026-01-01T12:00:00Z') }) } } as any);
        const noResult = await render('../src/pages/predictions.astro', '/predictions?season=2026');
        expect(noResult).toContain('No result');
        for (const page of [html, noResult]) {
            const text = page.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ');
            expect(text).not.toMatch(/\b(bet|bets|betting|odds|spread|cover|covers|wager|sportsbook|lock|ATS|moneyline|parlay|pick'?em|picks?)\b/i);
        }
    }, 60_000);

    test('a season the tracker does not list redirects to the canonical page (no KV read, no cache miss per junk value)', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/predictions.astro');
        const list = SESSION.list.bind(SESSION);
        let lists = 0;
        (SESSION as any).list = async (o: any) => { lists++; return list(o); };
        try {
            // any spelling but the canonical one is its own cache key, so it redirects too
            for (const q of ['?season=1999', '?season=abc', '?season=2026.5', '?season=02026', '?season=2026.0', '?season=%202026', '?season=0x7EA', '?season=2026&season=2026', '?season=', '?season=+2026']) {
                const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/predictions${q}`), locals: { preview: true, league: 'cfb' } as any });
                expect(res.status, q).toBe(301);
                expect(res.headers.get('Location'), q).toBe('/predictions');
            }
            expect(lists).toBe(0);
            const ok = await container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/predictions?season=2026'), locals: { preview: true, league: 'cfb' } as any });
            expect(ok.status).toBe(200);
        } finally { (SESSION as any).list = list; }
    }, 60_000);

    test('an excluded record is counted on the page; an even projection reads like the pregame page (home named)', async () => {
        await SESSION.put('pred:v1:cfb:2026:701', '{}', { metadata: rec({ pHome: 0.7, margin: 8, gameId: '701', hs: 1, as: 0, at: Date.parse('2026-11-01T18:00:00Z') }) } as any);
        await SESSION.put('pred:v1:cfb:2026:702', '{}', { metadata: rec({ pHome: 0.5, margin: 0, gameId: '702', hs: 10, as: 7 }) } as any);
        const html = await render('../src/pages/predictions.astro', '/predictions?season=2026');
        expect(html).toContain('id="prediction-excluded"');
        expect(html).toContain('1 game recorded at or after its start is left out');
        const row = html.split('href="/game/702"')[1].split('</tr>')[0];
        expect(row).toContain('H by 0.0 (50.0%)');
        expect(row).toContain('Even');
    }, 60_000);

    test('no records: says tracking starts from the first scheduled game after the page went live', async () => {
        const html = await render('../src/pages/predictions.astro', '/predictions?season=2026');
        expect(html).toContain('No games scored yet');
    }, 60_000);
});
