// 'lean-game-html' (on since 2026-12-23): a settled final's game page sends the Team Stats island only what its first render shows.
// The island's props held every span's box score (the Game box plus each quarter, half and overtime) and every
// column of the season's percentile ladder, 647 KB of the page's 2.08 MB on /game/401856682. With the flag on, the
// island gets the Game box, the span keys for its select, and the ladder columns the Overall box ranks against.
// The other spans come from /game/<id>/spans.json (routes/gameSpans.ts) the first time a span is picked.
import { BOX_PERCENTILE_KEYS } from './binionBox';
import type { SDVSeasonPercentile } from '../resources/sdv';

/** The percentile-ladder fields the Team Stats island reads: the season (its caption) and each ranked column. */
export const LADDER_FIELDS: readonly string[] = ['season', ...new Set(Object.values(BOX_PERCENTILE_KEYS))];

/** Each ladder row with only LADDER_FIELDS. Values are untouched: the ranking compares them at 1e-9. */
export function ladderOnly(percentiles: SDVSeasonPercentile[]): SDVSeasonPercentile[] {
    return percentiles.map((p) => Object.fromEntries(LADDER_FIELDS.filter((f) => f in p).map((f) => [f, (p as any)[f]])) as SDVSeasonPercentile);
}

/** The island's first-render spans: the Game box alone, and every span key in the payload's order (the select's list). */
export function firstRenderSpans<T>(spans: Record<string, T>): { advBoxScoreSpans: Record<string, T>; spanKeys: string[] } {
    return { advBoxScoreSpans: 'all' in spans ? { all: spans.all } : {}, spanKeys: Object.keys(spans) };
}

/** What spans.json answers: every span but the Game box, which the page already has. */
export function laterSpans<T>(spans: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.entries(spans).filter(([k]) => k !== 'all'));
}

/**
 * 12 hex of the SHA-256 of a spans.json body. The page names the digest of the spans it left out (`h` in spansUrl) and
 * spans.json answers only a body with that digest, so a later read of the game (a settled copy rewritten in place, a
 * re-processed pin) is a 409, never another read's spans beside this page's Game box.
 */
export async function spansDigest(body: string): Promise<string> {
    const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
    return [...d.slice(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
