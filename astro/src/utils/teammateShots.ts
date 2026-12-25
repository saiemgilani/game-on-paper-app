/**
 * How a teammate changes a player's shots, on the lineup finder ('bball-lineup-finder', ACC-2026-0463): with exactly two players picked,
 * each one's shots with the other on the floor and off it, from the on-court fives of every shot (sdv-db shot_lineups, the pros).
 */
import { placeholderSplit, type PlaceholderLocation } from '../nba/data/placeholder';
import { zoneOf, type Zone } from '../nba/data/aggregate';
import type { Court } from '../basketball/config';
import type { FinderBoard } from './lineupFinder';

export interface TeammateShot {
    game_id: string; shooter_id: number; shot_value: 2 | 3; made: boolean; x_legacy: number; y_legacy: number;
    off_player_1: number | null; off_player_2: number | null; off_player_3: number | null; off_player_4: number | null; off_player_5: number | null;
}
/** Both corners are one column: a team's sets, not the player, pick the side. */
export const SHOT_COLS: { label: string; hover: string; zones: Zone[] }[] = [
    { label: 'Rim', hover: 'Share of shots from the restricted area', zones: ['restricted_area'] },
    { label: 'Paint', hover: 'Share of shots from the paint outside the restricted area', zones: ['paint'] },
    { label: 'Mid', hover: 'Share of shots from mid-range', zones: ['mid_range'] },
    { label: 'Corner 3', hover: 'Share of shots that were corner threes', zones: ['corner_3_left', 'corner_3_right'] },
    { label: 'Other 3', hover: 'Share of shots that were threes from above the break', zones: ['above_break_3'] },
];
export interface ShotLine {
    shooter: string; mate: string; /** the teammate is on the floor */ on: boolean;
    fga: number; /** the team's possessions with the shooter on the floor and the teammate on or off it */ poss: number;
    per100: number | null; efg: number | null;
    /** SHOT_COLS' shares of the shots with a recorded place, 0 to 1 */
    shares: number[] | null;
}

/**
 * The provider parked shots it had no place for at the hoop's centre: 19 to 36% of a season through 2009-10 in the NBA and 2010 in the
 * WNBA. They count as shots and in eFG%, and are left out of the shares.
 */
const UNPLACED: PlaceholderLocation = { x: 0, y: 0, through: 2010 };

/** Two lines a player, with the other one on and then off; the possessions are the finder's own, so its game filters hold here too. */
export function teammateShots(shots: readonly TeammateShot[], board: FinderBoard, picks: readonly string[], left: ReadonlySet<string>, season: number, court: Court): { lines: ShotLine[]; unplaced: number; total: number } | null {
    if (picks.length !== 2) return null;
    const poss = new Map(board.combos.map((c) => [c.key, c.poss]));
    let unplaced = 0, total = 0;
    const lines = picks.flatMap((shooter, i) => {
        const mate = picks[1 - i];
        const own = shots.filter((s) => String(s.shooter_id) === shooter && left.has(s.game_id)).map((s) => ({ s, five: [s.off_player_1, s.off_player_2, s.off_player_3, s.off_player_4, s.off_player_5].map(String) }))
            // the five of the shot's possession are the ones who started it: a shot by a player who came on during it has no side to go to,
            // and neither has one with a player of the five unknown, who may be the teammate
            .filter(({ five }) => five.includes(shooter) && !five.includes('null'));
        return [true, false].map((on): ShotLine => {
            const some = own.filter(({ five }) => five.includes(mate) === on).map(({ s }) => s);
            const { located, unlocated } = placeholderSplit(some, season <= UNPLACED.through ? UNPLACED : null);
            unplaced += unlocated;
            total += some.length;
            const zones = located.map((s) => zoneOf(s, court));
            const n = poss.get(on ? '11' : i === 0 ? '10' : '01') ?? 0;
            const points = some.reduce((t, s) => t + (s.made ? s.shot_value : 0), 0);
            return {
                shooter, mate, on, fga: some.length, poss: n, per100: n ? (100 * some.length) / n : null, efg: some.length ? points / (2 * some.length) : null,
                shares: zones.length ? SHOT_COLS.map((c) => zones.filter((z) => c.zones.includes(z)).length / zones.length) : null,
            };
        });
    });
    return { lines, unplaced, total };
}
