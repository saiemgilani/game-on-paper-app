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

/** One line per team for the whole game, or null when the payload has no summary (an older copy): the table is then left out. */
export function driveSummaryLines(summary: DriveSummary | null | undefined, teamIds: (string | number)[]): DriveSummaryLine[] | null {
    const teams = summary?.teams;
    if (!teams || !teamIds.some((id) => teams[String(id)])) return null;
    const chart = summary!.chart ?? [];
    return teamIds.map(String).map((id) => {
        const t = teams[id];
        const ends = chart.filter((c) => String(c.team_id) === id).map((c) => String(c.result ?? '').toUpperCase());
        // drive results come from the chart, so a team the summary leaves out (or a payload with no chart) reads as dashes
        const n = (...codes: string[]) => (t && chart.length ? String(ends.filter((x) => codes.includes(x)).length) : '—');
        return {
            teamId: id,
            drives: typeof t?.total_drives === 'number' && Number.isFinite(t.total_drives) ? String(t.total_drives) : '—',
            // the producer's codes (cfb_drive_summary.py): a pick-six or fumble-return TD is the offense's turnover,
            // a punt returned for a TD still its punt
            td: n('TD'), fg: n('FG', 'MADE FG'), punt: n('PUNT', 'PUNT RETURN TD'), turnovers: n('INT', 'FUMBLE', 'INT TD', 'FUMBLE TD'),
            start: t?.avg_start_text || '—',
        };
    });
}
