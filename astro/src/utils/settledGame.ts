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

/** A final that kicked off two days ago or more. Its processed payload is kept for good (resources/python.ts retrieveProcessedGame). */
export function isSettledFinal(comp: GameComp): boolean {
    return comp.status?.type?.completed === true && Date.now() - Date.parse(comp.date ?? '') >= 2 * 24 * 60 * 60 * 1000;
}
