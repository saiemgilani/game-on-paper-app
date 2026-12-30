/**
 * Fill in a playoff bracket (/playoff/pick, 'cfb-bracket-picker'): the state behind the picker, the same on the server and in the browser.
 * A pick is the winner's seed. The games run first round, quarterfinals, semifinals, final, each top to bottom, and the whole bracket fits
 * in a short string that goes in the link.
 */
import { bracketOrder, winChance } from './whatIf';

export interface PickTeam { seed: number; id: string; name: string; abbr: string; rating: number }
/** a game's winner by seed; null: not picked yet */
export type Picks = (number | null)[];
export interface PickGame {
    index: number;
    round: number;
    /** each side's seed, null while the game that feeds it is open */
    sides: [number | null, number | null];
    /** the earlier game each side comes from, null for a seed's first game */
    feeds: [number | null, number | null];
    pick: number | null;
    /** each side's chance to win this game, once both are known */
    chances: [number, number] | null;
}

const DIGITS = '123456789abcdefghijklmno';

/** The games of a field of 4, 12 or 24: `feeds` names a side by an earlier game's index, or by a seed. */
function draw(field: number): { round: number; feeds: [{ seed?: number; game?: number }, { seed?: number; game?: number }] }[] {
    const size = 2 ** Math.ceil(Math.log2(field));
    const order = bracketOrder(size);
    const games: ReturnType<typeof draw> = [];
    type Side = { seed?: number; game?: number };
    let sides: (Side | null)[] = order.map((s) => (s <= field ? { seed: s } : null));
    for (let round = 0; sides.length > 1; round++) {
        sides = Array.from({ length: sides.length / 2 }, (_, i): Side | null => {
            const [a, b] = [sides[2 * i], sides[2 * i + 1]];
            if (!a || !b) return a ?? b;
            games.push({ round, feeds: [a, b] });
            return { game: games.length - 1 };
        });
    }
    return games;
}

export const gameCount = (field: number): number => draw(field).length;

/** Every game as the picks so far leave it. A pick of a team that is not in its game (a bad link) is dropped, with all that rested on it. */
export function pickGames(teams: readonly PickTeam[], picks: Picks): PickGame[] {
    const rating = new Map(teams.map((t) => [t.seed, t.rating]));
    const out: PickGame[] = [];
    draw(teams.length).forEach((g, index) => {
        const sides = g.feeds.map((f) => f.seed ?? out[f.game!].pick) as [number | null, number | null];
        const [a, b] = sides;
        // the better seed is home in the twelve-team first round and the first two rounds of 24, everything else is on a neutral field
        const site = g.round < (({ 12: 1, 24: 2 } as Record<number, number>)[teams.length] ?? 0) ? 'home' : 'neutral';
        const p = a === null || b === null ? null : a < b ? winChance(rating.get(a)!, rating.get(b)!, site) : 1 - winChance(rating.get(b)!, rating.get(a)!, site);
        const pick = picks[index] ?? null;
        out.push({ index, round: g.round, sides, feeds: g.feeds.map((f) => f.game ?? null) as [number | null, number | null], pick: pick !== null && sides.includes(pick) && p !== null ? pick : null, chances: p === null ? null : [p, 1 - p] });
    });
    return out;
}
/** What an empty slot waits on: the feeding game's teams once both are known, else its round. */
export const waitingOn = (teams: readonly (string | null)[], round: string): string => `Winner of ${teams.every((t) => t !== null) ? teams.join(' vs. ') : `${round} game`}`;

const kept = (games: readonly PickGame[]): Picks => games.map((g) => g.pick);

/** The picks after choosing `seed` in a game; choosing it again clears the game. Later picks that no longer hold are cleared too. */
export function choose(teams: readonly PickTeam[], picks: Picks, game: number, seed: number): Picks {
    const next = kept(pickGames(teams, picks));
    next[game] = next[game] === seed ? null : seed;
    return kept(pickGames(teams, next));
}

/** The favorite of every game left open, given the picks already made. */
export function favorites(teams: readonly PickTeam[], picks: Picks): Picks {
    const out = [...picks];
    for (let i = 0; i < gameCount(teams.length); i++) {
        const g = pickGames(teams, out)[i];
        if (g.pick === null) out[i] = g.sides[g.chances![0] >= g.chances![1] ? 0 : 1];
    }
    return out;
}

/** The chance every pick made so far comes true, null with none made. */
export function pickOdds(games: readonly PickGame[]): number | null {
    const made = games.filter((g) => g.pick !== null);
    return made.length ? made.reduce((p, g) => p * g.chances![g.sides.indexOf(g.pick)], 1) : null;
}

export const encodePicks = (picks: Picks): string => picks.map((p) => (p === null ? '-' : DIGITS[p - 1])).join('');
export function decodePicks(teams: readonly PickTeam[], text: string | null): Picks {
    const count = gameCount(teams.length);
    const raw = Array.from({ length: count }, (_, i) => { const d = DIGITS.indexOf(text?.[i] ?? '-'); return d < 0 ? null : d + 1; });
    return kept(pickGames(teams, text?.length === count ? raw : raw.map(() => null)));
}

/** "about 1 in 5,300": two figures, since the ratings support no more. */
export function oneIn(p: number): string {
    const n = 1 / p;
    if (n < 10) return `about 1 in ${n.toFixed(1).replace(/\.0$/, '')}`;
    const step = 10 ** (Math.floor(Math.log10(n)) - 1);
    return `about 1 in ${(Math.round(n / step) * step).toLocaleString('en-US')}`;
}
