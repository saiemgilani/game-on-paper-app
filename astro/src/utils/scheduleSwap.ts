/**
 * Two teams with each other's schedule (/schedule-swap, 'cfb-schedule-swap'): each game's chance and the wins they add up to, with the place
 * of every game kept. Regular season only. A game against a team outside the FBS has no rating behind it, so it is listed and not counted.
 */
import { atLeast, winChance, winDistribution, type RatedTeam } from './whatIf';

export interface SwapScheduleRow {
    game_id: number | string; season_type_id: number | null; start_date: string | null; completed: boolean | null; neutral_site: boolean | null; notes: string | null;
    home_id: number | string | null; home_team: string | null; home_points: number | null;
    away_id: number | string | null; away_team: string | null; away_points: number | null;
}
type Site = 'home' | 'away' | 'neutral';
export interface SwapGame { gameId: string; date: string; site: Site; opponent: { id: string; name: string }; result: { won: boolean; score: string } | null }
/** One team against one schedule. */
export interface SwapSide { chances: (number | null)[]; expected: number; games: number }

const DAY_MS = 86_400_000;
/** ESPN's season type for the regular season, conference title games included. */
const REGULAR = 2;
/** The schedule table names the conference title games from 2022; before it they can't be told from the scheduled ones. */
export const SWAP_FIRST_SEASON = 2022;

/** A team's regular-season games, oldest first. A conference title game is earned, not scheduled, so it is left out, as is a game that was never played. */
export function teamSchedule(rows: readonly SwapScheduleRow[], id: string, now: number): SwapGame[] {
    const seen = new Set<string>();
    return rows.filter((r) => r.season_type_id === REGULAR && r.start_date && (String(r.home_id) === id || String(r.away_id) === id))
        .filter((r) => !/championship/i.test(r.notes ?? ''))
        .filter((r) => (r.completed ? Number(r.home_points) !== Number(r.away_points) : Date.parse(r.start_date!) > now - DAY_MS))
        .sort((a, b) => a.start_date!.localeCompare(b.start_date!) || Number(a.game_id) - Number(b.game_id))
        .flatMap((r): SwapGame[] => {
            const home = String(r.home_id) === id;
            const opponent = { id: String(home ? r.away_id : r.home_id), name: (home ? r.away_team : r.home_team) ?? '' };
            // the table holds a few games twice, under two ids a day apart at most
            const key = `${opponent.id}:${r.home_points}:${r.away_points}:${r.start_date!.slice(0, 7)}`;
            if (r.completed && seen.has(key)) return [];
            seen.add(key);
            const [us, them] = home ? [r.home_points, r.away_points] : [r.away_points, r.home_points];
            return [{ gameId: String(r.game_id), date: r.start_date!, site: r.neutral_site ? 'neutral' : home ? 'home' : 'away', opponent, result: r.completed ? { won: Number(us) > Number(them), score: `${us}-${them}` } : null }];
        });
}

/** `team` playing `games`, a schedule `owner` was given: where it would meet itself, it meets the owner. */
export function playSchedule(team: RatedTeam, games: readonly SwapGame[], owner: RatedTeam, rated: ReadonlyMap<string, RatedTeam>): SwapSide {
    const chances = games.map((g) => {
        const opponent = g.opponent.id === team.id ? owner : rated.get(g.opponent.id);
        return opponent ? winChance(team.rating, opponent.rating, g.site) : null;
    });
    const counted = chances.filter((p) => p !== null);
    return { chances, expected: counted.reduce((a, b) => a + b, 0), games: counted.length };
}

export interface SwapHalf {
    /** whose schedule this is, and who borrows it */
    owner: RatedTeam; borrower: RatedTeam; games: SwapGame[];
    ownerSide: SwapSide; borrowerSide: SwapSide;
    /** the owner's wins and losses in the counted games that are over */
    record: { wins: number; losses: number };
    /** once every counted game is over: the borrower's chance of at least the owner's wins */
    match: number | null;
    /** the schedule's place among every FBS team's by the borrower's average chance, 1 being the hardest */
    hardest: { place: number; of: number };
}
export interface ScheduleSwap { a: RatedTeam; b: RatedTeam; halves: [SwapHalf, SwapHalf] }

export function scheduleSwap(rows: readonly SwapScheduleRow[], teams: readonly RatedTeam[], aId: string, bId: string, now: number): ScheduleSwap | null {
    const rated = new Map(teams.map((t) => [t.id, t]));
    const [a, b] = [rated.get(aId), rated.get(bId)];
    if (!a || !b || aId === bId) return null;
    const schedules = new Map(teams.map((t) => [t.id, teamSchedule(rows, t.id, now)]));
    if (!schedules.get(aId)!.length || !schedules.get(bId)!.length) return null;
    const half = (owner: RatedTeam, borrower: RatedTeam): SwapHalf => {
        const games = schedules.get(owner.id)!;
        const [ownerSide, borrowerSide] = [playSchedule(owner, games, owner, rated), playSchedule(borrower, games, owner, rated)];
        const over = games.filter((g, i) => g.result && borrowerSide.chances[i] !== null);
        const wins = over.filter((g) => g.result!.won).length;
        const rate = (t: RatedTeam) => { const s = playSchedule(borrower, schedules.get(t.id)!, t, rated); return s.games ? s.expected / s.games : null; };
        const rates = teams.map(rate).filter((r) => r !== null);
        const mine = borrowerSide.expected / borrowerSide.games;
        return {
            owner, borrower, games, ownerSide, borrowerSide,
            record: { wins, losses: over.length - wins },
            match: over.length === borrowerSide.games ? atLeast(winDistribution(borrowerSide.chances.filter((p) => p !== null)), wins) : null,
            hardest: { place: 1 + rates.filter((r) => r < mine - 1e-12).length, of: rates.length },
        };
    };
    return { a, b, halves: [half(b, a), half(a, b)] };
}
