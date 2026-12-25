/**
 * The player page's roles ('bball-player-roles', ACC-2026-0502 and 0503): his play-style archetype by season, and who an NBA
 * player guarded. Every archetype, runner-up and margin is the producer's (sdv-db player_play_styles); the matchup table only
 * adds up his `matchups` rows (stats.nba.com's estimated matchup possessions) by the other player's role and usage.
 */
import type { PlayStyleRow } from '../resources/playStyles';
import { playerPlayStyles, type PlayStyleChip } from './playStyles';

export interface RoleSeason { season: number; chips: PlayStyleChip[] }

/** One line a season with an archetype, newest first. `college`: the one-style leagues (college and the WNBA). */
export function roleHistory(rows: readonly PlayStyleRow[], college: boolean): RoleSeason[] {
    return [...Map.groupBy(rows, (r) => Number(r.season))].map(([season, list]) => ({ season, chips: playerPlayStyles(list, college) }))
        .filter((r) => r.chips.length > 0).sort((a, b) => b.season - a.season);
}

export interface MatchupRow { off_player_id: number | string; off_player_name: string | null; partial_poss: number | null; player_pts: number | null; matchup_fgm: number | null; matchup_fga: number | null }
/** One player's season line from player_stats_advanced: `min` is a game's, whatever the table's per_mode says. */
export interface AdvancedRow { season?: number | string; age?: number | null; player_id: number | string; player_name: string; gp: number | null; min: number | null; usg_pct: number | null; ast_pct: number | null; oreb_pct: number | null; dreb_pct: number | null; tm_tov_pct: number | null }

export interface GuardedLine { label: string; poss: number; share: number; fgm: number; fga: number }
export interface GuardedPlayer extends Omit<GuardedLine, 'share'> { id: number; pts: number }
export interface GuardedTable {
    poss: number;
    /** by the other player's offensive role, most possessions first; the last is players with too few minutes for one */
    roles: GuardedLine[];
    /** the share of his matchup possessions against the league's 30 highest usage rates among regulars */
    stars: number;
    /** the average usage rate of the players he guarded, by possession (0 to 1) */
    usage: number | null;
    players: GuardedPlayer[];
}

export const STARS = 30;
export const PLAYERS_SHOWN = 10;
const NO_ROLE = 'No role yet';
const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

const minutes = (r: AdvancedRow) => (r.gp ?? 0) * (r.min ?? 0);
/** The regulars: a quarter of the season's most minutes, the play styles' own floor. */
export function regulars(rows: readonly AdvancedRow[]): AdvancedRow[] {
    const most = Math.max(0, ...rows.map(minutes));
    return rows.filter((r) => minutes(r) > 0 && minutes(r) >= most / 4);
}

export function guardedTable(rows: readonly MatchupRow[], styles: readonly PlayStyleRow[], league: readonly AdvancedRow[]): GuardedTable | null {
    const played = rows.filter((r) => Number(r.partial_poss ?? 0) > 0);
    const total = played.reduce((n, r) => n + Number(r.partial_poss), 0);
    if (total <= 0) return null;
    const role = new Map(styles.flatMap((s) => (typeof s.off_archetype === 'string' ? [[Number(s.player_id), sentence(s.off_archetype)] as const] : [])));
    const usage = new Map(league.flatMap((r) => (r.usg_pct == null ? [] : [[Number(r.player_id), Number(r.usg_pct)] as const])));
    const stars = new Set(regulars(league).filter((r) => r.usg_pct != null).sort((a, b) => b.usg_pct! - a.usg_pct!).slice(0, STARS).map((r) => Number(r.player_id)));
    const add = (list: readonly MatchupRow[]) => list.reduce((s, r) => ({ poss: s.poss + Number(r.partial_poss), fgm: s.fgm + Number(r.matchup_fgm ?? 0), fga: s.fga + Number(r.matchup_fga ?? 0) }), { poss: 0, fgm: 0, fga: 0 });
    const roles = [...Map.groupBy(played, (r) => role.get(Number(r.off_player_id)) ?? NO_ROLE)].map(([label, list]) => { const s = add(list); return { label, ...s, share: s.poss / total }; })
        .sort((a, b) => Number(a.label === NO_ROLE) - Number(b.label === NO_ROLE) || b.poss - a.poss);
    const known = played.filter((r) => usage.has(Number(r.off_player_id)));
    const knownPoss = add(known).poss;
    return {
        poss: total, roles,
        stars: add(played.filter((r) => stars.has(Number(r.off_player_id)))).poss / total,
        usage: knownPoss > 0 ? known.reduce((n, r) => n + usage.get(Number(r.off_player_id))! * Number(r.partial_poss), 0) / knownPoss : null,
        players: [...played].sort((a, b) => Number(b.partial_poss) - Number(a.partial_poss)).slice(0, PLAYERS_SHOWN)
            .map((r) => ({ id: Number(r.off_player_id), label: r.off_player_name ?? `#${r.off_player_id}`, ...add([r]), pts: Number(r.player_pts ?? 0) })),
    };
}
