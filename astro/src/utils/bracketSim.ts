/**
 * Fill in the projected NCAA tournament (/<mbb|wbb>/bracketology/pick, 'bball-bracket-picker', ACC-2026-0527): the state behind the
 * picker, the same on the server and in the browser. The opening games come first (four, or twelve from 2027), then 63: each region's
 * fifteen top to bottom and round by round, the semifinals (regions 1 and 4, 2 and 3, as the producer's simulation pairs them) and the final. A team is its place in the field's list; a
 * pick is the winner's. The reader's own picks and a simulated finish are kept apart, so a new simulation leaves the picks alone.
 */
import { calculateNormCdf } from './misc';
import { openingName, type FieldUnit, type ProjectedField } from './bracketology';

export interface SimTeam { id: number; name: string; abbr: string; seed: number; /** opponent-adjusted net points per 100 possessions */ rating: number }
export interface SimModel { /** points per point of rating gap */ scale: number; /** standard deviation of a final margin */ sd: number }
/** a slot: a team's place in the list, or the game its winner comes from */
export type Slot = { team: number } | { game: number };
export interface SimBracket { teams: SimTeam[]; /** how many games come before the round of 64: they are first in the list */ opening: number; /** each game's two sides, a game before the ones it feeds */ games: [Slot, Slot][] }
/** each game's winner, null while open */
export type Winners = (number | null)[];

const REGION = 15;
export interface Part { key: string; label: string; rounds: { label: string; games: number[] }[] }
const run = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
/** The bracket's parts and rounds, as game indexes. */
export function partsOf({ opening }: Pick<SimBracket, 'opening'>): Part[] {
    const name = openingName(opening), last = opening + 4 * REGION;
    return [
        ...(opening ? [{ key: 'opening', label: name, rounds: [{ label: name, games: run(0, opening) }] }] : []),
        ...[0, 1, 2, 3].map((r) => {
            const at = (from: number, n: number) => run(opening + REGION * r + from, n);
            return { key: `region-${r + 1}`, label: `Region ${r + 1}`, rounds: [{ label: 'Round of 64', games: at(0, 8) }, { label: 'Round of 32', games: at(8, 4) }, { label: 'Sweet 16', games: at(12, 2) }, { label: 'Elite 8', games: at(14, 1) }] };
        }),
        { key: 'final-four', label: 'Final Four', rounds: [{ label: 'Final Four', games: [last, last + 1] }, { label: 'Final', games: [last + 2] }] },
    ];
}

/** The projected field as teams and games. `team` names and rates a row of it. */
export function simBracket<T>(field: ProjectedField<T>, team: (row: T, seed: number) => SimTeam): SimBracket {
    const teams: SimTeam[] = [];
    const add = (row: T, seed: number): Slot => ({ team: teams.push(team(row, seed)) - 1 });
    const seedOf = new Map(field.regions.flat(2).flatMap((u) => u.teams.map((t) => [t, u.seed] as const)));
    const opening = field.opening.length;
    const games: [Slot, Slot][] = field.opening.map(([a, b]) => [add(a, seedOf.get(a)!), add(b, seedOf.get(b)!)]);
    const slot = (u: FieldUnit<T>): Slot => (u.teams.length === 1 ? add(u.teams[0], u.seed) : { game: field.opening.findIndex((p) => p[0] === u.teams[0]) });
    for (const region of field.regions) {
        let round: Slot[] = region.map(([a, b]) => ({ game: games.push([slot(a), slot(b)]) - 1 }));
        while (round.length > 1) round = Array.from({ length: round.length / 2 }, (_, i) => ({ game: games.push([round[2 * i], round[2 * i + 1]]) - 1 }));
    }
    const champion = (r: number): Slot => ({ game: opening + REGION * (r + 1) - 1 });
    games.push([champion(0), champion(3)], [champion(1), champion(2)], [{ game: opening + 60 }, { game: opening + 61 }]);
    return { teams, opening, games };
}

export const none = (b: SimBracket): Winners => b.games.map(() => null);

