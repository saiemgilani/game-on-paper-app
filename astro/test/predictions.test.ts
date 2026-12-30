/**
 * The model prediction tracker ('prediction-tracker', preview; every league: each records its own pregame page's number). The site's pregame projection (the pregame page's
 * GameEssentials number: Net Adj EPA/play margin and its win probability) is recorded BEFORE kickoff by a cron
 * snapshot and scored once the game is final. Nothing is ever recorded for a game that has started: no backfill from
 * after-the-fact data. In-memory KV with metadata; the scoreboard and team summaries are stubbed; no network.
 */
import './helpers/basketballPreview';
import capturedFinals from './fixtures/college-neutral-finals.json';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
const board = vi.hoisted(() => ({ events: [] as any[], summaries: new Map<number, any[]>(), summaryCalls: 0, summaryArgs: [] as any[],
    today: { day: '2026-12-12', events: [] as any[], degraded: false }, before: { day: '2026-12-11', events: [] as any[], degraded: false }, dayArgs: [] as any[],
    priors: [] as any[], priorQueries: [] as any[] }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    getCurrentScoreboard: async () => board.events,
    getScoreboardForDay: async (league: string, date: string | null, opts: any) => { board.dayArgs.push([league, date, opts]); return date ? board.before : board.today; },
}));
// the network guard fails any non-local read; this makes an unmocked SDV read fail loudly here too (CLAUDE.md)
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => { throw new Error(`unexpected fetch in test: ${url}`); },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (a: { season: number }) => { board.summaryCalls++; board.summaryArgs.push(a); return board.summaries.get(a.season) ?? []; },
    retrieveRowsFrom: async (source: any, table: string, q: any) => { board.priorQueries.push({ source: source.schema, table, q }); return board.priors; },
}));

import { SESSION } from './helpers/memKV';
import { onRequest } from '../src/middleware';
import { FLAGS } from '../src/utils/features';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';
import {
    buildPrediction, epaProjector, isLeakFree, isPredictionTrackerPath, mergePrediction, predictionKey, predictionTrackerPath, pregameShown,
    scorePredictions, shouldSnapshot, summaryYearFor, trackedSeasons, type PredictionRecord,
} from '../src/utils/predictions';
import { listPredictions, runPredictionSnapshot } from '../src/resources/predictions';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-11-28T15:00:00Z');

