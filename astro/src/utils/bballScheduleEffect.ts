/**
 * B1.3 (ACC-2026-0331), behind 'bball-schedule-effect', college only: the basketball twin of the football team page's
 * Schedule Effect panel (utils/scheduleEffect.ts). The producer's per-game ledger (sportsdataverse-py `mbb_adjustment_ledger` /
 * `wbb_adjustment_ledger`, served as `team_adjustment_ledger`) splits the season Adj. EM exactly: every game counts 1/games and
 *
 *     game_adj_em = (off_eff - def_eff) + opp_adj_em - home_term
 *
 * so the season's Adj. EM is the mean raw margin, plus the opponents' mean Adj. EM (the schedule), plus the mean home-court
 * correction. Nothing is fitted here, only averaged.
 */
import { roundNumber } from './misc';

/** One team-game row of the ledger: the columns the panel reads. */
export interface BbLedgerRow {
    game_id: string | number;
    date: string;
    opp_team_id: string | number;
    opponent: string | null;
    is_home: boolean;
    neutral_site: boolean;
    off_eff: number;
    def_eff: number;
    /** points per 100 the site is worth to the team: + at home, - away, 0 on a neutral court */
    home_term: number;
    /** the opponent's season Adj. EM */
    opp_adj_em: number;
    game_adj_em: number;
    /** the team's rated games (each weighs 1/games) */
    games: number;
    /** the season Adj. EM, the same on every row */
    adj_em: number;
    /** the season Adj. EM minus what it would be without this game; null for a team's only game */
    loo_influence: number | null;
}

/** The columns `retrieveScheduleEffect` asks for. */
export { ledgerColumns as BB_LEDGER_COLUMNS } from './collegeLedger.mjs';

export interface BbLedgerGame {
    gameId: string;
    date: string;
    oppId: string;
    opponent: string;
    venue: 'home' | 'away' | 'neutral';
    /** points scored minus allowed per 100 possessions, unadjusted */
    raw: number;
    /** the opponent's Adj. EM: what the schedule adds to this game */
    schedule: number;
    /** what taking the home-court edge out adds: negative at home, positive away */
    court: number;
    adjusted: number;
    moved: number | null;
}

export interface BbScheduleEffect {
    raw: number;
    schedule: number;
    court: number;
    /** the season Adj. EM: raw + schedule + court */
    adjusted: number;
    /** every game, in date order */
    games: BbLedgerGame[];
}

/** Rows that do not add up to their own season value are not shown: the panel would contradict the number. */
const SUM_TOLERANCE = 1e-6;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const near = (a: number, b: number) => Math.abs(a - b) <= SUM_TOLERANCE;
const mean = (rows: readonly BbLedgerGame[], k: 'raw' | 'schedule' | 'court') => rows.reduce((s, r) => s + r[k], 0) / rows.length;

function validGame(row: BbLedgerRow): boolean {
    if (typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
        || !Number.isFinite(Date.parse(row.date)) || !new Date(row.date).toISOString().startsWith(row.date)) return false;
    if (typeof row.is_home !== 'boolean' || typeof row.neutral_site !== 'boolean') return false;
    if (row.neutral_site && row.home_term !== 0) return false;
    return [row.game_id, row.opp_team_id].every(id => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)));
}

/** The team-season's split, or null when the rows are not one whole, consistent team-season (a reload in progress, a cut read). */
export function bballScheduleEffect(rows: readonly BbLedgerRow[]): BbScheduleEffect | null {
    if (rows.length === 0 || !rows.every(validGame) || new Set(rows.map(r => String(r.game_id))).size !== rows.length) return null;
    if (!rows.every((r) => [r.off_eff, r.def_eff, r.home_term, r.opp_adj_em, r.game_adj_em, r.adj_em].every(finite))) return null;
    if (!rows.every((r) => r.games === rows.length && near(r.adj_em, rows[0].adj_em))) return null;
    const games = rows
        .map((r): BbLedgerGame => ({
            gameId: String(r.game_id),
            date: String(r.date).slice(0, 10),
            oppId: String(r.opp_team_id),
            opponent: r.opponent || 'Opponent',
            // a neutral-site game still names a home team, so neutral is asked first
            venue: r.neutral_site ? 'neutral' : r.is_home ? 'home' : 'away',
            raw: r.off_eff - r.def_eff,
            schedule: r.opp_adj_em,
            court: 0 - r.home_term,
            adjusted: r.game_adj_em,
            moved: finite(r.loo_influence) ? r.loo_influence : null,
        }))
        .toSorted((a, b) => a.date.localeCompare(b.date) || a.gameId.localeCompare(b.gameId));
    const [raw, schedule, court] = (['raw', 'schedule', 'court'] as const).map((k) => mean(games, k));
    const adjusted = rows[0].adj_em;
    if (!near(raw + schedule + court, adjusted) || !games.every((g) => near(g.raw + g.schedule + g.court, g.adjusted))) return null;
    return { raw, schedule, court, adjusted, games };
}

const tenth = (v: number) => Number(roundNumber(v, 1, 1)) || 0; // || 0: never -0

/** One decimal with its sign, a value that rounds to zero as "+0.0". */
export const fmtEm = (v: number | null | undefined): string => {
    if (!finite(v)) return '—';
    const t = tenth(v);
    return `${t < 0 ? '-' : '+'}${Math.abs(t).toFixed(1)}`;
};

/** "Duke Blue Devils opponents were 16.2 points per 100 possessions better than average, so the schedule adds that much." */
export function effectSentence(team: string, e: Pick<BbScheduleEffect, 'schedule'>): string {
    const s = tenth(e.schedule);
    if (s === 0) return `${team} opponents were average overall, so the schedule leaves the raw margin where it was.`;
    return `${team} opponents were ${Math.abs(s).toFixed(1)} points per 100 possessions ${s > 0 ? 'better' : 'worse'} than average, so the schedule ${s > 0 ? 'adds' : 'takes off'} that much.`;
}

/** The season block's published Adj. EM when it does not match this panel's (by more than rounding), else null. */
export const publishedMismatch = (e: Pick<BbScheduleEffect, 'adjusted'>, published: number | null | undefined): number | null =>
    (finite(published) && Math.abs(tenth(published) - tenth(e.adjusted)) > 0.15 ? published : null);
