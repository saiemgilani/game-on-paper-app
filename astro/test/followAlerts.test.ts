// Alerts for a followed team or player ('follow-alerts', ACC-2026-0612): what changed, on two real days of each injury
// report and two real weeks of ratings, and the pass that sends it. The routes and the browser: followAlerts.routes.test.ts
// and followAlertsClient.test.ts.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const rows = vi.hoisted(() => ({ read: async (_table: string, _query: Record<string, string>): Promise<any[]> => [], ratings: async (): Promise<any[]> => [] }));
vi.mock('cloudflare:workers', () => ({ env: {} }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...await orig<object>(), retrieveRowsFrom: async (_s: string, table: string, q: Record<string, string>) => rows.read(table, q),
}));
vi.mock('../src/resources/rankings', async (orig) => ({ ...await orig<object>(), retrieveCfbRatingsByWeek: async () => rows.ratings() }));

import { subscriptionId } from '../src/utils/webPush';
import { detectEvents } from '../src/resources/followAlerts';
import {
    alertsFor, alertTypes, ALERT_LEAGUES, emptyState, followPath, followSendingOn, highEvent, MAX_ALERT_FOLLOWS, MAX_DEVICES, parseAlerts, parseFollow, parseState, PENDING_MAX_MS,
    ratingEvents, runFollowAlerts, seasonHighs, statusEvents, withDevice, withFollow, withoutDevice,
    type AlertDoc, type AlertEvents, type AlertState, type Follow, type InjuryRow, type RankRow,
} from '../src/utils/followAlerts';

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const real = gz('follow-alerts');
const days = (lg: string): [InjuryRow[], InjuryRow[]] => {
    const { from, to } = real.expected[lg];
    return [real[lg].filter((r: InjuryRow) => r.as_of_date === from), real[lg].filter((r: InjuryRow) => r.as_of_date === to)];
};
// the RFC 8291 example's browser keys
const P256 = 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', AUTH = 'BTBZMqHH6r4Tts7J_aSIgg';
const device = (n: number | string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, p256dh: P256, auth: AUTH });
const follow = (o: Partial<Follow> = {}): Follow => ({ league: 'nba', kind: 'player', id: '1629008', name: 'Michael Porter Jr.', on: ['status'], ...o });

describe('the record', () => {
    test('a follow is kept only as this site offers it', () => {
        expect(parseFollow({ ...follow(), on: ['high', 'status', 'rating', 'x'] })).toEqual(follow({ on: ['status', 'high'] }));
        expect(parseFollow({ ...follow(), name: ' <b>A\u0000</b> ' })?.name).toBe('bA/b');
        for (const bad of [{ league: 'nhl' }, { kind: 'coach' }, { id: '../x' }, { id: '' }, { name: '' }, { on: 'status' }, { league: 'mbb', kind: 'team' }])
            expect(parseFollow({ ...follow(), ...bad }), JSON.stringify(bad)).toBeNull();
        expect(parseFollow(null)).toBeNull();
    });
    test('a malformed target or unknown option cannot silently remove a saved follow', () => {
        for (const id of [0, '0', [1629008]]) expect(parseFollow({ ...follow(), id })).toBeNull();
        expect(parseFollow({ ...follow(), on: ['unknown'] })).toBeNull();
        expect(parseFollow({ ...follow(), on: [] })?.on).toEqual([]);
    });
    test('unticking everything removes it, changing it keeps its place, and a full list refuses a new one', () => {
        let doc: AlertDoc = { follows: [], devices: [] };
        for (let i = 1; i <= MAX_ALERT_FOLLOWS; i++) doc = withFollow(doc, follow({ id: String(i) }))!;
        expect(withFollow(doc, follow({ id: '999' }))).toBeNull();
        const changed = withFollow(doc, follow({ id: '3', on: ['high'] }))!;
        expect(changed.follows).toHaveLength(MAX_ALERT_FOLLOWS);
        expect(changed.follows[2]).toEqual(follow({ id: '3', on: ['high'] }));
        expect(withFollow(doc, follow({ id: '3', on: [] }))!.follows.map((f) => f.id)).not.toContain('3');
        expect(withFollow(doc, follow({ id: '999', on: [] }))!.follows).toHaveLength(MAX_ALERT_FOLLOWS);
    });
    test('the newest browsers are kept, one entry each, and the record survives its own round trip', () => {
        let doc: AlertDoc = { follows: [follow()], devices: [] };
        for (const n of [1, 2, 3, 1, 4, 5, 6]) doc = withDevice(doc, device(n));
        expect(doc.devices).toEqual([3, 1, 4, 5, 6].map(device));
        expect(doc.devices).toHaveLength(MAX_DEVICES);
        expect(parseAlerts(JSON.parse(JSON.stringify(doc)))).toEqual(doc);
        expect(withoutDevice(doc, device(1).endpoint).devices).toEqual([3, 4, 5, 6].map(device));
        expect(parseAlerts({ follows: [{ league: 'nba' }], devices: [{ endpoint: 'https://evil.example/x' }] })).toEqual({ follows: [], devices: [] });
        expect(parseAlerts('junk')).toEqual({ follows: [], devices: [] });
    });
    test('each follow links its own page', () => {
        const to = (f: Partial<Follow>) => followPath(follow(f), (lg, id) => (id === '2' ? `/${lg}/teams/BOS` : null));
        expect(to({})).toBe('/nba/players/1629008');
        expect(to({ league: 'cfb', id: '4431452' })).toBe('/players/4431452');
        expect(to({ league: 'nfl', kind: 'team', id: '21' })).toBe('/nfl/team/21');
        expect(to({ league: 'cfb', kind: 'team', id: '228' })).toBe('/team/228');
        expect(to({ kind: 'team', id: '2' })).toBe('/nba/teams/BOS');
        expect(to({ kind: 'team', id: '9999' })).toBe('/nba');
    });
    test('no league offers a label the control lacks', () => {
        for (const lg of ALERT_LEAGUES) expect(alertTypes(lg, 'player').length, lg).toBeGreaterThan(0);
        expect(alertTypes('mbb', 'team')).toEqual([]);
        expect(alertTypes('nhl', 'team')).toEqual([]);
    });
});

