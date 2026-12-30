/**
 * Alerts for a followed team or player ('follow-alerts', ACC-2026-0612), a Plus feature: what a reader can follow, the
 * record kept on the account, and the events found by comparing today's data with what the last pass saw. The reads and the
 * cron are resources/followAlerts.ts; the browser half is followAlertsClient.ts; the encryption is webPush.ts.
 *
 * Left out on purpose: transfer portal entries (the portal sources' terms cover page totals only) and college injury
 * reports (the college table's rows are years old).
 */
import { leaguePath, LEAGUES, type League } from './league';
import { b64urlToBytes, encryptPayload, parseSubscription, pushRequest, subscriptionId, type PushAlert, type Subscription } from './webPush';

export const ALERT_LEAGUES = ['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const;
export type AlertLeague = typeof ALERT_LEAGUES[number];
export type AlertKind = 'team' | 'player';
export type AlertType = 'status' | 'rating' | 'high';

/** What can be followed where: only alerts the data can answer. A league or kind that isn't here has no Alerts button. */
const TYPES: Record<AlertKind, Partial<Record<AlertLeague, readonly AlertType[]>>> = {
    team: { cfb: ['rating'], nfl: ['status', 'rating'], nba: ['status'], wnba: ['status'] },
    player: {
        cfb: ['high'], nfl: ['status', 'high'], nba: ['status', 'high'], wnba: ['status', 'high'], mbb: ['high'], wbb: ['high'],
    },
};
export const alertTypes = (league: unknown, kind: AlertKind): readonly AlertType[] =>
    ((ALERT_LEAGUES as readonly unknown[]).includes(league) ? TYPES[kind][league as AlertLeague] : undefined) ?? [];

/** The checkbox labels. */
export const ALERT_LABELS: Record<AlertKind, Record<AlertType, string>> = {
    team: { status: 'Injury report changes', rating: 'Big move in our ratings', high: '' },
    player: { status: 'Injury status changes', rating: '', high: 'New season high' },
};

/** A place change in our net rating from one week to the next that is worth an alert: about 1 team-week in 20 since 2024. */
export const BIG_MOVE: Partial<Record<AlertLeague, number>> = { cfb: 15, nfl: 5 };
/** Ratings jump around early: a move counts from this week on. */
export const MOVE_FROM_WEEK = 5;
/** Injury reports further apart than this are not compared: a month's changes in one message are not news. */
export const MAX_REPORT_GAP_DAYS = 3;
/** A season high needs this many games before it, or every early game is one. */
export const HIGH_MIN_GAMES = 5;

/** The stats a season high is kept for, each with the least worth an alert and its columns across the sources. */
export const HIGH_STATS: Record<'football' | 'basketball', readonly { key: string; label: string; floor: number; columns: readonly string[] }[]> = {
    football: [
        { key: 'pass', label: 'passing yards', floor: 200, columns: ['passing_yards', 'passingYards'] },
        { key: 'rush', label: 'rushing yards', floor: 60, columns: ['rushing_yards', 'rushingYards'] },
        { key: 'rec', label: 'receiving yards', floor: 60, columns: ['receiving_yards', 'receivingYards'] },
    ],
    basketball: [
        { key: 'pts', label: 'points', floor: 10, columns: ['points'] },
        { key: 'reb', label: 'rebounds', floor: 8, columns: ['rebounds_total', 'rebounds'] },
        { key: 'ast', label: 'assists', floor: 6, columns: ['assists'] },
    ],
};
export const highStats = (league: AlertLeague) => HIGH_STATS[league === 'cfb' || league === 'nfl' ? 'football' : 'basketball'];

// ---- the account's record: plus:alerts:<email> ----

/** `id` is the player page's id, or the team's ESPN id. */
export interface Follow { league: AlertLeague; kind: AlertKind; id: string; name: string; on: AlertType[] }
export interface AlertDoc { follows: Follow[]; devices: Subscription[] }

export const MAX_ALERT_FOLLOWS = 50;
/** Browsers one account gets alerts in; a new one past it drops the oldest. */
export const MAX_DEVICES = 5;

export const alertsKey = (email: string) => `plus:alerts:${email}`;
export const ALERTS_PREFIX = 'plus:alerts:';
export const followKey = (f: { league: string; kind: string; id: string }) => `${f.league}:${f.kind}:${f.id}`;

/** One follow, or null when any part of it is not one this site offers. No types ticked is a follow with an empty `on`. */
export function parseFollow(raw: unknown): Follow | null {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const kind = r.kind === 'team' || r.kind === 'player' ? r.kind : null;
    const id = String(r.id ?? '');
    if (!kind || (typeof r.id !== 'string' && typeof r.id !== 'number') || !/^[1-9]\d{0,11}$/.test(id)) return null;
    const offered = alertTypes(r.league, kind);
    if (!offered.length || !Array.isArray(r.on)) return null;
    // the name is only ever shown back to this account; control characters and length are cut all the same
    const name = typeof r.name === 'string' ? r.name.replace(/[\p{C}<>]/gu, '').trim().slice(0, 60) : '';
    if (!name) return null;
    const on = offered.filter((t) => (r.on as unknown[]).includes(t));
    // Only an explicitly empty selection is an instruction to unfollow.
    return r.on.length && !on.length ? null : { league: r.league as AlertLeague, kind, id, name, on };
}

/** Any stored value to a clean record. */
export function parseAlerts(raw: unknown): AlertDoc {
    const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const follows = new Map<string, Follow>();
    for (const x of Array.isArray(r.follows) ? r.follows : []) {
        const f = parseFollow(x);
        if (f?.on.length) follows.set(followKey(f), f);
    }
    const devices = new Map<string, Subscription>();
    for (const x of Array.isArray(r.devices) ? r.devices : []) {
        // a browser sends its keys nested; the record keeps them flat
        const flat = x && typeof x === 'object' && !('keys' in x) ? { endpoint: (x as Subscription).endpoint, keys: x } : x;
        const s = parseSubscription(flat);
        if (s) devices.set(s.endpoint, s);
    }
    return { follows: [...follows.values()].slice(0, MAX_ALERT_FOLLOWS), devices: [...devices.values()].slice(-MAX_DEVICES) };
}

/** The record with one follow set, changed or (nothing ticked) removed; null when a new one would pass the cap. */
export function withFollow(doc: AlertDoc, follow: Follow): AlertDoc | null {
    const key = followKey(follow), at = doc.follows.findIndex((f) => followKey(f) === key);
    if (!follow.on.length) return { ...doc, follows: doc.follows.filter((_, i) => i !== at) };
    if (at >= 0) return { ...doc, follows: doc.follows.map((f, i) => (i === at ? follow : f)) };
    return doc.follows.length >= MAX_ALERT_FOLLOWS ? null : { ...doc, follows: [...doc.follows, follow] };
}
export const withDevice = (doc: AlertDoc, s: Subscription): AlertDoc =>
    ({ ...doc, devices: [...doc.devices.filter((d) => d.endpoint !== s.endpoint), s].slice(-MAX_DEVICES) });
export const withoutDevice = (doc: AlertDoc, endpoint: string): AlertDoc =>
    ({ ...doc, devices: doc.devices.filter((d) => d.endpoint !== endpoint) });

/** The followed page. A basketball team is followed by ESPN id, which its page does not use: `teamPath` finds it. */
export function followPath(f: Follow, teamPath: (league: AlertLeague, espnId: string) => string | null): string {
    if (f.kind === 'player') return leaguePath(f.league as League, `/players/${f.id}`);
    if (f.league === 'cfb' || f.league === 'nfl') return leaguePath(f.league, `/team/${f.id}`);
    return teamPath(f.league, f.id) ?? (LEAGUES[f.league as League].urlPrefix || '/');
}

// ---- what changed ----

/** One change: the message's text without the name, which each follow supplies. */
export type AlertEvents = Record<string, string>;
export const eventKey = (league: string, kind: AlertKind, id: string, type: AlertType) => `${league}:${kind}:${id}:${type}`;

export interface InjuryRow { as_of_date: string; athlete_id: string | number; athlete_display_name: string | null; team_id: string | number | null; status: string | null; detail_type?: string | null }

/** ESPN keeps healthy NFL players on the list as "Active", the same as not being on it. */
const listed = (r: InjuryRow | undefined) => (r?.status && !/^active$/i.test(r.status) ? r.status : null);

/** A replayed row is harmless. Conflicting reports must wait for a corrected snapshot. */
export function injurySnapshot(rows: InjuryRow[]): Map<string, InjuryRow> | null {
    const players = new Map<string, InjuryRow>();
    for (const row of rows) {
        const id = String(row.athlete_id), prior = players.get(id);
        if (prior && (listed(prior) !== listed(row) || String(prior.team_id) !== String(row.team_id)
            || prior.detail_type !== row.detail_type || prior.athlete_display_name !== row.athlete_display_name)) return null;
        players.set(id, row);
    }
    return players;
}

/**
 * The status changes between two daily snapshots of a league's injury report. A snapshot under half the size of the one
 * before is a bad pull, not a healthy league: null, and the next pass compares again. `playerId` maps ESPN's athlete id to
 * the player page's; a player without one still counts for their team.
 */
export function statusEvents(league: AlertLeague, before: InjuryRow[], after: InjuryRow[], playerId: (espn: string) => string | null): AlertEvents | null {
    const was = injurySnapshot(before), now = injurySnapshot(after);
    if (!was || !now || now.size < was.size / 2) return null;
    const out: AlertEvents = {};
    const teams = new Map<string, string[]>();
    for (const id of new Set([...was.keys(), ...now.keys()])) {
        const a = was.get(id), b = now.get(id), from = listed(a), to = listed(b);
        if (from === to) continue;
        const part = to && b?.detail_type ? ` (${b.detail_type.toLowerCase()})` : '';
        const page = playerId(id);
        if (page) out[eventKey(league, 'player', page, 'status')] = `${to ? `Now ${statusWord(to)}${part}` : 'Off the injury report'}${from ? `, was ${statusWord(from)}` : ''}`;
        const row = b ?? a!, team = row.team_id;
        const name = row.athlete_display_name;
        if (team != null && name) teams.set(String(team), [...(teams.get(String(team)) ?? []), `${name} ${to ? statusWord(to) : 'off the report'}`]);
    }
    for (const [team, changes] of teams) {
        const more = changes.length - 3;
        out[eventKey(league, 'team', team, 'status')] = `Injury report: ${changes.slice(0, 3).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    }
    return out;
}
/** "Out" and "Day-To-Day" as they read inside a sentence. */
const statusWord = (s: string) => s.toLowerCase();

export interface RankRow { team_id: string; week: number; net_rank: number | null }

/** The big moves into the latest rated week, against the rated week before it. */
export function ratingEvents(league: AlertLeague, rows: RankRow[]): AlertEvents {
    const min = BIG_MOVE[league], weeks = [...new Set(rows.map((r) => r.week))].toSorted((a, b) => b - a);
    const [latest, prior] = weeks;
    if (min === undefined || prior === undefined || prior < MOVE_FROM_WEEK) return {};
    const rank = (week: number) => new Map(rows.filter((r) => r.week === week && r.net_rank != null).map((r) => [r.team_id, r.net_rank!]));
    const before = rank(prior), out: AlertEvents = {};
    for (const [team, now] of rank(latest)) {
        const was = before.get(team);
        if (was === undefined || Math.abs(was - now) < min) continue;
        out[eventKey(league, 'team', team, 'rating')] = `${was > now ? 'Up' : 'Down'} ${Math.abs(was - now)} places this week to No. ${now} in our ratings`;
    }
    return out;
}

/** A player's season so far: the games counted and the best in each stat. */
export interface Highs { season: number; games: number; best: Record<string, number> }

/** The bests from the season's box rows, a game counted once. */
export function seasonHighs(league: AlertLeague, season: number, rows: Record<string, unknown>[]): Highs {
    const games = new Set<string>(), best: Record<string, number> = {};
    for (const r of rows) {
        const box = (r.box && typeof r.box === 'object' ? r.box : r) as Record<string, unknown>;
        const stats = highStats(league).map((s) => {
            const raw = s.columns.map((c) => box[c]).find((v) => v != null && v !== '');
            if (league !== 'cfb' && league !== 'nfl') {
                if (typeof raw !== 'number' && !(typeof raw === 'string' && /^\d+$/.test(raw))) return [s.key, NaN] as const;
                if (!Number.isSafeInteger(Number(raw)) || Number(raw) < 0) return [s.key, NaN] as const;
            }
            return [s.key, raw === undefined ? NaN : Number(raw)] as const;
        }).filter(([, v]) => Number.isFinite(v));
        if (!stats.length || r.game_id == null) continue;
        games.add(String(r.game_id));
        for (const [k, v] of stats) best[k] = Math.max(best[k] ?? -Infinity, v);
    }
    return { season, games: games.size, best };
}

/** The new season highs since the last look, as one message; null for none, a first look, a new season or too few games. */
export function highEvent(league: AlertLeague, was: Highs | undefined, now: Highs): string | null {
    if (!was || was.season !== now.season || now.games <= was.games || was.games < HIGH_MIN_GAMES) return null;
    const hits = highStats(league).filter((s) => (now.best[s.key] ?? 0) >= s.floor && now.best[s.key] > (was.best[s.key] ?? 0));
    return hits.length ? `New season high: ${hits.map((s) => `${now.best[s.key]} ${s.label}`).join(', ')}` : null;
}

// ---- the pass ----

/** What the last pass saw, and the messages it still has to hand out. */
export interface AlertState {
    /** each league's last injury report date */
    reports: Partial<Record<AlertLeague, string>>;
    /** each league's last rated week, as season * 100 + week */
    weeks: Partial<Record<AlertLeague, number>>;
    /** by `<league>:<player id>` */
    highs: Record<string, Highs>;
    /** the last player looked at for a season high, so a long list is read a part at a time */
    highAt?: string;
    /** `at`: when the changes were found, in ms. `after`: a digest, never an account address. */
    pending?: { events: AlertEvents; after: string; at: number } | null;
}
export const emptyState = (): AlertState => ({ reports: {}, weeks: {}, highs: {} });
export const ALERT_STATE_KEY = 'push:follow-state';
/** How long a change may wait for its turn. After that it is old news, dropped so the next look isn't held up. */
export const PENDING_MAX_MS = 6 * 3_600_000;

/** Any stored value to a state: a missing or broken one is a first look, which records and sends nothing. */
export function parseState(raw: unknown): AlertState {
    const s = raw && typeof raw === 'object' ? raw as Partial<AlertState> : {};
    const obj = <T extends object>(v: T | undefined) => (v && typeof v === 'object' ? v : {} as T);
    const pending = s.pending && typeof s.pending.after === 'string' && /^[0-9a-f]{32}$/.test(s.pending.after) && typeof s.pending.at === 'number' && s.pending.events && typeof s.pending.events === 'object' ? s.pending : null;
    return { reports: { ...obj(s.reports) }, weeks: { ...obj(s.weeks) }, highs: { ...obj(s.highs) }, ...(s.highAt ? { highAt: String(s.highAt) } : {}), pending };
}

export interface AlertDeps {
    state: { read(): Promise<unknown>; write(state: AlertState): Promise<void> };
    /** every account with a record, its live Plus checked */
    subscribers(): Promise<{ email: string; doc: AlertDoc }[]>;
    /** finds what changed for these follows, moving `state` on */
    detect(state: AlertState, follows: Follow[]): Promise<AlertEvents>;
    teamPath(league: AlertLeague, espnId: string): string | null;
    auth(endpoint: string): Promise<string>;
    post(endpoint: string, init: RequestInit): Promise<Response>;
    /** a browser that can't be reached any more: off the account */
    dropDevice(email: string, endpoint: string): Promise<void>;
    now: number;
    maxSends?: number;
}
export interface AlertRun { accounts: number; events: number; sent: number; failed: number; gone: number; left: boolean }

/** One account's messages: one a follow, its changes joined. */
export function alertsFor(doc: AlertDoc, events: AlertEvents, teamPath: AlertDeps['teamPath']): PushAlert[] {
    return doc.follows.flatMap((f) => {
        const said = f.on.map((t) => events[eventKey(f.league, f.kind, f.id, t)]).filter(Boolean);
        return said.length ? [{ title: f.name, body: said.join('. '), url: followPath(f, teamPath), tag: followKey(f) }] : [];
    });
}

/**
 * One pass. The accounts it will send to are settled and the state written once, before the first send: a pass that dies
 * never sends a change twice, and accounts past the cap wait in `pending` for the next pass. A push the service could not
 * take is not tried again: the next change is news, a day-old one is not.
 */
export async function runFollowAlerts(deps: AlertDeps): Promise<AlertRun> {
    const max = deps.maxSends ?? 100;
    const run: AlertRun = { accounts: 0, events: 0, sent: 0, failed: 0, gone: 0, left: false };
    // The shared event cache must not retain a reader's email. Order by the same digest we save as the cursor
    // so the next pass resumes even if the last account was deleted or stopped following in the meantime.
    const active = (await deps.subscribers()).filter((a) => a.doc.devices.length && a.doc.follows.length);
    const accounts = await Promise.all(active.map(async (a) => ({ ...a, cursor: await subscriptionId(`follow-cursor:${a.email}`) })));
    accounts.sort((a, b) => (a.cursor < b.cursor ? -1 : a.cursor > b.cursor ? 1 : 0));
    run.accounts = accounts.length;
    if (!accounts.length) return run;
    const state = parseState(await deps.state.read());
    const waiting = state.pending && deps.now - state.pending.at < PENDING_MAX_MS ? state.pending : null;
    const pending = waiting ?? { events: await deps.detect(state, accounts.flatMap((a) => a.doc.follows)), after: '', at: deps.now };
    run.events = Object.keys(pending.events).length;
    const batch: { email: string; device: Subscription; alerts: PushAlert[] }[] = [];
    let sends = 0, after = pending.after;
    for (const { email, doc, cursor } of accounts) {
        if (cursor <= pending.after) continue;
        const alerts = alertsFor(doc, pending.events, deps.teamPath), size = alerts.length * doc.devices.length;
        // an account goes whole or waits; the first always goes, so a full one can't hold up the rest
        if (sends && sends + size > max) { run.left = true; break; }
        sends += size;
        after = cursor;
        if (alerts.length) batch.push(...doc.devices.map((device) => ({ email, device, alerts })));
    }
    await deps.state.write({ ...state, pending: run.left ? { ...pending, after } : null });
    for (const { email, device, alerts } of batch) {
        for (const alert of alerts) {
            const status = await send(deps, device, alert);
            if (status >= 200 && status < 300) run.sent++;
            else if ([400, 403, 404, 410].includes(status)) {
                // unsubscribed, or subscribed under a key pair since replaced: this address will never take a push again
                run.gone++;
                await deps.dropDevice(email, device.endpoint).catch(() => undefined);
                break;
            } else run.failed++;
        }
    }
    return run;
}

/** The push service's answer, 0 when there was none. */
async function send(deps: AlertDeps, to: Subscription, alert: PushAlert): Promise<number> {
    try {
        const body = await encryptPayload(new TextEncoder().encode(JSON.stringify(alert)), b64urlToBytes(to.p256dh), b64urlToBytes(to.auth));
        // the topic names the follow without spelling it out to the push service
        const topic = (await subscriptionId(alert.tag)).slice(0, 32);
        return (await deps.post(to.endpoint, pushRequest(await deps.auth(to.endpoint), body, topic))).status;
    } catch { return 0; }
}

/** The switch: the flag not off, web push itself able to send, and the owner's own go-live for these alerts. */
export const followSendingOn = (flags: Record<string, string>, env: { FOLLOW_ALERTS_SEND?: unknown }, pushOn: boolean): boolean =>
    flags['follow-alerts'] !== 'off' && pushOn && env.FOLLOW_ALERTS_SEND === '1';

/** Every flag the feature needs on for the request: its own, Plus (the account) and web push with its service worker. */
export const alertsLive = (enabled: (flag: string) => boolean): boolean => ['follow-alerts', 'gop-plus', 'web-push', 'pwa'].every(enabled);
