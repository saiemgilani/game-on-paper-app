/**
 * B2/B3, behind 'cfb-schedule-effect' (college) and 'nfl-schedule-effect' (NFL): the team-season page's "Schedule effect" panel, from the producer's per-game
 * decomposition of the season Adj EPA/Play (sdv-py `cfb_adjusted_epa_ledger`, served as `team_adjustment_ledger`).
 * The season value is the sum of each game's contribution, and each contribution is a raw part (the team's own net
 * EPA/play on the fit's plays) plus a schedule part (the opponent's fitted strengths), so the panel only adds rows up.
 */
import type { SDVGame } from '../resources/sdv';
import type { League } from './league';

/** One team-game row of the ledger (the columns the panel reads). */
export interface LedgerRow {
    /** the ESPN event id; null on an NFL row before 2002 (nfl-raw has no ESPN library there), so no game link */
    game_id: string | number | null;
    week?: number | null;
    season_type?: number | null;
    team_id: string | number;
    opponent_id: string | number;
    site: 'home' | 'away' | 'neutral';
    off_plays: number;
    def_plays: number;
    raw_net_epa: number | null;
    schedule_adj: number | null;
    adj_net_epa: number | null;
    raw_contribution: number;
    schedule_contribution: number;
    contribution: number;
    net_adj_epa: number;
    game_influence?: number | null;
}

/** The columns `retrieveTeamAdjustmentLedger` asks for. */
export const LEDGER_COLUMNS = ['game_id', 'week', 'season_type', 'team_id', 'opponent_id', 'site', 'off_plays', 'def_plays',
    'raw_net_epa', 'schedule_adj', 'adj_net_epa', 'raw_contribution', 'schedule_contribution', 'contribution', 'net_adj_epa',
    'game_influence'];

export interface LedgerGame extends LedgerRow { opponent: string }

export interface ScheduleEffect {
    /** the team's own net EPA/play on the fit's plays, unadjusted (sum of the raw parts) */
    raw: number;
    /** what the opponents' strengths add (sum of the schedule parts): the schedule effect */
    schedule: number;
    /** the season Adj EPA/Play (raw + schedule) */
    adjusted: number;
    games: number;
    /** games with fit plays on one side only (that side's mean counts them, the other does not) */
    oneSided: number;
    offPlays: number;
    defPlays: number;
    /** the three games with the largest schedule part (|schedule_contribution|), largest first: the same number the
     *  table's "Schedule share" column shows, so the list is that column's top three, not a second measure */
    drivers: LedgerGame[];
    /** every game, in schedule order */
    rows: LedgerGame[];
}

/** Rows that do not add up to their own season value (to 1e-6) are not shown: the panel would contradict the number. */
export const SUM_TOLERANCE = 1e-6;

const sideName = (g: SDVGame, teamId: string): string | undefined =>
    (String(g.home_id) === teamId ? g.home_team : String(g.away_id) === teamId ? g.away_team : undefined) || undefined;

// the game's own row first; else any schedule row with the opponent in it. An NFL row whose game_id is null (some
// 1999 games) or not the schedule's id for that game (13 games 2003-2010, where nfl-raw's ESPN id and nflverse's differ,
// and nflverse repeats some ids across games) still gets a name rather than a bare team id.
const opponentName = (row: LedgerRow, byGame: Map<string, SDVGame>, events: readonly SDVGame[]): string => {
    const id = String(row.opponent_id);
    const g = byGame.get(String(row.game_id));
    for (const e of g ? [g, ...events] : events) {
        const name = sideName(e, id);
        if (name) return name;
    }
    return id;
};

export function scheduleEffect(rows: readonly LedgerRow[] | null | undefined, events: readonly SDVGame[] = []): ScheduleEffect | null {
    if (!rows?.length) return null;
    const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
    if (!rows.every((r) => finite(r.raw_contribution) && finite(r.schedule_contribution) && finite(r.contribution))) return null;
    const raw = rows.reduce((s, r) => s + r.raw_contribution, 0);
    const schedule = rows.reduce((s, r) => s + r.schedule_contribution, 0);
    const adjusted = rows[0].net_adj_epa;
    if (!Number.isFinite(adjusted) || Math.abs(raw + schedule - adjusted) > SUM_TOLERANCE) return null;
    // every row is raw + schedule and carries the same season value, or the ledger is not one team-season's
    if (!rows.every((r) => r.net_adj_epa === adjusted && Math.abs(r.raw_contribution + r.schedule_contribution - r.contribution) <= SUM_TOLERANCE)) return null;
    const byGame = new Map(events.map((g) => [String(g.game_id), g]));
    const games: LedgerGame[] = rows
        .map((r) => ({ ...r, opponent: opponentName(r, byGame, events) }))
        .toSorted((a, b) => (a.season_type ?? 0) - (b.season_type ?? 0) || (a.week ?? 0) - (b.week ?? 0) || String(a.game_id).localeCompare(String(b.game_id)));
    return {
        raw,
        schedule,
        adjusted,
        games: rows.length,
        oneSided: rows.filter((r) => r.off_plays === 0 || r.def_plays === 0).length,
        offPlays: rows.reduce((s, r) => s + r.off_plays, 0),
        defPlays: rows.reduce((s, r) => s + r.def_plays, 0),
        drivers: games.toSorted((a, b) => Math.abs(b.schedule_contribution) - Math.abs(a.schedule_contribution)).slice(0, 3),
        rows: games,
    };
}

// the sign of the rounded value, so a tiny negative prints +0.000, not −0.000
const signed = (v: number, digits = 3) => `${Number(v.toFixed(digits)) >= 0 ? '+' : '−'}${Math.abs(v).toFixed(digits)}`;
export const fmtEpa = (v: number | null | undefined, digits = 3): string => (v == null || !Number.isFinite(v) ? '—' : signed(v, digits));

/**
 * The schedule figure as shown: the shown adjusted minus the shown raw (each to 3 dp), so the three printed numbers
 * add up. Rounding the exact schedule part on its own can miss by 0.001 (raw +0.268, adjusted +0.361, schedule 0.0922
 * printed as 0.092), which reads as an arithmetic error on the page.
 */
export function shownSchedule(e: Pick<ScheduleEffect, 'raw' | 'adjusted'>): number {
    return Number((Number(e.adjusted.toFixed(3)) - Number(e.raw.toFixed(3))).toFixed(3));
}

/** "LSU's schedule adds 0.123 EPA/play: raw +0.016, adjusted +0.139." */
export function effectSentence(team: string, e: ScheduleEffect): string {
    const schedule = shownSchedule(e);
    const verb = schedule >= 0 ? 'adds' : 'takes away';
    return `${team}'s schedule ${verb} ${Math.abs(schedule).toFixed(3)} EPA/play: raw ${fmtEpa(e.raw)}, adjusted ${fmtEpa(e.adjusted)}.`;
}

/** B3: the weights beside the number. The fit's games: FBS vs FBS in college, the regular season in the NFL. */
export function weightsCaption(e: ScheduleEffect, league: League = 'cfb'): string {
    const partial = e.oneSided === 0 ? '' : ` (${e.oneSided} with fit plays on one side only, counted on that side)`;
    return `Averaged over ${e.games} ${league === 'nfl' ? 'regular-season' : 'FBS'} games${partial}; ${e.offPlays} offensive and ${e.defPlays} defensive plays in the fit. No preseason prior.`;
}
