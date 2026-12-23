/**
 * Helpers for the usage / situational / special-teams box sections
 * (sportsdataverse.football.usage_box). Pure functions so the components
 * stay declarative and the rules are unit-testable.
 */
import type { ProcessedBoxScore } from '../resources/python';
import { formatNumber, formatPercent } from './statDisplay';
import { recordOrNull } from './record';

/** Every section sportsdataverse.football.usage_box emits. */
const USAGE_SECTIONS = [
    'player_usage', 'position_group_usage', 'tackles', 'position_group_tackles',
    'st_kickers', 'st_punters', 'st_returners', 'st_blocks',
] as const;

/** The sections the two-team Situational & Special Teams panel reads. */
const SITUATIONAL_SECTIONS = ['team_usage', 'drive_scripting', 'st_team'] as const;

const anyRows = (box: Partial<ProcessedBoxScore> | null | undefined, keys: readonly (keyof ProcessedBoxScore)[]): boolean =>
    !!box && keys.some((k) => Array.isArray(box[k]) && box[k].length > 0);

/** The usage box is "present" when the processor emitted any section with at least one row. */
export function hasUsageBox(box: Partial<ProcessedBoxScore> | null | undefined): boolean {
    return anyRows(box, USAGE_SECTIONS);
}

/** Whether SituationalSplits has a table to render (so the page can skip an empty panel). */
export function hasSituationalSplits(box: Partial<ProcessedBoxScore> | null | undefined): boolean {
    return anyRows(box, SITUATIONAL_SECTIONS);
}

/**
 * The span boxes without the usage sections. The processor attaches all eleven
 * to every window, but only the full-game box renders them; the windowed boxes
 * are serialized into the SituationalSection island's props, where those rows
 * were pure page weight (+86 KB gzipped on an NFL game in PR #252's evidence).
 * Saved finals name a digest of what this returns (utils/leanGameHtml.ts): changing it needs a purge (CLAUDE.md, Feature flags).
 */
export function withoutUsageSections<T extends object>(spans: Record<string, T> | null | undefined): Record<string, T> {
    const out: Record<string, T> = {};
    for (const [span, box] of Object.entries(spans ?? {})) {
        const kept: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(box ?? {})) {
            if (!(USAGE_SECTIONS as readonly string[]).includes(k)) kept[k] = v;
        }
        out[span] = kept as T;
    }
    return out;
}

/** Rows of one team, by the section's team column. */
export function teamRows<T extends object>(rows: readonly T[] | undefined, teamId: string | number, key = 'pos_team'): T[] {
    if (!Array.isArray(rows)) return [];
    return rows.filter((r) => String(recordOrNull(r)?.[key]) === String(teamId));
}

/** Descending sort on a numeric key, nulls last, stable on the name. */
export function sortDesc<T extends object>(rows: T[], key: string, nameKey = 'player_name'): T[] {
    return [...rows].sort((a, b) => {
        const left = recordOrNull(a), right = recordOrNull(b);
        const av = left?.[key], bv = right?.[key];
        const an = av == null || Number.isNaN(Number(av)), bn = bv == null || Number.isNaN(Number(bv));
        if (an && bn) return String(left?.[nameKey] ?? '').localeCompare(String(right?.[nameKey] ?? ''));
        if (an) return 1;
        if (bn) return -1;
        return Number(bv) - Number(av) || String(left?.[nameKey] ?? '').localeCompare(String(right?.[nameKey] ?? ''));
    });
}

/**
 * 0.4123 -> "41.2%"; null -> "—". Thin aliases over `utils/misc`, which is
 * where every number the site prints is formatted: the site's rule is that a
 * number goes through `roundNumber`, and a second copy of that per utils file
 * is how two surfaces end up rounding the same value differently.
 */
export function pct(v: number | null | undefined, digits = 1): string {
    return formatPercent(v, digits);
}

/** A signed count: +1.4 / -0.6 / 0.0; null -> "—". */
export function signed(v: number | null | undefined, digits = 1): string {
    if (v == null || Number.isNaN(Number(v))) return '—';
    const n = Number(v);
    const s = n.toFixed(digits);
    return n > 0 ? `+${s}` : s;
}

/** A plain number with fixed digits; null -> "—". */
export function num(v: number | null | undefined, digits = 1): string {
    return formatNumber(v, digits);
}

/** "made/att" with a null-safe zero. */
export function madeOf(made: number | null | undefined, att: number | null | undefined): string {
    return `${made ?? 0}/${att ?? 0}`;
}

/**
 * player_name -> player_id for one team, from the sections that carry both.
 *
 * The ADVANCED box score (`ProcessedPassingBoxScore` and friends) has names and
 * no ids at all, so it can only link a player by borrowing the id the usage and
 * tackle rows of the same game already carry. The name is the only field the
 * two shapes share -- which is also how `PlayerBoxScore` already joins its
 * per-play extremes.
 *
 * Nothing makes `player_name` unique within a team, so a name that resolves to
 * two ids is DROPPED rather than resolved to whichever row came last: an
 * advanced-box name linking to the wrong player's page is worse than one that
 * links nowhere.
 */
export function playerIdsByName(box: Partial<ProcessedBoxScore> | null | undefined, teamId: string | number): Map<string, string> {
    const out = new Map<string, string>();
    const ambiguous = new Set<string>();
    const add = (rows: readonly { player_name?: string | null; player_id?: string | number | null }[]) => {
        for (const r of rows) {
            if (!r?.player_name || r?.player_id == null) continue;
            const name = String(r.player_name);
            if (ambiguous.has(name)) continue;
            const id = String(r.player_id);
            const seen = out.get(name);
            if (seen !== undefined && seen !== id) {
                out.delete(name);
                ambiguous.add(name);
            } else {
                out.set(name, id);
            }
        }
    };
    add(teamRows(box?.player_usage, teamId));
    add(teamRows(box?.st_kickers, teamId));
    add(teamRows(box?.st_punters, teamId));
    add(teamRows(box?.st_returners, teamId));
    add(teamRows(box?.tackles, teamId, 'def_pos_team'));
    add(teamRows(box?.st_blocks, teamId, 'def_pos_team'));
    return out;
}

/** The scripted / non-scripted pair for a team, keyed by script. */
export function scriptSplit<T extends { script: string }>(rows: readonly T[] | undefined, teamId: string | number): Record<string, T | undefined> {
    const mine = teamRows(rows, teamId);
    return {
        scripted: mine.find((r) => r.script === 'scripted'),
        non_scripted: mine.find((r) => r.script === 'non_scripted'),
    };
}
