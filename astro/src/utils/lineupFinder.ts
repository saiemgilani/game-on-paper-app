/**
 * The lineup finder ('bball-lineup-finder', ACC-2026-0463): what a team did with up to five chosen players on and off the floor, in every
 * combination, over the games asked for. The rows are the producer's lineups by game (sdv-db game_lineups_used): their possessions
 * and points are added up here and nothing is modeled, except the opponent-adjusted net (below).
 */
import { fmtDate } from '../nba/format';
import { unitSizes, type UnitSize } from './unitSizes';

export const MAX_PICKS = 5;
export const FIVES_SHOWN = 15;
/** The standard deviation of the points one possession scores: 1.19 on the NBA's 551,537 of 2023-24 and 2025-26, 1.17 on men's college's 878,168 of 2025-26. */
const SPREAD = 1.18;

export interface UsedRow {
    game_id: string; opp_team_id: number | null; lineup_id: string;
    player_1: number | string | null; player_2: number | string | null; player_3: number | string | null; player_4: number | string | null; player_5: number | string | null;
    seconds: number | null; poss: number | null; opp_poss: number | null; pts: number | null; opp_pts: number | null;
}
export interface TeamGame { id: string; date: string; home: boolean | null; /** the opponent as the source writes it: an abbreviation for the pros, a school in college */ opponent: string | null; /** college's box has no result */ win: boolean | null; neutral?: boolean }
export interface OpponentRating { team_id: number; adj_net_rtg: number | null; adj_net_rtg_rank: number | null }

export const OPPONENTS = ['all', 'top', 'middle', 'bottom'] as const;
export const RESULTS = ['all', 'won', 'lost'] as const;
export const VENUES = ['all', 'home', 'away'] as const;
export const RECENT = ['all', '5', '10', '20'] as const;
export interface FinderFilters { opponent: (typeof OPPONENTS)[number]; result: (typeof RESULTS)[number]; venue: (typeof VENUES)[number]; recent: (typeof RECENT)[number] }
export const NO_FILTERS: FinderFilters = { opponent: 'all', result: 'all', venue: 'all', recent: 'all' };

const one = <T extends string>(all: readonly T[], v: string | null): T => all.find((o) => o === v) ?? all[0];
export const parseFinderFilters = (q: URLSearchParams): FinderFilters => ({
    opponent: one(OPPONENTS, q.get('opponent')), result: one(RESULTS, q.get('result')), venue: one(VENUES, q.get('venue')), recent: one(RECENT, q.get('games')),
});
/** ?players=: up to five of the team's player ids, once each, in order (stats.ncaa.org's are text). */
export const parsePicks = (raw: string | null, roster: readonly string[]): string[] => [...new Set((raw ?? '').split(',').map((s) => s.trim()))].filter((id) => roster.includes(id)).slice(0, MAX_PICKS);

export const fiveOf = (r: UsedRow): string[] => [r.player_1, r.player_2, r.player_3, r.player_4, r.player_5].filter((p) => p != null).map(String);

/** A player's days with the team, first and last, as the on/off table counts them (sportsdataverse-py player_on_off): games missed in between are in. */
export type Spans = ReadonlyMap<string, readonly [string, string]>;
export interface Together { from: string; to: string; /** the team's games outside those days */ out: ReadonlySet<string> }

/** The days every pick was with the team, so that a player's time off the floor is not another team's; null when no game falls outside them. */
export function together(rows: readonly UsedRow[], games: readonly TeamGame[], picks: readonly string[], spans: Spans): Together | null {
    const days = picks.map((p) => spans.get(p)).filter((d) => d !== undefined);
    if (!days.length) return null;
    const from = days.map((d) => d[0]).sort().at(-1)!, to = days.map((d) => d[1]).sort()[0];
    // of the games counted: the list has the preseason and the playoffs too
    const counted = new Set(rows.map((r) => r.game_id));
    const out = new Set(games.filter((g) => counted.has(g.id) && (g.date < from || g.date > to)).map((g) => g.id));
    return out.size ? { from, to, out } : null;
}

/** What the page says about those days; `names` are the picks'. */
export function togetherNote(window: Together, names: readonly string[], season: string): string {
    const all = new Intl.ListFormat('en').format(names);
    return window.from > window.to ? `${all} were never on the team at the same time in ${season}.`
        : `Only games from ${fmtDate(window.from)} to ${fmtDate(window.to)} count, when ${all} ${names.length === 1 ? 'was' : 'were'} on the team.`;
}