describe('what changed, on real data', () => {
    test.each(['nba', 'nfl', 'wnba'] as const)('%s: the players and teams whose status changed, and no one else', (lg) => {
        const events = statusEvents(lg, ...days(lg), (id) => id)!;
        const ids = (kind: string) => Object.keys(events).filter((k) => k.startsWith(`${lg}:${kind}:`)).map((k) => k.split(':')[2]).toSorted();
        expect(ids('player')).toEqual(real.expected[lg].ids.toSorted());
        expect(ids('team')).toHaveLength(real.expected[lg].teams);
        expect(Object.values(events).filter((t) => /undefined|null|NaN|active/i.test(t))).toEqual([]);
    });
    test('the words for a new status, a changed one and leaving the report', () => {
        const nfl = statusEvents('nfl', ...days('nfl'), (id) => id)!, nba = statusEvents('nba', ...days('nba'), (id) => id)!;
        expect(nfl['nfl:player:3672833:status']).toBe('Off the injury report, was questionable');
        expect(nfl['nfl:player:3127294:status']).toMatch(/^Now injured reserve( \(.+\))?, was questionable$/);
        expect(nba['nba:player:3945274:status']).toMatch(/^Now out( \(.+\))?, was day-to-day$/);
        expect(nba['nba:team:13:status']).toMatch(/^Injury report: .+ out/);
    });
    test('the same day twice is no news, half a report is no report, and a player without a page still counts for the team', () => {
        const [a, b] = days('nba');
        expect(statusEvents('nba', b, b, (id) => id)).toEqual({});
        expect(statusEvents('nba', a, b.slice(0, 10), (id) => id)).toBeNull();
        const none = Object.keys(statusEvents('nba', a, b, () => null)!);
        expect(none.length).toBe(real.expected.nba.teams);
        expect(none.every((k) => k.startsWith('nba:team:'))).toBe(true);
    });
    test('college ratings: the teams that moved 15 places or more in week 9 of 2025', () => {
        const ev = ratingEvents('cfb', real.cfb as RankRow[]);
        expect(Object.keys(ev).map((k) => k.split(':')[2]).toSorted()).toEqual(real.expected.cfb.ids.toSorted());
        expect(ev['cfb:team:193:rating']).toBe('Up 22 places this week to No. 89 in our ratings');
        expect(ev['cfb:team:36:rating']).toBe('Down 21 places this week to No. 115 in our ratings');
        expect(ratingEvents('cfb', (real.cfb as RankRow[]).map((r) => ({ ...r, week: r.week - 5 })))).toEqual({});
        expect(ratingEvents('cfb', (real.cfb as RankRow[]).filter((r) => r.week === 9))).toEqual({});
    });
    test('duplicated injury rows cannot make a truncated report look complete', () => {
        for (const league of ['nba', 'wnba'] as const) {
            const [a, b] = days(league);
            expect(statusEvents(league, a, Array(a.length).fill(b[0]), id => id)).toBeNull();
        }
    });
    test('a broken points count preserves the other season highs', () => {
        const game = gz('game-logs-player-nba-2026').box[0];
        for (const points of [true, ' ', -1, 32.5, [55]]) {
            const high = seasonHighs('nba', 2026, [{ ...game, points }]);
            expect(high.games).toBe(1);
            expect(high.best.pts).toBeUndefined();
            expect(high.best).toEqual(seasonHighs('nba', 2026, [{ ...game, points: null }]).best);
        }
    });
    test('season highs walk a real NBA season: every game that beats the earlier ones, and only those', () => {
        const games = (gz('game-logs-player-nba-2026').box as any[]);
        let was = seasonHighs('nba', 2026, []), best = { points: 0, rebounds_total: 0, assists: 0 } as Record<string, number>;
        let news = 0;
        games.forEach((g, i) => {
            const now = seasonHighs('nba', 2026, games.slice(0, i + 1)), said = highEvent('nba', was, now);
            const beat = [['points', 10], ['rebounds_total', 8], ['assists', 6]].filter(([c, floor]) => g[c] > best[c as string] && g[c] >= floor);
            expect(!!said, `game ${i + 1}`).toBe(i >= 5 && beat.length > 0);
            if (said) { news++; for (const [c] of beat) expect(said).toContain(String(g[c as string])); }
            for (const c of Object.keys(best)) best[c] = Math.max(best[c], g[c]);
            was = now;
        });
        expect(news).toBeGreaterThan(0);
        expect(was.games).toBe(new Set(games.map((g) => g.game_id)).size);
        expect(highEvent('nba', undefined, was)).toBeNull();
        expect(highEvent('nba', { ...was, season: 2025, games: 40, best: {} }, was)).toBeNull();
    });
    test('football boxes of either spelling count, and a row with no stats is no game', () => {
        const cfb = seasonHighs('cfb', 2026, [{ game_id: 1, box: { passingYards: 310, rushingYards: '12' } }, { game_id: 2, box: {} }]);
        expect(cfb).toEqual({ season: 2026, games: 1, best: { pass: 310, rush: 12 } });
        expect(seasonHighs('nfl', 2026, [{ game_id: 1, box: { rushing_yards: 88 } }]).best).toEqual({ rush: 88 });
    });
});

