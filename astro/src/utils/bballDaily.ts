/**
 * The Daily's pure step (ACC-2026-0426, 'bball-daily'): who moved between the producer's last two rating dates, and why.
 * Every rating is sdv-py's (rule B6). The page only subtracts one published value from another for the same player and lists
 * the largest differences, as the game page's leaders do with a season average (utils/gameLeaders.ts): it makes no rank,
 * percentile, average or estimate of its own.
 *
 * The why is the producer's own split. A rating is the player's box-score prior plus what the results with the player on the
 * court add to it, so the change is the prior's change (box score) plus the rest (on-court results).
 */
import type { CurrentImpactRow, ImpactUpdate } from '../resources/currentImpact';
import { numberOrNull } from './misc';
import { isFeatureEnabled } from './features';

export interface Mover {
    playerId: number;
    name: string;
    team: string;
    /** the latest rating, points per 100 possessions */
    rating: number;
    change: number;
    offChange: number;
    defChange: number;
    /** the change's two parts: the box-score prior's, and the rest */
    boxChange: number;
    resultsChange: number;
}
export interface Movers { up: Mover[]; down: Mover[] }

/** The players listed each way. */
const MOVERS_SHOWN = 10;

const values = (r: CurrentImpactRow) => {
    const v = [r.current_impact, r.o_current_impact, r.d_current_impact, r.o_prior, r.d_prior, r.off_poss, r.def_poss].map(numberOrNull);
    return v.every((x): x is number => x != null) ? { net: v[0], off: v[1], def: v[2], prior: v[3] + v[4], offPoss: v[5], poss: v[5] + v[6] } : null;
};

/**
 * The biggest rises and falls among players who played between the two dates. A player who sat out still drifts (the
 * producer fades old games and re-reads the prior), which is not a move, so the possession count has to have grown. A
 * player with little court time moves on every game (22 offensive possessions to 86 was the largest NBA move of Dec 21,
 * 2026), so a listed player has `floor` offensive possessions this season by the earlier date: the impact board's own
 * floor, below which it lists no one (resources/leaderboards.ts IMPACT_FLOOR). A player missing from either date, or from
 * the season's named players, is left out.
 */
export function movers(u: Pick<ImpactUpdate, 'now' | 'before' | 'players'>, floor: number, shown = MOVERS_SHOWN): Movers {
    const before = new Map(u.before.map((r) => [Number(r.player_id), r]));
    const named = new Map(u.players.map((p) => [Number(p.player_id), p]));
    const all: Mover[] = u.now.flatMap((row) => {
        const playerId = Number(row.player_id);
        const old = before.get(playerId);
        const player = named.get(playerId);
        const a = old && values(old);
        const b = values(row);
        if (!a || !b || !player?.player_name || b.poss <= a.poss || a.offPoss < floor) return [];
        const change = b.net - a.net;
        const boxChange = b.prior - a.prior;
        return [{
            playerId, name: player.player_name, team: player.teams ?? player.team_abbreviation ?? '', rating: b.net,
            change, offChange: b.off - a.off, defChange: b.def - a.def, boxChange, resultsChange: change - boxChange,
        }];
    });
    // a change that prints as 0.00 is no move
    const moved = all.filter((m) => Math.abs(m.change) >= 0.005).sort((x, y) => y.change - x.change || x.playerId - y.playerId);
    return { up: moved.filter((m) => m.change > 0).slice(0, shown), down: moved.filter((m) => m.change < 0).reverse().slice(0, shown) };
}

const day = (iso: string, addDays = 0) => new Date(Date.parse(`${iso}T00:00:00Z`) + addDays * 86_400_000);
const monthDay = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** The game days between two rating dates, in words: a rating uses the games before its date, so Dec 15 and Dec 21 read "Dec 15 to 20". */
export function gamesBetween(previous: string, asOf: string): string {
    const from = day(previous);
    const to = day(asOf, -1);
    if (from.getTime() >= to.getTime()) return monthDay(from);
    return `${monthDay(from)} to ${from.getUTCMonth() === to.getUTCMonth() ? to.getUTCDate() : monthDay(to)}`;
}

/** A signed number to two decimals, as the game leaders sign theirs (utils/shotQuality.ts signed1). */
export function signed2(v: number): string {
    const r = Math.round(v * 100) / 100;
    return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(2)}`;
}

/**
 * The NBA's Daily is public by itself ('bball-daily', owner 2026-12-23) while the rest of /nba is still behind 'nba': the
 * middleware's league gate lets this one path through. The WNBA's stays inside 'wnba'.
 */
export const isStandaloneDaily = (path: string, locals: Parameters<typeof isFeatureEnabled>[1]): boolean =>
    /^\/nba\/daily\/?$/.test(path) && isFeatureEnabled('bball-daily', locals);
