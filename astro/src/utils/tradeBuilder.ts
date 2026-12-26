/**
 * The trade builder ('bball-trade-builder', ACC-2026-0426): players moved between two NBA teams, and both teams' rating and 82-game win
 * pace before and after. A team's rating is Teams Tonight's (utils/teamTonight.ts), everyone healthy, against the average team. What
 * a point of it is worth in wins, and how it held up when players really moved, is python/tools/fit_team_wins.py's
 * (static/team-wins-model.json).
 */
import MODEL from '../static/team-wins-model.json';
import { averageTeam, teamRating, type Regular } from './teamTonight';

const GAMES = 82;
/** Players one team can send. */
export const MOST_MOVED = 8;
export const WINS_RECORD = { from: MODEL.holdout[0], through: MODEL.holdout[1], miss: MODEL.record.miss, evenMiss: MODEL.record.miss_average_team, moves: MODEL.moves };

/** Wins over 82 games at a rating against the average team. */
export const winPace = (gap: number): number => Math.min(GAMES, Math.max(0, GAMES * (0.5 + MODEL.win_per_point * gap)));

export interface Side { rating: number; wins: number }
export interface TradePlayer extends Regular { /** came over in the move */ added: boolean; /** leaves in the move */ gone: boolean }
export interface TradeTeam { id: number; before: Side; /** null when the move leaves too few players */ after: Side | null; /** the team's own players, then the ones it gets, by minutes */ players: TradePlayer[] }

const byMinutes = (a: Regular, b: Regular) => b.minutes - a.minutes || a.id - b.id;

/** Two teams with `send` moved from the first to the second and `get` the other way; ids that are not on the team are dropped. Null for a team without a rating. */
export function tradeBuilder(teams: ReadonlyMap<number, readonly Regular[]>, first: number, second: number, send: readonly number[], get: readonly number[]): { teams: [TradeTeam, TradeTeam]; send: number[]; get: number[] } | null {
    const average = averageTeam(teams);
    const [a, b] = [teams.get(first) ?? [], teams.get(second) ?? []];
    const out = [a.filter((p) => send.includes(p.id)), b.filter((p) => get.includes(p.id))];
    const side = (players: readonly Regular[]): Side | null => { const r = teamRating(players); return r === null ? null : { rating: r - average, wins: winPace(r - average) }; };
    const team = (id: number, own: readonly Regular[], gone: readonly Regular[], added: readonly Regular[]): TradeTeam | null => {
        const before = side(own);
        return before && { id, before, after: side([...own.filter((p) => !gone.includes(p)), ...added]),
            players: [...[...own].sort(byMinutes).map((p) => ({ ...p, added: false, gone: gone.includes(p) })), ...[...added].sort(byMinutes).map((p) => ({ ...p, added: true, gone: false }))] };
    };
    const one = team(first, a, out[0], out[1]), two = team(second, b, out[1], out[0]);
    return one && two && { teams: [one, two], send: out[0].map((p) => p.id), get: out[1].map((p) => p.id) };
}