/** The games the filters leave: won or lost by the lineups' own points, an opponent by its place among the league's adjusted ratings (thirds). */
export function gamesLeft(rows: readonly UsedRow[], games: readonly TeamGame[], opponents: readonly OpponentRating[], f: FinderFilters): Set<string> {
    const margin = new Map<string, number>(), foe = new Map<string, number>();
    for (const r of rows) {
        margin.set(r.game_id, (margin.get(r.game_id) ?? 0) + (r.pts ?? 0) - (r.opp_pts ?? 0));
        if (r.opp_team_id != null) foe.set(r.game_id, Number(r.opp_team_id));
    }
    const rank = new Map(opponents.filter((o) => o.adj_net_rtg_rank != null).map((o) => [Number(o.team_id), o.adj_net_rtg_rank!]));
    const third = rank.size / 3;
    const place = (id: string) => { const n = rank.get(foe.get(id) ?? -1); return n === undefined ? null : n <= third ? 'top' : n <= 2 * third ? 'middle' : 'bottom'; };
    const info = new Map(games.map((g) => [g.id, g]));
    const left = [...margin.keys()].filter((id) => (f.result === 'all' || (f.result === 'won' ? margin.get(id)! > 0 : margin.get(id)! < 0))
        && (f.opponent === 'all' || place(id) === f.opponent)
        && (f.venue === 'all' || info.get(id)?.home === (f.venue === 'home')));
    if (f.recent === 'all') return new Set(left);
    // the last games of the ones left, so "won" and "last 5" reads as the last five wins
    return new Set(left.filter((id) => info.has(id)).sort((a, b) => info.get(b)!.date.localeCompare(info.get(a)!.date) || b.localeCompare(a)).slice(0, Number(f.recent)));
}

export interface Line {
    minutes: number; poss: number; oppPoss: number; pts: number; oppPts: number;
    off: number | null; def: number | null; net: number | null;
    /** against rated teams only: the net plus those teams' average adjusted net rating, by possessions; null without one */
    adjusted: number | null;
    /** one standard error of the net */
    error: number | null;
}

const ratingsOf = (opponents: readonly OpponentRating[]) => new Map(opponents.filter((o) => o.adj_net_rtg != null).map((o) => [Number(o.team_id), o.adj_net_rtg!]));

function lineOf(rows: readonly UsedRow[], rating: Map<number, number>): Line {
    const add = (some: readonly UsedRow[]) => {
        const t = { seconds: 0, poss: 0, oppPoss: 0, pts: 0, oppPts: 0, foes: 0 };
        for (const r of some) {
            t.seconds += r.seconds ?? 0; t.poss += r.poss ?? 0; t.oppPoss += r.opp_poss ?? 0; t.pts += r.pts ?? 0; t.oppPts += r.opp_pts ?? 0;
            t.foes += (rating.get(Number(r.opp_team_id)) ?? 0) * ((r.poss ?? 0) + (r.opp_poss ?? 0));
        }
        const off = t.poss ? (100 * t.pts) / t.poss : null, def = t.oppPoss ? (100 * t.oppPts) / t.oppPoss : null;
        return { ...t, off, def, net: off === null || def === null ? null : off - def };
    };
    const { seconds, poss, oppPoss, pts, oppPts, off, def, net } = add(rows);
    // a college team outside Division I has no rating: those games are in the net and not in the adjusted net
    const rated = add(rows.filter((r) => rating.has(Number(r.opp_team_id))));
    return { minutes: seconds / 60, poss, oppPoss, pts, oppPts, off, def, net, adjusted: rated.net === null ? null : rated.net + rated.foes / (rated.poss + rated.oppPoss), error: net === null ? null : 100 * SPREAD * Math.sqrt(1 / poss + 1 / oppPoss) };
}

/** The grid of pairs takes the players with the most minutes: a row more is a row of small samples, and eight fit a phone's scroll. */
export const GRID_PLAYERS = 8;
/** A pair under this many possessions together, both ends added, is written and not coloured. */
export const GRID_POSS = 200;
export interface PairCell { a: string; b: string; line: Line; /** its net's place among the grid's coloured pairs, 0 to 100 */ place: number | null }

/** Every two of the players together on the floor, over the games and possessions the filters leave; a player with himself is his own time on it. */
export function pairGrid(rows: readonly UsedRow[], players: readonly string[], left: ReadonlySet<string>, opponents: readonly OpponentRating[]): PairCell[][] {
    const rating = ratingsOf(opponents), groups = new Map<string, UsedRow[]>();
    for (const r of rows) {
        if (!left.has(r.game_id)) continue;
        const on = fiveOf(r).filter((p) => players.includes(p));
        for (const a of on) for (const b of on) {
            const key = `${a}|${b}`, group = groups.get(key);
            if (group) group.push(r); else groups.set(key, [r]);
        }
    }
    const cells = players.map((a) => players.map((b): PairCell => ({ a, b, line: lineOf(groups.get(`${a}|${b}`) ?? [], rating), place: null })));
    const judged = (c: PairCell) => c.a !== c.b && c.line.net !== null && c.line.poss + c.line.oppPoss >= GRID_POSS;
    const nets = cells.flat().filter(judged).map((c) => c.line.net!);
    for (const c of cells.flat()) if (judged(c)) c.place = nets.length > 2 ? (100 * nets.filter((n) => n < c.line.net!).length) / (nets.length - 2) : null;
    return cells;
}

