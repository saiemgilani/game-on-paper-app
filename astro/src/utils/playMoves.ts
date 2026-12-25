/**
 * What every set of daily games shares ('bball-mini-games', 'cfb-daily-games'): a game is the list of its moves, kept in the browser as
 * whole numbers by game, and the set's rules say which move may follow which. components/play/PlayBoard.svelte plays them.
 */
export type MovesOf<K extends string> = Record<K, number[]>;
export type RulesOf<K extends string> = Record<K, (move: number, before: readonly number[]) => boolean>;
export type DoneOf<K extends string> = Record<K, string | null>;
export type GameTab<K extends string> = { readonly key: K; readonly label: string };

const keysOf = <K extends string>(rules: RulesOf<K>) => Object.keys(rules) as K[];
export const emptyMoves = <K extends string>(rules: RulesOf<K>) => Object.fromEntries(keysOf(rules).map((k) => [k, []])) as unknown as MovesOf<K>;

/** The moves a browser kept, up to the first one the day's games don't allow. */
export function keptMoves<K extends string>(rules: RulesOf<K>, saved: string | null): MovesOf<K> {
    let from: unknown;
    try { from = JSON.parse(saved ?? ''); } catch { return emptyMoves(rules); }
    return Object.fromEntries(keysOf(rules).map((key) => {
        const list: unknown = from && typeof from === 'object' ? (from as Record<string, unknown>)[key] : null, kept: number[] = [];
        for (const move of Array.isArray(list) ? list : []) { if (!Number.isInteger(move) || move < 0 || !rules[key](move, kept)) break; kept.push(move); }
        return [key, kept];
    })) as MovesOf<K>;
}
/**
 * A move on top of what the browser holds by now, which another tab may have added to. `record` is what to keep: only this game's moves
 * change in it, so a game the page couldn't deal keeps its own. It is null, and nothing is added, when the game has moved on from what the
 * reader was shown, or the move isn't allowed.
 */
export function withMove<K extends string>(rules: RulesOf<K>, saved: string | null, shown: MovesOf<K>, game: K, move: number): { moves: MovesOf<K>; record: string | null } {
    const now = keptMoves(rules, saved);
    if (now[game].join() !== shown[game].join()) return { moves: now, record: null };
    let kept: unknown;
    try { kept = JSON.parse(saved ?? ''); } catch { /* nothing kept yet */ }
    const record = JSON.stringify({ ...emptyMoves(rules), ...(kept && typeof kept === 'object' ? kept : {}), [game]: [...now[game], move] }), moves = keptMoves(rules, record);
    return moves[game].length > now[game].length ? { moves, record } : { moves: now, record: null };
}
/** What "Copy my results" copies: scores only, so nobody's day is spoiled. */
export const resultsText = <K extends string>(heading: string, day: string, url: string, games: readonly GameTab<K>[], done: DoneOf<K>) =>
    [`Game on Paper ${heading}, ${day}`, ...games.filter((g) => done[g.key]).map((g) => `${g.label}: ${done[g.key]}`), url].join('\n');
