// 'game-span-filter' (ACC-2026-0275): the football game page over one quarter, half, overtime or clock range
// (?span=, utils/span.ts parseSpan). GamePage.astro filters its play lists through these; the bar is
// components/game/GameSpanBar.astro.
import { parseSpan, type Span } from './span';

interface SpanPlay {
    period?: unknown;
    scrimmage_play?: unknown;
    ['start.adj_TimeSecsRem']?: unknown;
    ['drive.id']?: unknown;
}

/** The bar's order: each half after its two quarters. */
const CHOICES: [key: string, short: string][] = [
    ['q1', 'Q1'], ['q2', 'Q2'], ['h1', '1st half'], ['q3', 'Q3'], ['q4', 'Q4'], ['h2', '2nd half'], ['ot', 'OT'],
];
/** A half is offered once its second quarter has plays: until then it is the same plays as its first. */
const HALF_NEEDS: Record<string, string> = { h1: 'q2', h2: 'q4' };

/** The periods and halves this game has scrimmage plays in. */
export function spanChoices(plays: readonly SpanPlay[]): { key: string; short: string; label: string }[] {
    const snaps = plays.filter((p) => p.scrimmage_play == true);
    const has = (key: string) => snaps.some(parseSpan(key)!.test);
    return CHOICES.filter(([key]) => has(HALF_NEEDS[key] ?? key)).map(([key, short]) => ({ key, short, label: parseSpan(key)!.label }));
}

/** The span asked for, and whether this game has a play in it. An unreadable `?span=` is no span at all. */
export function pageSpan(raw: string | null, plays: readonly SpanPlay[]): { span: Span | null; empty: Span | null } {
    const asked = parseSpan(raw);
    if (!asked) return { span: null, empty: null };
    return plays.some(asked.test) ? { span: asked, empty: null } : { span: null, empty: asked };
}

/** A span inside a sentence: "in the 3rd quarter", "in overtime", "from Q1 10:00 to Q2 5:00". */
export function spanPhrase(span: Span): string {
    if (span.key === 'ot') return 'in overtime';
    return span.key.includes('-') ? `from ${span.label.replace('→', 'to')}` : `in the ${span.label}`;
}

/** WinProbabilityChart's `spanShade`: the first and last charted play in the span, or null when it charts none. */
export function spanShade(charted: readonly SpanPlay[], span: Span): { from: number; to: number; label: string } | null {
    const from = charted.findIndex(span.test);
    return from < 0 ? null : { from, to: charted.findLastIndex(span.test), label: span.label };
}

/** The drives whose first play is in the span, each kept whole: a drive that runs into the next period counts once. */
export function drivesInSpan<D extends { id: unknown }>(drives: D[], plays: readonly SpanPlay[], span: Span): D[] {
    return drives.filter((d) => {
        const first = plays.find((p) => p['drive.id'] == d.id);
        return !!first && span.test(first);
    });
}
