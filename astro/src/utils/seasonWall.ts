/**
 * The season wall ('bball-season-wall', ACC-2026-0715): a team's whole season as the score margin at the end of every minute, a row a game. And what one
 * group of its players adds to it ('bball-wall-group', ACC-2026-0716): when they were all on the floor, and how those minutes went.
 * The margins are sportsdataverse-py's `margin_minutes` (sdv-db's game_margins); the results, dates and opponents are the schedule's.
 */
import { leaguePath, type BasketballLeague } from './league';
import { fiveOf, type UsedRow } from './lineupFinder';
import { periodStart, type StintRow } from './rotationMinutes';
import type { ScheduleRow } from './teamSeason';

/** One game_margins row. `margins`: the home side's lead at the end of each minute played, overtime on the end; empty after the plays stop. */
export interface MarginRow {
    game_id: number | string; home_team_id: number | string; away_team_id: number | string;
    home_score: number; away_score: number; home_lead_seconds: number; away_lead_seconds: number; margins: string;
}
export interface Clock { periods: number; periodMinutes: number }
export interface WallGame {
    id: string; date: string; venue: ScheduleRow['venue']; opponent: string; us: number; them: number;
    /** the team's lead at the end of each minute; null: no plays, or plays that don't add up to the final score */
    cells: number[] | null;
    /** seconds the team was ahead */
    ahead: number | null;
    /** the plays end up to MAX_OFF points from the final score */
    off: boolean;
}
/** A game whose plays end further than this from the final score is missing plays, or has its sides swapped: its minutes aren't drawn. */
const MAX_OFF = 3;

/** The team's finished games, first game first. `espnId` is the team on both the schedule and the margins. */
export function wallGames(schedule: readonly ScheduleRow[], margins: readonly MarginRow[], espnId: number): WallGame[] {
    const rows = new Map(margins.map((m) => [String(m.game_id), m]));
    return schedule.flatMap((g): WallGame[] => {
        if (!g.completed || g.teamScore === null || g.oppScore === null) return [];
        const game = { id: g.gameId, date: g.date, venue: g.venue, opponent: g.oppAbbr || g.oppName, us: g.teamScore, them: g.oppScore }, m = rows.get(g.gameId);
        const side = !m ? 0 : Number(m.home_team_id) === espnId ? 1 : Number(m.away_team_id) === espnId ? -1 : 0;
        const gap = m && side ? Math.abs(side * (Number(m.home_score) - Number(m.away_score)) - (g.teamScore - g.oppScore)) : Infinity;
        // a one-point game with its sides swapped is two points off, so the winner has to agree too
        const sameWinner = m && Math.sign(side * (Number(m.home_score) - Number(m.away_score))) === Math.sign(g.teamScore - g.oppScore);
        if (!m || gap > MAX_OFF || !sameWinner) return [{ ...game, cells: null, ahead: null, off: false }];
        return [{ ...game, cells: m.margins.split(',').filter((v) => v !== '').map((v) => side * Number(v) || 0), ahead: Number(side === 1 ? m.home_lead_seconds : m.away_lead_seconds), off: gap > 0 }];
    });
}

/** The mean lead at the end of each minute of regulation, over the games with minutes; null without one. */
export function averageRow(games: readonly WallGame[], clock: Clock): number[] | null {
    const drawn = games.flatMap((g) => (g.cells?.length ? [g.cells] : []));
    return drawn.length ? Array.from({ length: clock.periods * clock.periodMinutes }, (_, m) => { const there = drawn.filter((c) => m < c.length); return there.reduce((n, c) => n + c[m], 0) / (there.length || 1); }) : null;
}

/** Where each step of the color starts: a game's lead, and the average of many, which stays far closer to zero. */
export const STEPS = [1, 6, 11, 20] as const;
export const AVERAGE_STEPS = [0.5, 2, 4, 7] as const;
/** A lead's step on the site's ramp: 9 is the strongest green, 0 the strongest purple; null is level. */
export function shade(lead: number, steps: readonly number[] = STEPS): number | null {
    const n = steps.filter((s) => Math.abs(lead) >= s).length;
    return n === 0 ? null : lead > 0 ? 5 + n : 4 - n;
}

/** Rows of cells as one path per shade, to be stroked one cell wide: a run of one shade is one line, so a whole season is a few kilobytes. Row y is centered on y. */
export function wallPaths(rows: readonly (readonly number[] | null)[], steps: readonly number[] = STEPS): { shade: number; d: string }[] {
    const paths = new Map<number, string>();
    rows.forEach((cells, y) => {
        for (let x = 0; cells && x < cells.length;) {
            const s = shade(cells[x], steps);
            let end = x + 1;
            while (end < cells.length && shade(cells[end], steps) === s) end++;
            if (s !== null) paths.set(s, `${paths.get(s) ?? ''}M${x} ${y}h${end - x}`);
            x = end;
        }
    });
    return [...paths].sort(([a], [b]) => a - b).map(([shade, d]) => ({ shade, d }));
}

/** The last minute of each period a game's cells reach, overtimes included: 12, 24, 36, 48, 53 in the NBA. */
export function periodEnds(minutes: number, clock: Clock): number[] {
    const regulation = clock.periods * clock.periodMinutes, overtimes = Math.max(0, Math.ceil((minutes - regulation) / 5));
    return [...Array.from({ length: clock.periods }, (_, i) => (i + 1) * clock.periodMinutes), ...Array.from({ length: overtimes }, (_, i) => regulation + (i + 1) * 5)];
}