export interface Combo extends Line { /** '1' a pick on the floor, '0' off, in the picks' order */ key: string }
export interface Five extends Line { id: string; players: string[] }
export interface FinderBoard {
    games: number; combos: Combo[]; /** the combination whose lineups are listed */ open: string; fives: Five[]; more: number;
    /** 'bball-lineup-sizes': how many players a listed group has, and the sizes the open combination can be asked for */
    size: UnitSize; sizes: UnitSize[];
}

/** Every group of `size` of a five's players that holds all of `held`, each in the five's own order. */
export function groupsOf(five: readonly string[], size: number, held: readonly string[] = []): string[][] {
    const pick = (from: number, n: number): string[][] => (n === 0 ? [[]] : five.slice(from, five.length - n + 1).flatMap((p, i) => pick(from + i + 1, n - 1).map((rest) => [p, ...rest])));
    return pick(0, size).filter((g) => held.every((p) => g.includes(p)));
}

/**
 * Every on/off combination of the picks that played, most of them on first, and the fives inside one (?with=; all on, else the most played), or with
 * `size` the groups of four, three or two inside those fives: each is every five that holds it, added up, and holds every pick that is on.
 */
export function finderBoard(rows: readonly UsedRow[], picks: readonly string[], left: ReadonlySet<string>, opponents: readonly OpponentRating[], open: string | null, size: UnitSize = 5): FinderBoard {
    const rating = ratingsOf(opponents), groups = new Map<string, UsedRow[]>();
    for (const r of rows) {
        if (!left.has(r.game_id)) continue;
        const five = fiveOf(r);
        const key = picks.map((p) => (five.includes(p) ? '1' : '0')).join('');
        groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const on = (k: string) => [...k].filter((c) => c === '1').length;
    const combos = [...groups].map(([key, g]) => ({ key, ...lineOf(g, rating) })).filter((c) => c.poss + c.oppPoss > 0).sort((a, b) => on(b.key) - on(a.key) || b.key.localeCompare(a.key));
    const shown = combos.find((c) => c.key === open)?.key ?? combos.find((c) => !c.key.includes('0'))?.key ?? [...combos].sort((a, b) => b.poss - a.poss)[0]?.key ?? '';
    // a group no bigger than the picks that are on is the combination's own row
    const held = picks.filter((_, i) => shown[i] === '1'), sizes = unitSizes(true).filter((s) => s === 5 || s > held.length), asked = sizes.includes(size) ? size : 5;
    const units = new Map<string, { players: string[]; rows: UsedRow[] }>();
    for (const r of groups.get(shown) ?? []) {
        const five = fiveOf(r);
        for (const players of asked === 5 ? [five] : groupsOf(five, asked, held)) {
            const id = asked === 5 ? r.lineup_id : [...players].sort().join('-'), unit = units.get(id);
            if (unit) unit.rows.push(r); else units.set(id, { players, rows: [r] });
        }
    }
    const fives = [...units].map(([id, g]) => ({ id, players: g.players, ...lineOf(g.rows, rating) })).filter((u) => u.poss + u.oppPoss > 0).sort((a, b) => b.poss + b.oppPoss - a.poss - a.oppPoss || a.id.localeCompare(b.id));
    return { games: left.size, combos, open: shown, fives: fives.slice(0, FIVES_SHOWN), more: Math.max(0, fives.length - FIVES_SHOWN), size: asked, sizes };
}

/** What the tables call each player: the surname, with an initial when a teammate shares it (J. Brown), or the whole name when the initial is shared too. */
export function shortNames(roster: readonly { id: string; name: string }[]): Map<string, string> {
    const parts = roster.map(({ id, name }) => { const [first, ...rest] = name.split(' '); const last = rest.join(' '); return { id, name, last: last || name, initial: last ? `${first[0]}. ${last}` : name }; });
    const alone = (key: 'last' | 'initial', value: string) => parts.filter((p) => p[key] === value).length === 1;
    return new Map(parts.map((p) => [p.id, alone('last', p.last) ? p.last : alone('initial', p.initial) ? p.initial : p.name]));
}