describe('the hourly look', () => {
    const now = Date.parse('2026-12-25T18:37:00Z');
    const nba = (types: Follow['on'] = ['status']): Follow[] => [follow({ on: types })];
    beforeEach(() => { rows.read = async () => []; rows.ratings = async () => []; });
    test('a stale injury pull cannot replay a previously processed day', async () => {
        const state = emptyState();
        state.reports.nba = '2026-12-25';
        rows.read = async () => days('nba')[0];
        expect(await detectEvents(state, nba(), now)).toEqual({});
        expect(state.reports.nba).toBe('2026-12-25');
    });
    test('conflicting injury statuses hold the comparison day until the report is corrected', async () => {
        const [before, after] = days('nba');
        const old = before.find(r => Number(r.athlete_id) === 3945274)!;
        const changed = after.find(r => Number(r.athlete_id) === 3945274)!;
        const conflict = { ...changed, status: old.status };
        const ids = [{ espn_athlete_id: 3945274, nba_player_id: 1629029 }];
        for (const latest of [[conflict, ...after], [...after, conflict]]) {
            rows.read = async table => table === 'espn_injuries' ? [...before, ...latest] : ids;
            const state = emptyState();
            expect(await detectEvents(state, nba(), now)).toEqual({});
            expect(state.reports.nba).toBeUndefined();
            state.reports.nba = old.as_of_date;
            expect(await detectEvents(state, nba(), now)).toEqual({});
            expect(state.reports.nba).toBe(old.as_of_date);
            rows.read = async table => table === 'espn_injuries' ? [...before, ...after, changed] : ids;
            expect((await detectEvents(state, nba(), now))['nba:player:1629029:status']).toMatch(/^Now out/);
            expect(state.reports.nba).toBe(changed.as_of_date);
        }
        expect(statusEvents('nba', [...before, { ...old, status: changed.status }], after, id => id)).toBeNull();
    });
    test('disputed player crosswalks retain team notices without targeting the wrong player', async () => {
        const pair = { espn_athlete_id: 3945274, nba_player_id: 1629029 };
        const other = { ...pair, nba_player_id: 1629008 };
        for (const ids of [[pair, other, pair], [other, pair]]) {
            const state = emptyState();
            state.reports.nba = '2026-12-24';
            rows.read = async table => table === 'espn_injuries' ? real.nba : ids;
            const found = await detectEvents(state, nba(), now);
            expect(Object.keys(found).some(k => k.startsWith('nba:team:'))).toBe(true);
            expect(Object.keys(found).some(k => k.startsWith('nba:player:'))).toBe(false);
        }
    });
    test('the first look only records the day, the next report is compared, and a day is compared once', async () => {
        const state = emptyState();
        const xwalk = [{ espn_athlete_id: 3945274, nba_player_id: 1629029 }];
        let upTo = '2026-12-24';
        rows.read = async (table) => (table === 'espn_injuries' ? real.nba.filter((r: InjuryRow) => r.as_of_date <= upTo) : xwalk);
        expect(await detectEvents(state, nba(), now)).toEqual({});
        expect(state.reports.nba).toBe('2026-12-24');
        upTo = '2026-12-25';
        const found = await detectEvents(state, nba(), now);
        expect(found['nba:player:1629029:status']).toMatch(/^Now out/);
        expect(Object.keys(found).filter((k) => k.startsWith('nba:player:'))).toHaveLength(1);
        expect(state.reports.nba).toBe('2026-12-25');
        expect(await detectEvents(state, nba(), now)).toEqual({});
    });
    test('nothing is read for a league no one follows, and one failed read costs only its own alerts', async () => {
        const read: string[] = [], reported: string[] = [];
        rows.read = async (table) => { read.push(table); throw new Error('down'); };
        rows.ratings = async () => real.cfb.map((r: any) => ({ team_id: r.team_id, through_week: r.week, net_rank: r.net_rank }));
        const state: AlertState = { ...emptyState(), weeks: { cfb: 1 } };
        const found = await detectEvents(state, [follow(), follow({ league: 'cfb', kind: 'team', id: '193', on: ['rating'] })], now, (what) => reported.push(what));
        expect(Object.keys(found)).toContain('cfb:team:193:rating');
        expect(read).toEqual(['espn_injuries']);
        expect(reported).toEqual(['nba injury report']);
        expect(state.reports).toEqual({});
    });
    test('a season high is news once, and a player no longer followed is forgotten', async () => {
        const games = gz('game-logs-player-nba-2026').box as any[];
        const top = games.findIndex((g, i) => i > 6 && g.points >= 10 && g.points > Math.max(...games.slice(0, i).map((x) => x.points)));
        let upTo = top;
        rows.read = async (table) => (table === 'player_box' ? games.slice(0, upTo) : []);
        const state: AlertState = { ...emptyState(), highs: { 'nba:1': { season: 1, games: 1, best: {} } } };
        expect(await detectEvents(state, nba(['high']), now)).toEqual({});
        expect(Object.keys(state.highs)).toEqual(['nba:1629008']);
        upTo = top + 1;
        expect((await detectEvents(state, nba(['high']), now))['nba:player:1629008:high']).toContain(`${games[top].points} points`);
        expect(await detectEvents(state, nba(['high']), now)).toEqual({});
        // a table being rebuilt reads short for an hour: the bests stay
        upTo = 2; await detectEvents(state, nba(['high']), now);
        expect(state.highs['nba:1629008'].games).toBe(top + 1);
    });
});

