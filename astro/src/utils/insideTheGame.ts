/**
 * The pure steps behind the Inside the Game panels ('bball-inside-the-game'): names, signed numbers, a team's leaders,
 * the zone rows by type, and a game report's shots in order with each team's expected makes. Every number is nba.com's;
 * these only pick, order and add up what it published (a team's expected makes are the sum of its shots' expected FG%).
 */
import type { ReportShotRow, SpotlightRow, ZoneRow } from '../resources/insideTheGame';

/** The data source line every panel carries. */
export const ITG_SOURCE = { label: 'NBA.com Inside the Game', href: 'https://www.nba.com/inside-the-game' } as const;

export const fullName = (first: string | null | undefined, last: string | null | undefined) => [first, last].filter(Boolean).join(' ');

/** 0.066 -> "+0.066", -0.1 -> "−0.100"; null -> "—". */
export const signed = (v: number | null | undefined, digits = 2) =>
    v == null || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;

/** The top `n` rows by `value`, highest first; rows without a value are left out. */
export function teamLeaders<T>(rows: T[], value: (r: T) => number | null | undefined, n = 3): T[] {
    return rows.filter((r) => value(r) != null && Number.isFinite(value(r)!)).sort((a, b) => value(b)! - value(a)!).slice(0, n);
}

/** The team's two zone rows: playing zone (defense) and facing it (offense); either may be missing. */
export function zoneByType(rows: ZoneRow[]): { defense: ZoneRow | null; offense: ZoneRow | null } {
    const of = (t: string) => rows.find((r) => r.type?.toLowerCase() === t) ?? null;
    return { defense: of('defense'), offense: of('offense') };
}

/** "11:42" or "PT11M42.00S" as seconds left in the period; null when it reads as neither. */
export function clockSeconds(clock: string | null | undefined): number | null {
    if (!clock) return null;
    const iso = clock.match(/^PT(?:(\d+)M)?(?:([\d.]+)S)?$/);
    if (iso) return Number(iso[1] ?? 0) * 60 + Number(iso[2] ?? 0);
    const mmss = clock.match(/^(\d+):(\d+(?:\.\d+)?)$/);
    return mmss ? Number(mmss[1]) * 60 + Number(mmss[2]) : null;
}

/** The game's shots in game order: by period, then the clock running down; shots with an unreadable clock follow the
 * period's readable ones in read order (one total order, so the sort is stable for any mix). */
export function shotsInOrder(shots: ReportShotRow[]): ReportShotRow[] {
    return shots.map((s, i) => ({ s, i, c: clockSeconds(s.game_clock) })).sort((a, b) =>
        (a.s.period ?? 0) - (b.s.period ?? 0)
        || (a.c == null ? 1 : 0) - (b.c == null ? 1 : 0)
        || (a.c != null && b.c != null ? b.c - a.c : 0)
        || a.i - b.i).map(({ s }) => s);
}

/** A clip link from the data, only when it is an https URL (a `javascript:` or other scheme draws no link). */
export const clipHref = (url: string | null | undefined): string | null => (url && /^https:\/\//i.test(url) ? url : null);

export interface TeamShotLine { teamId: number; team: string; shots: number; makes: number; expected: number; counted: number }

/** Each shooting team's attempts, makes and expected makes (the sum of its shots' expected FG%, over the shots that have one
 * and a known result: `counted`). The panel shows expected only when `counted === shots`, so both sides cover the same shots. */
export function teamShotLines(shots: ReportShotRow[]): TeamShotLine[] {
    const by = new Map<number, TeamShotLine>();
    for (const s of shots) {
        if (s.shooter_team_id == null) continue;
        const t = by.get(s.shooter_team_id) ?? { teamId: s.shooter_team_id, team: s.shooter_team_abbreviation ?? '', shots: 0, makes: 0, expected: 0, counted: 0 };
        t.shots += 1;
        if (s.shot_made) t.makes += 1;
        if (s.shot_made != null && s.exp_fg_pct != null && Number.isFinite(s.exp_fg_pct)) { t.expected += s.exp_fg_pct; t.counted += 1; }
        by.set(s.shooter_team_id, t);
    }
    return [...by.values()];
}

export const SPOTLIGHT_MODULES = ['gravity', 'leverage', 'defensive'] as const;
export const SPOTLIGHT_LABEL: Record<(typeof SPOTLIGHT_MODULES)[number], string> = { gravity: 'Gravity', leverage: 'Leverage', defensive: 'Defense' };

/** The spotlights by module, in nba.com's order; a module with no row is left out. */
export function spotlightsByModule(rows: SpotlightRow[]): { module: (typeof SPOTLIGHT_MODULES)[number]; rows: SpotlightRow[] }[] {
    return SPOTLIGHT_MODULES.map((m) => ({ module: m, rows: rows.filter((r) => r.module?.toLowerCase() === m && r.player_id != null) })).filter((g) => g.rows.length > 0);
}
