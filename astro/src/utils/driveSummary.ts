/**
 * G2, 'game-drive-summary': the Drives panel's condensed drive summary (moved out of Team Stats, Jack 2026-12-13), from
 * the /process payload's `driveSummary` (the whole game), which sportsdataverse-py's cfb_drive_summary builds for both
 * leagues (python/app.py). One line of display strings per team, in the order the page passes teams (away, home).
 * Pure, so vitest runs it.
 */

interface DriveTeam { total_drives?: number; avg_start_text?: string | null }
interface DriveChartRow { team_id: string | number; obtained?: string | null; result?: string | null }
export interface DriveSummary { teams?: Record<string, DriveTeam>; chart?: DriveChartRow[] }

export interface DriveSummaryLine { teamId: string; drives: string; td: string; fg: string; punt: string; turnovers: string; start: string }

export type DriveEnd = 'td' | 'fg' | 'punt' | 'turnover';

/**
 * How a drive ended, from its chart `result`: ESPN's own free text, uppercased and passed through by the producer, so
 * the codes vary by season (RUSHING TD / FG GOOD before about 2014, TD / FG since) and a return TD names the play that
 * lost the ball (INT TD, FUMBLE RETURN TD, PUNT TD, BLOCKED PUNT TD). Word boundaries, so 2 POINT never reads as INT.
 * Anything else (downs, missed FG, end of half, safety) is null, so it is not one of the table's columns.
 */
export function driveEnd(result: string | null | undefined): DriveEnd | null {
    const r = String(result ?? '').trim().toUpperCase();
    if (/\bPUNT\b/.test(r)) return 'punt';
    if (/\b(INT|INTERCEPT\w*|FUMBLE)\b/.test(r)) return 'turnover';
    if (/^(FG|MADE FG|FG GOOD|FIELD GOAL)$/.test(r)) return 'fg';
    if (/^((RUSHING|PASSING) )?(TD|TOUCHDOWN)$/.test(r)) return 'td';
    return null;
}

/** One line per team for the whole game, or null when the payload has no summary (an older copy): the table is then left out. */
export function driveSummaryLines(summary: DriveSummary | null | undefined, teamIds: (string | number)[]): DriveSummaryLine[] | null {
    const teams = summary?.teams;
    if (!teams || !teamIds.some((id) => teams[String(id)])) return null;
    const chart = summary!.chart ?? [];
    return teamIds.map(String).map((id) => {
        const t = teams[id];
        const ends = chart.filter((c) => String(c.team_id) === id).map((c) => driveEnd(c.result));
        // drive results come from the chart, so a team the summary leaves out (or a payload with no chart) reads as dashes
        const n = (end: DriveEnd) => (t && chart.length ? String(ends.filter((x) => x === end).length) : '—');
        return {
            teamId: id,
            drives: typeof t?.total_drives === 'number' && Number.isFinite(t.total_drives) ? String(t.total_drives) : '—',
            td: n('td'), fg: n('fg'), punt: n('punt'), turnovers: n('turnover'),
            start: t?.avg_start_text || '—',
        };
    });
}
