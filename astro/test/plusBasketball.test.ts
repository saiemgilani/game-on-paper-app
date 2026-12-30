/**
 * ACC-2026-0360: Plus's CSV export and My teams on the basketball pages. The CSVs are built from real NBA game 401766458
 * (fixtures/nba/game_401766458_processor.json, ATL @ ORL, and the same game's Data API rows, _api.json); the export
 * route and its game loader read through mocked Data API / ESPN / processor calls; nothing reaches a network.
 */
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('astro:env/server', () => ({ getSecret: () => 'test' }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/nba/${name}`, import.meta.url)).toString());
const PROCESSOR = fixture('game_401766458_processor.json');
const API_ROWS = fixture('game_401766458_api.json');
const GAME_ID = '401766458';

// what each source answers for this game; tests change it and beforeEach puts it back
const src = vi.hoisted(() => ({ schedule: null as any, rows: null as any, espn: null as any, processor: null as any, calls: [] as string[] }));
vi.mock('../src/resources/nbaGames', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaGames')>()),
    retrieveNbaSchedule: async () => { src.calls.push('schedule'); return src.schedule; },
    retrieveNbaGameRows: async () => { src.calls.push('rows'); return src.rows; },
    retrieveNbaProcessedGame: async (...a: unknown[]) => {
        src.calls.push(`processor:${a.slice(1, 3).join(':')}`);
        if (src.processor instanceof Error) throw src.processor;
        return src.processor;
    },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveGamePageGuarded: async () => { src.calls.push('espn'); return src.espn; },
}));

import { memEnv, PRO_BUCKET } from './helpers/memKV';
import { fromDataApi, fromProcessor } from '../src/resources/nbaGame';
import { ProcessorError } from '../src/resources/python';
import { retrieveBasketballGameAsPage } from '../src/routes/basketball/game';
import { BBALL_EXPORT_FLAG, BBALL_MY_TEAMS_FLAG, BBALL_PLAYS_CSV_COLUMNS, BOX_CSV_COLUMNS, bballBoxCsv, bballPlaysCsv, parseSavedTeams, plusPieceLive, SAVED_TEAM_LEAGUES } from '../src/utils/plus';
import { readSavedState, writeSavedTeams } from '../src/resources/plus';
import { SESSION } from './helpers/memKV';

const espnPage = (completed: boolean, name = completed ? 'STATUS_FINAL' : 'STATUS_IN_PROGRESS') =>
    ({ page: { gamepackageJSON: { header: { competitions: [{ date: new Date(Date.now() - 3_600_000).toISOString(), status: { type: { completed, name, state: completed ? 'post' : 'in' } } }] } } }, regressed: false });
const plusRow = () => ({ tier: 'plus', expires: new Date(Date.now() + 30 * 86_400_000).toISOString() });

beforeEach(() => {
    src.schedule = null; src.rows = null; src.espn = espnPage(true); src.processor = PROCESSOR; src.calls = [];
    PRO_BUCKET.m.clear();
    SESSION.m.clear();
});

/** RFC 4180 rows (a quoted cell may hold commas, quotes and line breaks). */
function parseCsv(text: string): string[][] {
    const rows: string[][] = [];
    let row: string[] = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quoted) {
            if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
        } else if (c === '"') quoted = true;
        else if (c === ',') { row.push(cell); cell = ''; }
        else if (c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
        else cell += c;
    }
    return rows;
}

describe('the basketball CSVs', () => {
    const game = fromProcessor(PROCESSOR, 'nba');

    test('plays: one row per play in the game\'s order, its columns, the team abbreviation and the win probability', () => {
        const rows = parseCsv(bballPlaysCsv(game, GAME_ID));
        expect(rows[0]).toEqual([...BBALL_PLAYS_CSV_COLUMNS]);
        expect(rows.length - 1).toBe(game.plays.length);
        const col = (r: string[], name: string) => r[BBALL_PLAYS_CSV_COLUMNS.indexOf(name as any)];
        // the fixture's first made field goal: Okongwu's alley-oop for Atlanta, 2-0
        const i = game.plays.findIndex((p) => /alley oop dunk/i.test(p.text));
        const r = rows[i + 1];
        expect(col(r, 'game_id')).toBe(GAME_ID);
        expect(col(r, 'team')).toBe(game.away.team.abbreviation);
        expect(col(r, 'description')).toBe(game.plays[i].text);
        expect(col(r, 'away_score')).toBe('2');
        expect(col(r, 'scoring_play')).toBe('true');
        expect(Number(col(r, 'home_win_prob'))).toBeCloseTo(0.5857, 4);
        expect(Number(col(r, 'wp_delta'))).toBeCloseTo(-0.0447, 4);
        expect([col(r, 'x'), col(r, 'y')]).toEqual(['0', '20']);
        // a play with no team (a period start) has empty team cells, never "null"
        const k = game.plays.findIndex((p) => p.teamId == null);
        if (k >= 0) expect([col(rows[k + 1], 'team_id'), col(rows[k + 1], 'team')]).toEqual(['', '']);
    });

    test('a description that looks like a formula leaves as text', () => {
        const g = { ...game, plays: [{ ...game.plays[0], text: '=cmd|"/c calc"!A1' }] };
        expect(bballPlaysCsv(g, GAME_ID)).toContain(`"'=cmd|""/c calc""!A1"`);
    });

    test('box: tidy, both teams, team box, rates and every player line, names in the player column', () => {
        const rows = parseCsv(bballBoxCsv(game, GAME_ID));
        expect(rows[0]).toEqual([...BOX_CSV_COLUMNS]);
        const body = rows.slice(1);
        expect(new Set(body.map((r) => r[1]))).toEqual(new Set(['team', 'rates', 'player']));
        expect(new Set(body.map((r) => r[3]))).toEqual(new Set([game.home.team.abbreviation, game.away.team.abbreviation]));
        const pts = body.find((r) => r[1] === 'team' && r[3] === game.home.team.abbreviation && r[5] === 'team_score');
        expect(pts?.[6]).toBe(String(game.home.box!.team_score));
        const player = game.home.players.find((p) => p.points != null)!;
        expect(body.find((r) => r[1] === 'player' && r[4] === player.name && r[5] === 'points')?.[6]).toBe(String(player.points));
        // the page's drawing fields never leave: no headshot URLs, no duplicate name rows
        expect(body.some((r) => ['headshot', 'name', 'short_name', 'team_id'].includes(r[5]))).toBe(false);
        expect(body.every((r) => r[0] === GAME_ID)).toBe(true);
    });

    test('the Data API final exports the same sections (no processor-only splits)', () => {
        const rows = parseCsv(bballBoxCsv(fromDataApi(API_ROWS, 'nba'), GAME_ID)).slice(1);
        expect(new Set(rows.map((r) => r[1]))).toEqual(new Set(['team', 'rates', 'player']));
    });

    test('a processor payload carrying splits and expected rows keeps the same sections, so the file\'s shape never depends on the source', () => {
        const side = (s: any) => ({ ...s, splits: { clutch_pts: 7 }, expected: { xpts: 101.2 }, players: s.players.map((p: any) => ({ ...p, split: { clutch_pts: 2 } })) });
        const rows = parseCsv(bballBoxCsv({ away: side(game.away), home: side(game.home) }, GAME_ID)).slice(1);
        expect(new Set(rows.map((r) => r[1]))).toEqual(new Set(['team', 'rates', 'player']));
        expect(rows.some((r) => ['clutch_pts', 'xpts'].includes(r[5]))).toBe(false);
    });
});

describe('retrieveBasketballGameAsPage: the game the page renders', () => {
    test('an ingested final that passes the sanity gate comes from the Data API, with no ESPN or processor call', async () => {
        src.schedule = { status_type_completed: true }; src.rows = API_ROWS;
        const g = await retrieveBasketballGameAsPage(GAME_ID, 'nba');
        expect(g?.source).toBe('data_api');
        expect(src.calls).toEqual(['schedule', 'rows']);
    });

    test('a final whose rows fail the gate, or that is not ingested, goes to the processor under the page\'s TTL', async () => {
        src.schedule = { status_type_completed: true }; src.rows = { ...API_ROWS, pbp: [] };
        expect((await retrieveBasketballGameAsPage(GAME_ID, 'nba'))?.source).toBe('processor');
        expect(src.calls.slice(-2)).toEqual(['espn', expect.stringMatching(/^processor:\d+:nba$/)]);
        src.calls = []; src.schedule = null;
        expect((await retrieveBasketballGameAsPage(GAME_ID, 'wbb'))?.source).toBe('processor');
        expect(src.calls).toEqual(['schedule', 'espn', expect.stringMatching(/^processor:\d+:wbb$/)]);
    });

    test('before the tip, postponed, or no plays yet: nothing to export; an ESPN outage throws', async () => {
        for (const name of ['STATUS_SCHEDULED', 'STATUS_POSTPONED']) {
            src.espn = espnPage(false, name); src.calls = [];
            expect(await retrieveBasketballGameAsPage(GAME_ID, 'nba'), name).toBeNull();
            expect(src.calls.some((c) => c.startsWith('processor')), name).toBe(false);
        }
        src.espn = espnPage(false); src.processor = new ProcessorError(404, 'no plays');
        expect(await retrieveBasketballGameAsPage(GAME_ID, 'nba')).toBeNull();
        src.espn = espnPage(true);  // a final's 404 is a broken payload, never "no plays"
        await expect(retrieveBasketballGameAsPage(GAME_ID, 'nba')).rejects.toThrow();
        src.espn = { page: null, fetchFailed: true, regressed: false };
        await expect(retrieveBasketballGameAsPage(GAME_ID, 'nba')).rejects.toThrow('ESPN unavailable');
        src.espn = { page: null, regressed: false };
        expect(await retrieveBasketballGameAsPage(GAME_ID, 'nba')).toBeNull();
        // a cached pregame page served through an outage may be stale (the game may have tipped): an outage, not "not yet"
        src.espn = { ...espnPage(false, 'STATUS_SCHEDULED'), fetchFailed: true };
        await expect(retrieveBasketballGameAsPage(GAME_ID, 'nba')).rejects.toThrow('ESPN unavailable');
    });
});

describe('the export route, basketball', () => {
    const on = (...flags: string[]) => Object.fromEntries(['gop-plus', ...flags].map((f) => [f, true]));
    const call = async (league: string, file: string, flagOverrides: Record<string, boolean>, plus: unknown = { email: 'fan@example.com', ...plusRow() }, request?: Request) => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        return (GET as any)({ params: { league, id: GAME_ID, file }, locals: { plus, flagOverrides }, request }) as Promise<Response>;
    };

    const exportGame = (signal: AbortSignal, method = 'GET', file = 'plays.csv') =>
        call('nba', file, on('nba', BBALL_EXPORT_FLAG), undefined, new Request('https://example.test/', { method, signal }));
    const usage = () => JSON.parse([...PRO_BUCKET.m.values()][0].v).n;

    test('HEAD offers the attachment metadata without a read or quota debit', async () => {
        const res = await exportGame(new AbortController().signal, 'HEAD');
        expect(res.headers.get('Content-Disposition')).toContain('gop-nba-401766458-plays.csv');
        expect(res.body).toBeNull();
        expect(src.calls).toEqual([]);
        expect(PRO_BUCKET.m.size).toBe(0);
    });

    test('an abandoned request never opens a game or takes a slot', async () => {
        const res = await exportGame(AbortSignal.abort());
        expect(res.status).toBe(499);
        expect(res.body).toBeNull();
        expect(src.calls).toEqual([]);
        expect(PRO_BUCKET.m.size).toBe(0);
    });

    test('a disconnect during a successful claim restores the slot before processing', async ({ onTestFinished }) => {
        const controller = new AbortController();
        const plus = await import('../src/resources/plus');
        const claim = plus.claimExport;
        const spy = vi.spyOn(plus, 'claimExport').mockImplementationOnce(async (...args) => {
            const result = await claim(...args);
            controller.abort();
            return result;
        });
        onTestFinished(() => { spy.mockRestore(); });
        expect((await exportGame(controller.signal)).status).toBe(499);
        expect(src.calls).toEqual([]);
        expect(usage()).toBe(0);
    });

    test('a disconnect during processing returns the slot without sending a file', async ({ onTestFinished }) => {
        const controller = new AbortController();
        const spy = vi.spyOn(await import('../src/routes/basketball/game'), 'retrieveBasketballGameAsPage').mockImplementationOnce(async () => {
            controller.abort();
            return fromDataApi(API_ROWS, 'nba');
        });
        onTestFinished(() => { spy.mockRestore(); });
        const result = await exportGame(controller.signal);
        expect(result.status).toBe(499);
        expect(result.body).toBeNull();
        expect(usage()).toBe(0);
    });

    test('wrong-game rows cannot be relabelled as the requested game, or consume an export', async ({ onTestFinished }) => {
        const result = { ...fromDataApi(API_ROWS, 'nba'), id: '401766459' };
        const spy = vi.spyOn(await import('../src/routes/basketball/game'), 'retrieveBasketballGameAsPage').mockResolvedValueOnce(result);
        onTestFinished(() => { spy.mockRestore(); });
        expect((await exportGame(new AbortController().signal)).status).toBe(503);
        expect(usage()).toBe(0);
    });

    test('plays without box rows do not spend a slot on a header-only box', async ({ onTestFinished }) => {
        const result = fromDataApi(API_ROWS, 'nba');
        for (const side of [result.home, result.away]) Object.assign(side, { box: null, rates: null, players: [] });
        const spy = vi.spyOn(await import('../src/routes/basketball/game'), 'retrieveBasketballGameAsPage').mockResolvedValueOnce(result);
        onTestFinished(() => { spy.mockRestore(); });
        expect((await exportGame(new AbortController().signal, 'GET', 'box.csv')).status).toBe(404);
        expect(usage()).toBe(0);
    });

    test('a 404 unless the league and bball-csv-export are both on for the viewer; nothing is read or counted', async () => {
        for (const flags of [on(), on('nba'), on(BBALL_EXPORT_FLAG), on('wnba', BBALL_EXPORT_FLAG)]) {
            expect((await call('nba', 'plays.csv', flags)).status, JSON.stringify(flags)).toBe(404);
        }
        expect(src.calls).toEqual([]);
        expect(PRO_BUCKET.m.size).toBe(0);
    });

    test('a basketball id shorter than six digits is a 404 before any read or count', async () => {
        const { GET } = await import('../src/pages/plus/export/[league]/[id]/[file].ts');
        const res = await (GET as any)({ params: { league: 'nba', id: '12345', file: 'plays.csv' }, locals: { plus: { email: 'fan@example.com', ...plusRow() }, flagOverrides: on('nba', BBALL_EXPORT_FLAG) } });
        expect(res.status).toBe(404);
        expect(src.calls).toEqual([]);
        expect(PRO_BUCKET.m.size).toBe(0);
    });

    test('a subscriber gets the CSV as an attachment, never cached; a non-subscriber a 403', async () => {
        const flags = on('nba', BBALL_EXPORT_FLAG);
        const plays = await call('nba', 'plays.csv', flags);
        expect(plays.status).toBe(200);
        expect(plays.headers.get('Content-Type')).toContain('text/csv');
        expect(plays.headers.get('Cache-Control')).toBe('no-store');
        expect(plays.headers.get('Content-Disposition')).toContain(`gop-nba-${GAME_ID}-plays.csv`);
        const playRows = parseCsv(await plays.text());
        expect(playRows[0]).toEqual([...BBALL_PLAYS_CSV_COLUMNS]);
        expect(playRows.length - 1).toBe(fromProcessor(PROCESSOR, 'nba').plays.length);  // one data row per play, not a header alone
        const box = await call('nba', 'box.csv', flags);
        const boxRows = parseCsv(await box.text());
        expect(boxRows[0]).toEqual([...BOX_CSV_COLUMNS]);
        expect(new Set(boxRows.slice(1).map((r) => r[1]))).toEqual(new Set(['team', 'rates', 'player']));
        expect((await call('nba', 'plays.csv', flags, null)).status).toBe(403);
    });

    test('quota outages are retryable, private and stop before basketball processing', async () => {
        const read = vi.spyOn(PRO_BUCKET, 'get').mockRejectedValueOnce(new Error('private detail'));
        try {
            const res = await call('nba', 'plays.csv', on('nba', BBALL_EXPORT_FLAG));
            expect(res.status).toBe(503);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
            expect(res.headers.get('Retry-After')).toBe('30');
            expect(await res.text()).not.toContain('private detail');
            expect(src.calls).toEqual([]);
            expect(PRO_BUCKET.m.size).toBe(0);
        } finally { read.mockRestore(); }
    });

    test('no plays gives the slot back; a processor failure is a 503 and gives it back too', async () => {
        const flags = on('mbb', BBALL_EXPORT_FLAG);
        src.espn = espnPage(false, 'STATUS_SCHEDULED');
        expect((await call('mbb', 'plays.csv', flags)).status).toBe(404);
        src.espn = espnPage(true); src.processor = new Error('down');
        expect((await call('mbb', 'plays.csv', flags)).status).toBe(503);
        const [counter] = [...PRO_BUCKET.m.values()];
        expect(JSON.parse(counter.v).n).toBe(0);
    });
});

describe('My teams, every league', () => {
    test('parse keeps a list per SAVED_TEAM_LEAGUES league, basketball included (college ids are ESPN\'s)', () => {
        const parsed = parseSavedTeams({ nba: ['13', 13, 'x'], mbb: ['150', '2509'], wbb: '1', extra: ['1'] });
        expect(Object.keys(parsed)).toEqual([...SAVED_TEAM_LEAGUES]);
        expect(parsed.nba).toEqual(['13']);
        expect(parsed.mbb).toEqual(['150', '2509']);
        expect(parsed.wbb).toEqual([]);
    });

    test('a basketball save writes its own key only and reads back with the others', async () => {
        await writeSavedTeams('a@example.com', { cfb: ['333'] });
        await writeSavedTeams('a@example.com', { nba: ['13'] });
        expect([...SESSION.m.keys()].sort()).toEqual(['plus:teams:a@example.com:cfb', 'plus:teams:a@example.com:nba']);
        const state = await readSavedState('a@example.com');
        expect(state.set).toEqual(['cfb', 'nba']);
        expect(state.teams.nba).toEqual(['13']);
        expect(state.teams.wnba).toEqual([]);
    });

    test('plusPieceLive: college football always, the NFL with its site, basketball with its site and its own flag', () => {
        const only = (...f: string[]) => (x: string) => f.includes(x);
        expect(plusPieceLive('cfb', BBALL_MY_TEAMS_FLAG, only())).toBe(true);
        expect(plusPieceLive('nfl', BBALL_MY_TEAMS_FLAG, only('nfl'))).toBe(true);
        expect(plusPieceLive('nba', BBALL_MY_TEAMS_FLAG, only('nba'))).toBe(false);
        expect(plusPieceLive('nba', BBALL_MY_TEAMS_FLAG, only(BBALL_MY_TEAMS_FLAG))).toBe(false);
        expect(plusPieceLive('nba', BBALL_MY_TEAMS_FLAG, only('nba', BBALL_MY_TEAMS_FLAG))).toBe(true);
        expect(plusPieceLive('nba', BBALL_MY_TEAMS_FLAG, only('nba', BBALL_EXPORT_FLAG))).toBe(false);
    });
});

void memEnv;
