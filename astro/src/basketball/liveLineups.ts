/**
 * ACC-2026-0293, behind 'bball-live-lineups': who is on the floor in a live college game and every stint so far, from the
 * substitutions in ESPN's play-by-play (python/nba_game.py `liveStints`, sdv-py's {mbb,wbb}_live_stints). A final's stints
 * come from the nightly build instead ('bball-shift-chart'). The producer leaves out any stretch without exactly five known a
 * side, so a side can be missing here: nothing is filled in.
 */
import type { NbaGame, NbaPlayerRow } from '../resources/nbaGame';
import type { ShiftReads } from '../resources/gameStints';
import { isLiveGame } from './latest';

/** A player on the floor now: his stint's length and team margin so far. */
export interface FloorPlayer { id: string; name: string; seconds: number; plusMinus: number }
export interface LiveLineups {
    /** the shift chart's input: the stints, and each player's time on the floor in minutes */
    reads: ShiftReads
    /** each side's players on the floor, longest stint first; empty when ESPN's substitutions do not add up to five */
    floor: Record<'away' | 'home', FloorPlayer[]>
}

/** Null off a live game, and for one with no stints (the pros, a payload from before them, no starters marked yet). */
export function liveLineups(game: NbaGame): LiveLineups | null {
    if (!isLiveGame(game.status) || !game.liveStints?.length) return null;
    const minutes: ShiftReads['minutes'] = {};
    for (const s of game.liveStints) minutes[s.espn] = (minutes[s.espn] ?? 0) + (s.seconds ?? 0) / 60;
    const floor = (side: 'away' | 'home'): FloorPlayer[] => {
        const names = new Map(game[side].players.map((p: NbaPlayerRow) => [String(p.athlete_id), p.name]));
        return game.liveStints!.filter((s) => s.onFloor && s.side === side && names.has(s.espn))
            .map((s) => ({ id: s.espn, name: names.get(s.espn)!, seconds: s.seconds ?? 0, plusMinus: s.plus_minus ?? 0 }))
            .sort((a, b) => b.seconds - a.seconds || a.name.localeCompare(b.name));
    };
    return { reads: { stints: game.liveStints, minutes }, floor: { away: floor('away'), home: floor('home') } };
}