describe('the pass', () => {
    const events: AlertEvents = { 'nba:player:1:status': 'Now out', 'nba:player:1:high': 'New season high: 41 points', 'nba:player:2:status': 'Now out' };
    const doc = (ids: string[], devices = 1): AlertDoc =>
        ({ follows: ids.map((id) => follow({ id, on: ['status', 'high'] })), devices: Array.from({ length: devices }, (_, i) => device(`${ids.join()}-${i}`)) });
    const setup = (accounts: { email: string; doc: AlertDoc }[], o: { max?: number; now?: () => number; status?: (url: string) => number; found?: AlertEvents } = {}) => {
        let kept: unknown = null;
        const log = { posts: [] as string[], dropped: [] as string[], detects: 0, order: [] as string[] };
        const run = () => runFollowAlerts({
            state: { read: async () => kept, write: async (s) => { log.order.push('state'); kept = JSON.parse(JSON.stringify(s)); } },
            subscribers: async () => accounts,
            detect: async () => { log.detects++; return o.found ?? events; },
            teamPath: () => null, auth: async () => 'vapid x',
            post: async (url) => { log.order.push('post'); log.posts.push(url); const s = o.status?.(url) ?? 201; if (!s) throw new Error('timeout'); return new Response(null, { status: s }); },
            dropDevice: async (email, endpoint) => { log.dropped.push(`${email} ${endpoint}`); },
            now: o.now?.() ?? 1_000, maxSends: o.max,
        });
        return { run, log, state: () => parseState(kept) };
    };
    test('one message a follow, its changes joined, to every browser, after the state is safe', async () => {
        expect(alertsFor(doc(['1']), events, () => null)).toEqual([{ title: 'Michael Porter Jr.', body: 'Now out. New season high: 41 points', url: '/nba/players/1', tag: 'nba:player:1' }]);
        const { run, log } = setup([{ email: 'b@x.com', doc: doc(['1', '2'], 2) }, { email: 'a@x.com', doc: doc(['3']) }]);
        expect(await run()).toEqual({ accounts: 2, events: 3, sent: 4, failed: 0, gone: 0, left: false });
        expect(log.order).toEqual(['state', 'post', 'post', 'post', 'post']);
    });
    test('accounts past the cap wait for the next pass, which looks for nothing new and repeats no one', async () => {
        const all = ['a', 'b', 'c'].map((n) => ({ email: `${n}@x.com`, doc: { ...doc(['1', '2']), devices: [device(n)] } }));
        const { run, log, state } = setup(all, { max: 4 });
        expect(await run()).toMatchObject({ sent: 4, left: true });
        expect(state().pending?.after).toBe(await subscriptionId('follow-cursor:b@x.com'));
        expect(JSON.stringify(state())).not.toContain('@x.com');
        all.splice(1, 1);   // the last account sent to is gone between passes
        all.reverse();
        expect(await run()).toMatchObject({ sent: 2, left: false });
        expect(log.detects).toBe(1);
        expect(log.posts.map((u) => u.at(-1))).toEqual(['a', 'a', 'b', 'b', 'c', 'c']);
        expect(state().pending).toBeNull();
    });
    test('changes that waited six hours are dropped and the next look is a new one', async () => {
        const all = ['a', 'b'].map((n) => ({ email: `${n}@x.com`, doc: doc(['1']) }));
        let now = 1_000;
        const { run, log, state } = setup(all, { max: 1, now: () => now });
        await run();
        const after = await subscriptionId('follow-cursor:a@x.com');
        expect(state().pending).toMatchObject({ after, at: 1_000 });
        now += PENDING_MAX_MS;
        await run();
        expect(log.detects).toBe(2);
        expect(state().pending).toMatchObject({ after, at: now });
    });
    test('an account larger than the cap still goes', async () => {
        const { run } = setup([{ email: 'a@x.com', doc: doc(['1', '2'], 3) }], { max: 2 });
        expect(await run()).toMatchObject({ sent: 6, left: false });
    });
    test('a browser that is gone comes off the account and gets no second push; a service in trouble is left alone', async () => {
        const gone = setup([{ email: 'a@x.com', doc: doc(['1', '2']) }], { status: () => 410 });
        expect(await gone.run()).toMatchObject({ gone: 1, sent: 0, failed: 0 });
        expect(gone.log.dropped).toEqual([`a@x.com ${device('1,2-0').endpoint}`]);
        expect(gone.log.posts).toHaveLength(1);
        const down = setup([{ email: 'a@x.com', doc: doc(['1']) }], { status: () => 0 });
        expect(await down.run()).toMatchObject({ failed: 1, gone: 0 });
        expect(down.log.dropped).toEqual([]);
    });
    test('no browser to send to means nothing is looked for', async () => {
        const { run, log } = setup([{ email: 'a@x.com', doc: doc(['1'], 0) }]);
        expect(await run()).toMatchObject({ accounts: 0, sent: 0 });
        expect(log).toMatchObject({ detects: 0, order: [] });
    });
    test('a broken stored state is a first look', () => {
        expect(parseState({ pending: { events, after: 'a@x.com', at: 100 } }).pending).toBeNull();
        expect(parseState('x')).toEqual({ reports: {}, weeks: {}, highs: {}, pending: null });
        expect(parseState({ highs: 3, pending: { after: 1 } })).toEqual({ reports: {}, weeks: {}, highs: {}, pending: null });
    });
    test('nothing sends without the owner\'s own switch', () => {
        expect(followSendingOn({ 'follow-alerts': 'on' }, {}, true)).toBe(false);
        expect(followSendingOn({ 'follow-alerts': 'on' }, { FOLLOW_ALERTS_SEND: 'true' }, true)).toBe(false);
        expect(followSendingOn({ 'follow-alerts': 'preview' }, { FOLLOW_ALERTS_SEND: '1' }, false)).toBe(false);
        expect(followSendingOn({ 'follow-alerts': 'off' }, { FOLLOW_ALERTS_SEND: '1' }, true)).toBe(false);
        expect(followSendingOn({ 'follow-alerts': 'preview' }, { FOLLOW_ALERTS_SEND: '1' }, true)).toBe(true);
    });
});