/** Expected margin of team a over team b on a neutral floor. */
export const margin = (b: SimBracket, m: SimModel, x: number, y: number): number => (b.teams[x].rating - b.teams[y].rating) * m.scale;
export const winChance = (b: SimBracket, m: SimModel, x: number, y: number): number => calculateNormCdf(margin(b, m, x, y), 0, m.sd);

/** Each game's two teams as these winners leave them, null while the game before is open. */
export const sidesOf = (b: SimBracket, w: Winners, game: number): [number | null, number | null] =>
    b.games[game].map((s) => ('team' in s ? s.team : w[s.game])) as [number | null, number | null];

/** The winners that can stand: one that isn't in its game any more goes, with all that rested on it. */
export function settle(b: SimBracket, w: Winners): Winners {
    const out: Winners = [];
    for (let g = 0; g < b.games.length; g++) out.push(w[g] !== null && sidesOf(b, out, g).includes(w[g]) ? w[g] : null);
    return out;
}
export const merge = (b: SimBracket, picks: Winners, sim: Winners): Winners => settle(b, picks.map((p, g) => p ?? sim[g]));

/** The picks once `team` is sent through `game`: it wins every game on its way there too. Choosing a pick again takes it back. */
export function choose(b: SimBracket, picks: Winners, game: number, team: number): Winners {
    const next = [...picks];
    if (next[game] === team) next[game] = null;
    else {
        const reach = (g: number): boolean => {
            const on = b.games[g].some((s) => ('team' in s ? s.team === team : reach(s.game)));
            if (on) next[g] = team;
            return on;
        };
        reach(game);
    }
    return settle(b, next);
}

/** Every open game decided in order: by a draw from `random`, or for the favorite without one. */
export function play(b: SimBracket, m: SimModel, picks: Winners, random?: () => number): Winners {
    const out = [...picks];
    for (let g = 0; g < b.games.length; g++) {
        if (out[g] !== null) continue;
        const [x, y] = sidesOf(b, out, g) as [number, number];
        out[g] = winChance(b, m, x, y) > (random ? random() : 0.5) ? x : y;
    }
    return out;
}

/** The chance that every pick comes true, whoever wins the games left open; null with no picks. */
export function picksChance(b: SimBracket, m: SimModel, picks: Winners): number | null {
    if (picks.every((p) => p === null)) return null;
    // by game: the chance each team wins it with every pick up to there right
    const won: Map<number, number>[] = [];
    for (let g = 0; g < b.games.length; g++) {
        const [x, y] = b.games[g].map((s) => ('team' in s ? new Map([[s.team, 1]]) : won[s.game]));
        const out = new Map<number, number>();
        for (const [i, p] of x) for (const [j, q] of y) {
            const c = winChance(b, m, i, j);
            for (const [t, v] of [[i, p * q * c], [j, p * q * (1 - c)]] as const) if (picks[g] === null || picks[g] === t) out.set(t, (out.get(t) ?? 0) + v);
        }
        won.push(out);
    }
    return [...won.at(-1)!.values()].reduce((n, p) => n + p, 0);
}

/** One letter a game: 0 or 1 is the side picked, x or y the side a simulation gave, - is open. */
export function encode(b: SimBracket, picks: Winners, shown: Winners): string {
    return shown.map((w, g) => (w === null ? '-' : (picks[g] === null ? 'xy' : '01')[sidesOf(b, shown, g).indexOf(w)])).join('');
}
export function decode(b: SimBracket, text: string | null): { picks: Winners; sim: Winners } {
    const picks = none(b), sim = none(b), shown = none(b);
    if (text?.length !== b.games.length) return { picks, sim };
    for (let g = 0; g < b.games.length; g++) {
        const side = '01xy'.indexOf(text[g]);
        if (side < 0) continue;
        const team = sidesOf(b, shown, g)[side % 2];
        shown[g] = team;
        (side < 2 ? picks : sim)[g] = team;
    }
    return { picks: settle(b, picks), sim };
}