/** A scoreboard event as ESPN's cdn scoreboard ships it (the fields the snapshot reads). */
function event(id: string, opts: { home: string; away: string; date: string; state: 'pre' | 'in' | 'post'; hs?: number; as?: number; neutral?: boolean; week?: number; season?: number }) {
    const status = { type: { state: opts.state, completed: opts.state === 'post', name: opts.state === 'pre' ? 'STATUS_SCHEDULED' : opts.state === 'in' ? 'STATUS_IN_PROGRESS' : 'STATUS_FINAL', detail: '' } };
    return {
        id, date: opts.date, season: { year: opts.season ?? 2026, type: 2, slug: 'regular-season' }, week: { number: opts.week ?? 14 }, status,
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
    board.summaryArgs = [];
    board.today = { day: '2026-12-12', events: [], degraded: false };
    board.before = { day: '2026-12-11', events: [], degraded: false };
    board.dayArgs = [];
    board.priors = [];
    board.priorQueries = [];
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

    test('a record a later run wrote since the list was read is never replaced by an older read', async () => {
        board.events = [event('607', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        await runPredictionSnapshot('cfb', () => NOW);
        const key = 'pred:v1:cfb:2026:607';
        const later = { ...(await listPredictions('cfb', 2026))[0], line: { spread: -6.5, book: 'Later', at: NOW + 2 * HOUR } };
        // the list this run reads has another margin and no line, so it wants to write; the key holds the later run's line
        const list = SESSION.list.bind(SESSION);
        (SESSION as any).list = async (o: any) => ({ ...(await list(o)), keys: (await list(o)).keys.map((k: any) => ({ ...k, metadata: { ...k.metadata, line: undefined, margin: 99 } })) });
        await SESSION.put(key, '{}', { metadata: later } as any);
        // The new rating should land only once the later line is safe to retain.
        board.summaries.set(2026, [{ team_id: 10, net_adj_epa: 0.4 }, { team_id: 20, net_adj_epa: 0.05 }]);
        try {
            expect(await runPredictionSnapshot('cfb', () => NOW + HOUR)).toEqual({ recorded: 0, settled: 0 });
            expect(await runPredictionSnapshot('cfb', () => NOW + 3 * HOUR)).toEqual({ recorded: 1, settled: 0 });
            expect((await SESSION.getWithMetadata(key)).metadata).toMatchObject({ line: later.line });
        } finally { (SESSION as any).list = list; }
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

// ACC-2026-0460: ESPN's own boards of 2026-12-25 (03:09 UTC), every priced game then scheduled, plus three women's college
// games, which ESPN lists without a line. Only the fields the snapshot reads are kept.
describe('the market line saved with each projection', () => {
    const LINES = JSON.parse(readFileSync(new URL('./fixtures/scoreboard-lines-2026-12-25.json', import.meta.url), 'utf8')) as Record<'nfl' | 'cfb' | 'nba' | 'mbb' | 'wbb', any[]>;
    const T0 = Date.parse('2026-12-25T03:10:00Z');
    const flat = () => ({ margin: 1, pHome: 0.53 });
    const nba = LINES.nba[0]; // SA at NY, SA -5.5
    const id = nba.id as string;
    const reprice = (spread: number | null) => {
        const e = structuredClone(nba);
        if (spread === null) delete e.competitions[0].odds; else e.competitions[0].odds[0].spread = spread;
        return e;
    };
    const stored = async () => (await listPredictions('nba', 2027))[0];
    const run = (at: number, e: any) => { board.today = { ...board.today, events: [e] }; return runPredictionSnapshot('nba', () => at); };
    const prior = (margin: number) => { board.priors = [{ game_id: Number(id), home_team_id: Number(nba.competitions[0].competitors.find((c: any) => c.homeAway === 'home').id), wp_prior_exp_home_margin: margin, wp_prior_home_prob: 0.4 }]; };

    test("every priced game's home spread, signed as the book lists it; a game with no line has none", () => {
        let priced = 0;
        for (const league of ['nfl', 'cfb', 'nba', 'mbb'] as const) for (const e of LINES[league]) {
            const r = buildPrediction(e, league, flat, T0)!;
            expect(r.line, `${league} ${e.id}`).toEqual({ spread: Number(e.competitions[0].odds[0].pointSpread.home.close.line), book: 'DraftKings', at: T0 });
            // KV refuses metadata over 1,024 bytes; the settled record is the largest
            expect(Buffer.byteLength(JSON.stringify({ ...r, recordedKickoff: r.kickoff, final: { home: 100, away: 100, at: T0 } }))).toBeLessThan(1024);
            priced++;
        }
        expect(priced).toBe(48);
        for (const e of LINES.wbb) expect(buildPrediction(e, 'wbb', flat, T0)).not.toHaveProperty('line');
    });

    test('a moved line is saved with its own time and keeps the projection time; an unchanged one is not written again', async () => {
        prior(-4.2);
        expect((await run(T0, nba)).recorded).toBe(1);
        expect(await stored()).toMatchObject({ margin: -4.2, at: T0, line: { spread: 5.5, book: 'DraftKings', at: T0 } });
        expect((await run(T0 + HOUR, nba)).recorded).toBe(0);
        expect((await stored()).line!.at).toBe(T0);
        expect((await run(T0 + 2 * HOUR, reprice(6.5))).recorded).toBe(1);
        expect(await stored()).toMatchObject({ at: T0, line: { spread: 6.5, at: T0 + 2 * HOUR } });
        // the projection moves, the line does not: each keeps its own time
        prior(-3.1);
        expect((await run(T0 + 3 * HOUR, reprice(6.5))).recorded).toBe(1);
        expect(await stored()).toMatchObject({ margin: -3.1, at: T0 + 3 * HOUR, line: { spread: 6.5, at: T0 + 2 * HOUR } });
    });

    test('the original side owns its spread even if a revised board quotes the same number', () => {
        const original = buildPrediction(nba, 'nba', flat, T0)!;
        const unpriced = buildPrediction(reprice(null), 'nba', flat, T0 + HOUR)!;
        const fresh = buildPrediction(nba, 'nba', flat, T0 + HOUR)!;
        for (const change of [{ home: original.away, away: original.home }, { away: { ...original.away, id: '9999' } },
            { seasonType: 3 }, { season: 2028 }, { gameId: '401909524' }]) {
            expect(mergePrediction(original, { ...unpriced, ...change })).not.toHaveProperty('line');
            expect(mergePrediction(original, { ...fresh, ...change })?.line?.at).toBe(T0 + HOUR);
        }
        const rescheduled = { ...unpriced, kickoff: new Date(Date.parse(original.kickoff) + HOUR).toISOString() };
        expect(mergePrediction(original, rescheduled)?.line).toEqual(original.line);
        expect(mergePrediction({ ...original, final: { home: 101, away: 110, at: T0 + HOUR } }, fresh)).toBeNull();
        expect(original.line?.at).toBe(T0);
    });

    test('rejects ambiguous events before creating a forecast or recording a line', async () => {
        prior(-4.2);
        for (const change of ['missing', 'duplicate', 'nested', 'id', 'same', 'competition']) {
            const e = structuredClone(nba);
            const [a, b] = e.competitions[0].competitors;
            if (change === 'missing') delete a.homeAway;
            if (change === 'duplicate') a.homeAway = b.homeAway;
            if (change === 'nested') a.team.id = b.id;
            if (change === 'id') e.competitions[0].id = 'other';
            if (change === 'same') a.id = a.team.id = b.id;
            if (change === 'competition') e.competitions.push(e.competitions[0]);
            expect((await run(T0, e)).recorded, change).toBe(0);
        }
        expect(await stored()).toBeUndefined();
    });

    test('a key read behind the listed quote cannot drop or downgrade it during a refresh or settlement', async () => {
        prior(-4.2);
        await run(T0, nba);
        const original = await stored();
        await run(T0 + HOUR, reprice(-3));
        const listed = await stored();
        expect(listed.at).toBe(original.at);
        expect(listed.line?.at).toBe(T0 + HOUR);
        const key = predictionKey('nba', 2027, id);
        const list = SESSION.list.bind(SESSION);
        const final = reprice(null);
        final.competitions[0].status.type = { name: 'STATUS_FINAL', state: 'post', completed: true };
        for (const c of final.competitions[0].competitors) c.score = c.homeAway === 'home' ? '101' : '110';
        const at = Date.parse(nba.date) + 3 * HOUR;
        prior(-1.5);
        try {
            (SESSION as any).list = async () => ({ keys: [{ name: key, metadata: listed }], list_complete: true });
            for (const stale of [
                original, { ...original, line: undefined },
                { ...original, margin: -2, at: T0 + 2 * HOUR },
                { ...listed, line: { ...listed.line, spread: -1 } },
                { ...listed, line: { ...listed.line, book: 'Other' } },
            ]) {
                await SESSION.put(key, '{}', { metadata: stale } as any);
                expect((await run(T0 + 3 * HOUR, reprice(null))).recorded).toBe(0);
                expect((await run(at, final)).settled).toBe(0);
                expect((await SESSION.getWithMetadata(key)).metadata).toEqual(stale);
            }
            await SESSION.put(key, '{}', { metadata: listed } as any);
            expect((await run(at, final)).settled).toBe(1);
            expect((await SESSION.getWithMetadata(key)).metadata).toMatchObject({ line: listed.line });
        } finally { (SESSION as any).list = list; }
    });

    test('a staggered poll cannot overwrite a new forecast or a final missing from its list', async () => {
        prior(-4.2);
        await run(T0, nba);
        const forecast = await stored();
        const key = predictionKey('nba', 2027, id);
        const list = SESSION.list.bind(SESSION);
        try {
            (SESSION as any).list = async () => ({ keys: [], list_complete: true });
            prior(-1.5);
            expect((await run(T0 + HOUR, nba)).recorded).toBe(0);
            expect((await SESSION.getWithMetadata(key)).metadata).toEqual(forecast);
            const final = reprice(null);
            final.competitions[0].status.type = { name: 'STATUS_FINAL', state: 'post', completed: true };
            for (const c of final.competitions[0].competitors) c.score = c.homeAway === 'home' ? '101' : '110';
            const at = Date.parse(nba.date) + 3 * HOUR;
            const settled = { ...forecast, final: { home: 102, away: 110, at } };
            (SESSION as any).list = async () => ({ keys: [{ name: key, metadata: forecast }], list_complete: true });
            await SESSION.put(key, '{}', { metadata: settled } as any);
            expect((await run(at, final)).settled).toBe(0);
            expect((await SESSION.getWithMetadata(key)).metadata).toEqual(settled);
        } finally { (SESSION as any).list = list; }
    });

    test('two simultaneous polls on a cold game write once per isolate', async () => {
        prior(-4.2);
        const put = vi.spyOn(SESSION, 'put');
        try {
            const polls = await Promise.all([run(T0, nba), run(T0, nba)]);
            expect(polls[0].recorded + polls[1].recorded).toBe(1);
            expect(put).toHaveBeenCalledTimes(1);
        } finally { put.mockRestore(); }
    });

    test('holds a reversed or ambiguous final pending without touching the recorded projection or line', async () => {
        prior(-4.2);
        await run(T0, nba);
        const forecast = await stored();
        expect(forecast.line).toBeDefined();
        const final = reprice(null);
        final.competitions[0].status.type = { name: 'STATUS_FINAL', state: 'post', completed: true };
        for (const c of final.competitions[0].competitors) c.score = c.homeAway === 'home' ? '101' : '110';
        const at = Date.parse(nba.date) + 3 * HOUR;
        for (const change of ['reverse', 'missing', 'team', 'replacement', 'phase', 'season', 'id', 'duplicate', 'boolean', 'negative', 'fraction']) {
            const event = structuredClone(final);
            const [a, b] = event.competitions[0].competitors;
            if (change === 'reverse') [a.homeAway, b.homeAway] = [b.homeAway, a.homeAway];
            if (change === 'missing') delete a.homeAway;
            if (change === 'team') a.team.id = b.id;
            if (change === 'replacement') a.id = b.id;
            if (change === 'phase') event.season.type = 3;
            if (change === 'season') event.season.year++;
            if (change === 'id') event.competitions[0].id = 'other';
            if (change === 'duplicate') event.competitions.push(event.competitions[0]);
            if (change === 'boolean') a.score = true;
            if (change === 'negative') a.score = '-2';
            if (change === 'fraction') a.score = '101.5';
            expect((await run(at, event)).settled, change).toBe(0);
            expect(await stored()).toEqual(forecast);
        }
        board.today.events = [final, structuredClone(final)];
        board.today.events[1].competitions[0].competitors[0].score = '100';
        expect((await runPredictionSnapshot('nba', () => at)).settled).toBe(0);
        expect(await stored()).toEqual(forecast);
        final.competitions[0].competitors.reverse();
        expect((await run(at, final)).settled).toBe(1);
        expect((await stored()).final).toMatchObject({ home: 101, away: 110 });
    });

    test('a line ESPN stops listing is kept, one that appears later is added, and the final keeps it', async () => {
        prior(-4.2);
        await run(T0, reprice(null));
        expect(await stored()).not.toHaveProperty('line');
        expect((await run(T0 + HOUR, nba)).recorded).toBe(1);
        expect((await run(T0 + 2 * HOUR, reprice(null))).recorded).toBe(0);
        const over = reprice(null);
        over.competitions[0].status.type = { name: 'STATUS_FINAL', state: 'post', completed: true };
        for (const c of over.competitions[0].competitors) c.score = c.homeAway === 'home' ? '101' : '110';
        expect((await run(Date.parse(nba.date) + 3 * HOUR, over)).settled).toBe(1);
        expect(await stored()).toMatchObject({ at: T0, line: { spread: 5.5, at: T0 + HOUR }, final: { home: 101, away: 110 } });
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
describe('every league (NFL, NBA, WNBA, MBB, WBB): the number its own pregame page shows', () => {
    test('one page per league, gated by path; seasons start at each league\'s first tracked one', () => {
        expect(['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'].map((l) => predictionTrackerPath(l as any)))
            .toEqual(['/predictions', '/nfl/predictions', '/nba/predictions', '/wnba/predictions', '/mbb/predictions', '/wbb/predictions']);
        expect(isPredictionTrackerPath('/nba/predictions/')).toBe(true);
        expect(isPredictionTrackerPath('/nba/predictionsx')).toBe(false);
        expect(isPredictionTrackerPath('/nba/game/1')).toBe(false);
        expect(trackedSeasons('nba', NOW).at(-1)).toBe(2027);  // 2026-27, the season under way at the deploy
        expect(trackedSeasons('wnba', NOW)).toEqual([2027]);   // 2026 ended before the deploy
        // a new season is offered by the calendar, before the config's last known one moves
        expect(trackedSeasons('nba', Date.parse('2027-10-20T00:00:00Z'))[0]).toBe(2028);
        expect(trackedSeasons('wnba', Date.parse('2028-05-20T00:00:00Z'))).toEqual([2028, 2027]);
        expect(trackedSeasons('nfl')).toEqual(trackedSeasons('cfb'));
    });

    test("a league records only while its pregame number is shown: the NFL's and basketball's flags gate it", () => {
        expect(pregameShown('cfb', {})).toBe(true);
        expect(pregameShown('nfl', { 'nfl-pregame-projection': 'on' })).toBe(true);
        expect(pregameShown('nfl', { 'nfl-pregame-projection': 'off' })).toBe(false);
        expect(pregameShown('mbb', { 'bball-pregame-projection': 'preview' })).toBe(true);
        expect(pregameShown('wnba', {})).toBe(false);
    });

    test("the NFL's projection: the slope set by the weaker team's games, none under four, as the pregame page", () => {
        const p = epaProjector('nfl', new Map([['10', { net: 0.15, games: 9 }], ['20', { net: 0.02, games: 6 }], ['30', { net: 0.1, games: 3 }], ['40', { net: 0.1, games: null }]]));
        const m = calculatePredictedPointMargin(0.02, 0.15, false, 'nfl', 6)!;
        expect(p('10', '20', false, 'g')).toEqual({ margin: m, pHome: calculatePredictedWinProb(m, 'nfl')! });
        expect(p('10', '30', false, 'g')).toBeNull();
        expect(p('10', '40', false, 'g')).toBeNull();
    });

    test('NFL snapshot: reads the games behind each rating and keeps only the season\'s own rows', async () => {
        board.summaries = new Map([[2026, [{ team_id: 10, season: 2026, net_adj_epa: 0.15, valid_games: 12 }, { team_id: 20, season: 2026, net_adj_epa: 0.0, valid_games: 12 },
            { team_id: 30, season: 2025, net_adj_epa: 0.3, valid_games: 17 }]]]);
        board.events = [event('301', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre' }), event('302', { home: '10', away: '30', date: '2026-11-28T20:00:00Z', state: 'pre' })];
        expect(await runPredictionSnapshot('nfl', () => NOW)).toEqual({ recorded: 1, settled: 0 });
        expect(board.summaryArgs[0]).toMatchObject({ league: 'nfl', withGames: true });
        const [r] = await listPredictions('nfl', 2026);
        expect(r).toMatchObject({ league: 'nfl', gameId: '301', week: 14 });
        expect(r.margin).toBeCloseTo(calculatePredictedPointMargin(0.0, 0.15, false, 'nfl', 12)!, 9);
    });

    test('a switched opponent or duplicate rated prior cannot create a new forecast', async () => {
        const { prior, header } = capturedFinals[0];
        const pre = event(header.id, { home: String(prior.home_team_id), away: String(prior.away_team_id),
            date: header.competitions[0].date, state: 'pre', season: 2027, neutral: true });
        board.today.events = [pre];
        for (const priors of [[{ ...prior, away_team_id: prior.home_team_id }], [{ ...prior, away_team_id: undefined }],
            [{ ...prior, rated_home_prob: '  ' }], [{ ...prior, rated_home_prob: false }], [{ ...prior, exp_home_margin: '0x40' }],
            [prior, prior], [prior]]) {
            board.priors = priors;
            const recorded = priors.length === 1 && priors[0] === prior ? 1 : 0;
            expect((await runPredictionSnapshot('mbb', () => NOW)).recorded).toBe(recorded);
        }
    });

    test('college basketball: the pregame card\'s numbers for every D-I game, settled from the day before once ESPN\'s day turns over', async () => {
        board.priors = [
            { game_id: 501, away_team_id: 20, home_team_id: 10, exp_home_margin: 4.5, rated_home_prob: 0.66 },
            { game_id: 502, away_team_id: 20, home_team_id: 99, exp_home_margin: 2, rated_home_prob: 0.6 },  // its home side is not ESPN's: no card, no record
            { game_id: 503, away_team_id: 40, home_team_id: 30, exp_home_margin: null, rated_home_prob: null },  // a side yet to play: no card
        ];
        board.today.events = [
            event('501', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 }),
            event('502', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 }),
            event('503', { home: '30', away: '40', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 }),
            event('504', { home: '30', away: '40', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2026 }),  // before the first tracked season
        ];
        board.priors.push({ game_id: 504, away_team_id: 40, home_team_id: 30, exp_home_margin: 2, rated_home_prob: 0.6 });
        expect(await runPredictionSnapshot('mbb', () => NOW)).toEqual({ recorded: 1, settled: 0 });
        expect(board.dayArgs[0]).toEqual(['mbb', null, { group: '50' }]);
        // nothing recorded was waiting for a final off today's board: no day-before read
        expect(board.dayArgs).toHaveLength(1);
        expect(board.priorQueries).toHaveLength(1);
        expect(board.priorQueries[0]).toMatchObject({ source: 'mbb', table: 'rated_priors', q: { season: '2027', select: 'game_id,home_team_id,away_team_id,exp_home_margin,rated_home_prob' } });
        const list = await listPredictions('mbb', 2027);
        expect(list).toHaveLength(1);
        const [r] = list;
        expect(r).toMatchObject({ league: 'mbb', gameId: '501', margin: 4.5, pHome: 0.66, week: null, basis: 2027, season: 2027 });
        // the next day: today's board has moved on and the game is final on the day before
        // 506 is on both boards, 'pre' today: recorded from today's; 505 is still 'pre' on the day before (postponed):
        // never recorded from that board
        board.priors.push({ game_id: 505, away_team_id: 20, home_team_id: 10, exp_home_margin: 1, rated_home_prob: 0.55 }, { game_id: 506, away_team_id: 40, home_team_id: 30, exp_home_margin: 3, rated_home_prob: 0.62 });
        const g506 = (state: 'pre' | 'in' | 'post') => event('506', { home: '30', away: '40', date: '2026-11-29T23:00:00Z', state, season: 2027 });
        board.today = { day: '2026-11-29', events: [g506('pre')], degraded: false };
        board.before = { day: '2026-11-28', events: [event('501', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'post', hs: 70, as: 61, season: 2027 }),
            event('505', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 }), g506('pre')], degraded: false };
        expect(await runPredictionSnapshot('mbb', () => NOW + 9 * HOUR)).toEqual({ recorded: 1, settled: 1 });
        // never held a day: a copy read while a late game was on would never show its final
        expect(board.dayArgs.at(-1)).toEqual(['mbb', '20261128', { group: '50' }]);
        expect((await listPredictions('mbb', 2027)).map((r) => [r.gameId, r.final?.home ?? null])).toEqual(expect.arrayContaining([['501', 70], ['506', null]]));
        expect(await listPredictions('mbb', 2027)).toHaveLength(2);
    });

    test("the pros read the rated prior's columns (the card's number), one board a day; an unavailable board records nothing", async () => {
        board.priors = [{ game_id: 601, home_team_id: 10, wp_prior_exp_home_margin: -3.2, wp_prior_home_prob: 0.39 }];
        board.today.events = [event('601', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 })];
        expect(await runPredictionSnapshot('nba', () => NOW)).toEqual({ recorded: 1, settled: 0 });
        expect(board.dayArgs[0]).toEqual(['nba', null, {}]);
        expect(board.priorQueries[0].q.select).toBe('game_id,home_team_id,wp_prior_exp_home_margin,wp_prior_home_prob');
        expect((await listPredictions('nba', 2027))[0]).toMatchObject({ margin: -3.2, pHome: 0.39 });
        board.today = { day: '2026-11-28', events: [], degraded: true };
        await expect(runPredictionSnapshot('nba', () => NOW)).rejects.toThrow(/unavailable/);
    });

    test('basketball scores group by month (Eastern), in order', () => {
        const bb = (kickoff: string) => rec({ league: 'mbb', week: null, kickoff, pHome: 0.7, margin: 5, hs: 70, as: 60, at: Date.parse(kickoff) - HOUR });
        const s = scorePredictions([bb('2026-12-02T00:30:00Z'), bb('2026-11-20T23:00:00Z'), bb('2026-12-15T01:00:00Z')]);
        // 2026-12-02 00:30Z is the evening of Dec 1 in New York: December
        expect(s.byWeek.map((w) => [w.label, w.scored])).toEqual([['Nov 2026', 1], ['Dec 2026', 2]]);
    });

    test('a league page: its own path, the season named as a basketball season, redirects to itself; flag off, 404', async () => {
        board.priors = [{ game_id: 701, home_team_id: 10, wp_prior_exp_home_margin: 6, wp_prior_home_prob: 0.7 }];
        board.today.events = [event('701', { home: '10', away: '20', date: '2026-11-28T20:00:00Z', state: 'pre', season: 2027 })];
        await runPredictionSnapshot('nba', () => NOW);
        const html = await render('../src/pages/nba/predictions.astro', '/nba/predictions?season=2027', { preview: true, league: 'nba' });
        expect(html).toContain('2026-27');
        expect(html).toContain('recorded before tip-off');
        expect(html).toContain('href="/nba/game/701"');
        expect(html).not.toContain('Net Adj EPA');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import('../src/pages/nba/predictions.astro');
        const res = await container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/nba/predictions?season=2026'), locals: { preview: true, league: 'nba' } as any });
        expect(res.status).toBe(301);
        expect(res.headers.get('Location')).toBe('/nba/predictions');
        const ctx: any = { request: new Request('https://gameonpaper.com/nba/predictions'), locals: {}, cache: { set: () => {} }, redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }) };
        const go = async (path: string) => { let to: string | undefined; await (onRequest as any)({ ...ctx, request: new Request(`https://gameonpaper.com${path}`), locals: {} }, async (x?: string) => { to = x; return new Response('ok'); }); return to; };
        // the leagues public, so only the tracker's gates can answer 404
        const saved = { ...FLAGS };
        FLAGS.nba = 'on'; FLAGS.mbb = 'on'; FLAGS['bball-pregame-projection'] = 'on';
        try {
            expect(await go('/nba/predictions')).toBe('/404');  // the tracker in preview
            // the tracker on but the league's pregame number hidden: the page would list what the game pages hide, so 404
            FLAGS['prediction-tracker'] = 'on'; FLAGS['bball-pregame-projection'] = 'preview';
            expect(await go('/mbb/predictions')).toBe('/404');
            expect(await go('/predictions')).toBeUndefined();
            FLAGS['bball-pregame-projection'] = 'on';
            expect(await go('/mbb/predictions')).toBeUndefined();
        } finally { Object.assign(FLAGS, saved); }
    }, 60_000);
});
