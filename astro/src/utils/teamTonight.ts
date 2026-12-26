/**
 * Every NBA team's strength with its injured players taken out ('bball-team-tonight', ACC-2026-0515). A team's rating is its players'
 * daily net ratings weighted by minutes: ten players at most, scaled to a game's 240 minutes, nobody over 38. Taking out the players
 * the injury list has as Out hands their minutes to the ones left. Checked on 3,519 games (2023-24 to 2025-26) with only what was
 * known before tip-off: the gap between two teams' ratings picked 68.9% of winners with the injured out and 66.5% without, a point of
 * it was worth 0.92 points of margin (standard error 0.03), and the typical miss fell from 14.5 points to 13.9.
 */
import type { CurrentImpactRow } from '../resources/currentImpact';
import { centeredRatings } from './lineupBuilder';

const ROTATION = 10, GAME_MINUTES = 240, MOST = 38;
/** Fewer games than this say little about a player's minutes. */
export const MIN_GAMES = 3;
/** Fewer than this many players left and there is no team to rate. */
const FEWEST = 7;
/** A player with minutes and no rating yet: a replacement player's, as checked. */
export const UNRATED = -2;

export interface MinutesRow { player_id: number; player_name: string | null; team_id: number; gp: number | null; min: number | null }
export interface InjuryRow { as_of_date: string; athlete_id: number | string | null; athlete_display_name: string | null; status: string | null; detail_type: string | null; detail_return_date: string | null }
export interface IdPair { espn_athlete_id: number | string | null; nba_player_id: number | string | null }

export interface OutPlayer { id: number; name: string; minutes: number; net: number; injury: string | null; /** what the team's rating loses without this player alone */ cost: number }
export interface TonightLine { teamId: number; full: number; tonight: number; change: number; rank: number; fullRank: number; out: OutPlayer[]; /** on the list as less than out */ unsure: { id: number; name: string; status: string }[] }

export interface Regular { id: number; name: string; minutes: number; net: number; /** no daily rating yet, so `net` is the stand-in */ unrated?: boolean }

/** The team's rating from these players: minutes shared out in proportion, a player at the cap passing the rest on. */
export function teamRating(players: readonly Regular[]): number | null {
    const rotation = [...players].sort((a, b) => b.minutes - a.minutes || a.id - b.id).slice(0, ROTATION);
    if (rotation.length < FEWEST) return null;
    const given = rotation.map(() => 0);
    for (let left = GAME_MINUTES; left > 1e-6;) {
        const open = rotation.map((p, i) => (given[i] < MOST - 1e-9 ? p.minutes : 0));
        const total = open.reduce((n, m) => n + m, 0);
        if (total <= 0) break;
        rotation.forEach((_, i) => { given[i] = Math.min(MOST, given[i] + (left * open[i]) / total); });
        left = GAME_MINUTES - given.reduce((n, m) => n + m, 0);
    }
    return rotation.reduce((n, p, i) => n + p.net * given[i], 0) / (GAME_MINUTES / 5);
}

const places = (values: number[], v: number) => 1 + values.filter((o) => o > v).length;

/** ESPN's statuses for a player who will not play; Day-To-Day is the only other one the NBA's list has carried. */
const NOT_PLAYING = new Set(['Out', 'Suspension']);

/** Each team's players with a rotation's worth of games, at their minutes a game and daily net rating. A traded player is on the latest team. */
export function rosters(now: readonly CurrentImpactRow[], minutes: readonly MinutesRow[]): Map<number, Regular[]> {
    const ratings = centeredRatings(now);
    const teams = new Map<number, Regular[]>();
    for (const m of minutes) {
        if (!m.team_id || (m.gp ?? 0) < MIN_GAMES || !m.min) continue;
        const id = Number(m.player_id);
        const list = teams.get(Number(m.team_id)) ?? [];
        list.push({ id, name: m.player_name ?? '', minutes: m.min, net: ratings.get(id)?.net ?? UNRATED, ...(ratings.has(id) ? {} : { unrated: true }) });
        teams.set(Number(m.team_id), list);
    }
    return teams;
}

/** The average of the teams' ratings with everyone in: a rotation is better than the league's average player, so it sits over 0. */
export function averageTeam(teams: ReadonlyMap<number, readonly Regular[]>): number {
    const all = [...teams.values()].flatMap((players) => teamRating(players) ?? []);
    return all.length ? all.reduce((n, r) => n + r, 0) / all.length : 0;
}

/** Every team against the average one at full strength, strongest tonight first. An injured player with no games this season is in neither rating, so is not listed. */
export function teamsTonight(now: readonly CurrentImpactRow[], minutes: readonly MinutesRow[], injuries: readonly InjuryRow[], ids: readonly IdPair[]): TonightLine[] {
    const nbaId = new Map(ids.filter((p) => p.espn_athlete_id != null && p.nba_player_id != null).map((p) => [String(p.espn_athlete_id), Number(p.nba_player_id)]));
    const listed = new Map(injuries.flatMap((r) => { const id = nbaId.get(String(r.athlete_id)); return id ? [[id, r] as const] : []; }));
    const teams = rosters(now, minutes), average = averageTeam(teams);
    const lines = [...teams].flatMap(([teamId, players]) => {
        const isOut = (p: Regular) => NOT_PLAYING.has(listed.get(p.id)?.status ?? '');
        const full = teamRating(players), tonight = teamRating(players.filter((p) => !isOut(p)));
        if (full === null || tonight === null) return [];
        const out = players.filter(isOut).sort((a, b) => b.minutes - a.minutes).map((p) => ({ ...p, injury: listed.get(p.id)!.detail_type ?? (listed.get(p.id)!.status === 'Suspension' ? 'Suspended' : null), cost: full - (teamRating(players.filter((o) => o !== p)) ?? full) }));
        const unsure = players.filter((p) => listed.has(p.id) && !isOut(p)).sort((a, b) => b.minutes - a.minutes).map((p) => ({ id: p.id, name: p.name, status: listed.get(p.id)!.status ?? '' }));
        return [{ teamId, full: full - average, tonight: tonight - average, change: tonight - full, out, unsure }];
    });
    const [now_, whole] = [lines.map((l) => l.tonight), lines.map((l) => l.full)];
    return lines.map((l) => ({ ...l, rank: places(now_, l.tonight), fullRank: places(whole, l.full) })).sort((a, b) => b.tonight - a.tonight || a.teamId - b.teamId);
}
