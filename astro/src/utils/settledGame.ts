/** What ESPN's competition says about a football game, shared by the game page (routes/game.ts) and the kept copies (resources/python.ts). */
import { ESPN_INVALID_GAME_STATUS_NAMES } from '../resources/espn';

export type GameComp = { date?: string; status?: { type?: { name?: string; completed?: boolean } } };

type Competition = GameComp & {
    competitors?: ReadonlyArray<{ team?: { id?: string | number } | null } | null>;
};

/**
 * Whether the processor can build this game: not an invalid status (postponed, abandoned; ESPN_INVALID_GAME_STATUS_NAMES),
 * and no placeholder competitor. ESPN lists a team not known yet (a bowl before its selections) with a negative id, "TBD"
 * and no logos; sportsdataverse-py has nothing to build from it (NoDataError), so the page renders the pregame preview
 * without the call (401874403, 2026-12-05: every TBD-vs-TBD bowl was a 503).
 */
export function processable(comp: Competition | null | undefined): boolean {
    return !ESPN_INVALID_GAME_STATUS_NAMES.includes(comp?.status?.type?.name ?? '') && !hasPlaceholderCompetitor(comp);
}

/** ESPN's stand-in for a team not known yet: a negative team id (sportsdataverse-py's own test for it). */
export function hasPlaceholderCompetitor(comp: Competition | null | undefined): boolean {
    return (comp?.competitors ?? []).some((c) => String(c?.team?.id ?? '').trim().startsWith('-'));
}

const SETTLED_AFTER_MS = 2 * 24 * 60 * 60 * 1000;

/** A final that kicked off two days ago or more. Its processed payload is kept for good (resources/python.ts retrieveProcessedGame). */
export function isSettledFinal(comp: GameComp): boolean {
    return comp.status?.type?.completed === true && Date.now() - Date.parse(comp.date ?? '') >= SETTLED_AFTER_MS;
}

/**
 * Seconds until a final settles (isSettledFinal), or 0 for any other game: not final, already settled, or with no kickoff
 * to count from.
 */
export function secondsToSettle(comp: GameComp): number {
    const left = Date.parse(comp.date ?? '') + SETTLED_AFTER_MS - Date.now();
    return comp.status?.type?.completed === true && left > 0 ? Math.ceil(left / 1000) : 0;
}

/**
 * How long one computed copy of a final that has not settled serves everyone ('recent-final-copy'), in seconds: ten minutes
 * while the game is just over (kicked off under eight hours ago), when ESPN is still filling in the last plays, then six
 * hours, for its later stat corrections. 0: not such a final.
 */
export function recentFinalTtl(comp: GameComp): number {
    const left = secondsToSettle(comp);
    if (left === 0) return 0;
    return SETTLED_AFTER_MS / 1000 - left < 8 * 60 * 60 ? 10 * 60 : 6 * 60 * 60;
}