export interface GroupGame {
    /** when everyone asked for was on the floor, in seconds since the tip */
    bars: { from: number; to: number }[];
    /** from the lineups used, so the same numbers as the Lineup Finder's */
    minutes: number; plusMinus: number;
}
export interface GroupWall { games: Map<string, GroupGame>; minutes: number; plusMinus: number; /** of the minutes drawn, the share that ended with the team ahead, weighted by the time the group was on in them; null with none */ ahead: number | null }

/** What is left of `a` once it is cut down to `b` (or to what is outside `b`, with `inside` false). Both sorted, neither overlapping itself. */
function cut(a: readonly { from: number; to: number }[], b: readonly { from: number; to: number }[], inside: boolean): { from: number; to: number }[] {
    if (inside) return a.flatMap((x) => b.map((y) => ({ from: Math.max(x.from, y.from), to: Math.min(x.to, y.to) })).filter((z) => z.to > z.from));
    return a.flatMap((x) => {
        const out: { from: number; to: number }[] = [];
        let at = x.from;
        for (const y of b) { if (y.to <= at || y.from >= x.to) continue; if (y.from > at) out.push({ from: at, to: y.from }); at = Math.max(at, y.to); }
        return at < x.to ? [...out, { from: at, to: x.to }] : out;
    });
}
/** Overtime is five minutes in every league. */
const OVERTIME = 300;

/**
 * The games of a group: `players`, each on the floor (`with` '1') or off it ('0'). `games` are the wall's, and `espnOf` maps the producer's game ids,
 * which the stretches and the lineups carry, to the schedule's. A game one of them missed counts as time off the floor, as it does in the Lineup Finder:
 * the caller leaves out of `used` the games outside their days with the team (lineupFinder.ts, `together`).
 */
export function groupWall(stints: readonly StintRow[], used: readonly UsedRow[], games: readonly WallGame[], espnOf: ReadonlyMap<string, string>, players: readonly string[], on: readonly boolean[], clock: Clock): GroupWall {
    const byGame = new Map<string, Map<string, { from: number; to: number }[]>>();
    for (const s of stints) {
        const game = espnOf.get(String(s.game_id));
        if (!game) continue;
        const period = Number(s.period), start = periodStart(period, clock), len = period > clock.periods ? OVERTIME : clock.periodMinutes * 60;
        const own = byGame.get(game) ?? new Map<string, { from: number; to: number }[]>(), id = String(s.player_id), bar = { from: start + len - Number(s.clock_in), to: start + len - Number(s.clock_out) };
        if (bar.to > bar.from) own.set(id, [...(own.get(id) ?? []), bar]);
        byGame.set(game, own);
    }
    const totals = new Map<string, { seconds: number; plusMinus: number }>();
    for (const r of used) {
        const game = espnOf.get(r.game_id), five = fiveOf(r);
        if (!game || !players.every((p, i) => five.includes(p) === on[i])) continue;
        const t = totals.get(game) ?? { seconds: 0, plusMinus: 0 };
        totals.set(game, { seconds: t.seconds + (r.seconds ?? 0), plusMinus: t.plusMinus + (r.pts ?? 0) - (r.opp_pts ?? 0) });
    }
    const out = new Map<string, GroupGame>();
    let drawn = 0, ahead = 0;
    for (const g of games) {
        const people = byGame.get(g.id), total = totals.get(g.id);
        if (!people || !total) continue;
        const sorted = (p: string) => [...(people.get(p) ?? [])].sort((a, b) => a.from - b.from);
        const end = Math.max(...[...people.values()].flat().map((b) => b.to));
        const cutDown = players.reduce((left, p, i) => cut(left, sorted(p), on[i]), [{ from: 0, to: end }]);
        const bars: { from: number; to: number }[] = [];
        for (const b of cutDown) { const last = bars.at(-1); if (last && b.from <= last.to) last.to = Math.max(last.to, b.to); else bars.push({ ...b }); }
        out.set(g.id, { bars, minutes: total.seconds / 60, plusMinus: total.plusMinus });
        for (const b of g.cells ? bars : []) {
            for (let m = Math.floor(b.from / 60); m * 60 < b.to && m < g.cells!.length; m++) {
                const time = Math.min(b.to, (m + 1) * 60) - Math.max(b.from, m * 60);
                drawn += time;
                if (g.cells![m] > 0) ahead += time;
            }
        }
    }
    const all = [...out.values()];
    return { games: out, minutes: all.reduce((n, g) => n + g.minutes, 0), plusMinus: all.reduce((n, g) => n + g.plusMinus, 0), ahead: drawn ? ahead / drawn : null };
}

/** `with` of a group link: a digit a player in the same order, 1 on the floor, 0 off it; left out, or not that shape, everyone is on. All off is no group. */
export function groupSides(players: readonly string[], raw: string | null): boolean[] {
    return raw && new RegExp(`^[01]{${players.length}}$`).test(raw) && raw.includes('1') ? [...raw].map((c) => c === '1') : players.map(() => true);
}

/** One team's wall with a group over it, without the site's own parameters. */
export function groupWallHref(league: BasketballLeague, team: number, season: number, players: readonly string[], sides = ''): string {
    return `${leaguePath(league, '/teams/wall')}?team=${team}&season=${season}&players=${players.join(',')}${sides.includes('0') ? `&with=${sides}` : ''}`;
}
