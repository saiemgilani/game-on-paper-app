/**
 * G2, 'game-drive-summary': the Drives panel's condensed drive summary (moved out of Team Stats, Jack 2026-12-13), from
 * the /process payload's `driveSummary` (the whole game), which sportsdataverse-py's cfb_drive_summary builds for both
 * leagues (python/app.py). One line of display strings per team, in the order the page passes teams (away, home).
 * Pure, so vitest runs it.
 */

interface DriveTeam { total_drives?: number; avg_start_text?: string | null }
interface DriveChartRow { team_id: string | number; obtained?: string | null; result?: string | null }
interface DriveScore { team_id: string | number; result?: string | null; finishing_play?: string | null }
export interface DriveSummary { teams?: Record<string, DriveTeam>; chart?: DriveChartRow[]; scores?: DriveScore[] }

export interface DriveSummaryLine { teamId: string; drives: string; td: string; fg: string; punt: string; turnovers: string; start: string }

export type DriveEnd = 'td' | 'fg' | 'punt' | 'turnover';

/**
 * How a drive ended, from its chart `result`: ESPN's own free text, uppercased and passed through by the producer, so
 * the codes vary by season (RUSHING TD / FG GOOD before about 2014, TD / FG since) and a return TD names the play that
 * lost the ball (INT TD, FUMBLE RETURN TD, PUNT TD, BLOCKED PUNT TD). Word boundaries, so 2 POINT never reads as INT.
 * 2004's doubles it (PASSING TD TD). A safety (FUMBLE, SF) is none of the columns, nor are downs, a missed or blocked
 * FG or the clock running out: null. A scoring drive whose code reads null is read from its play instead (scoringPlayEnd).
 */
export function driveEnd(result: string | null | undefined): DriveEnd | null {
    const r = String(result ?? '').trim().toUpperCase();
    if (/\b(SF|SAFETY)\b/.test(r)) return null;
    if (/\bPUNT\b/.test(r)) return 'punt';
    if (/\b(INT|INTERCEPT\w*|FUMBLE)\b/.test(r)) return 'turnover';
    if (/^(FG|MADE FG|FG GOOD|FIELD GOAL)$/.test(r)) return 'fg';
    if (/^((RUSHING|PASSING) )?(TD|TOUCHDOWN)( TD)?$/.test(r)) return 'td';
    return null;
}

/**
 * A scoring drive whose `result` reads as none of the columns (a clock code such as END OF HALF TD, DOWNS, an empty
 * code, BLOCKED FG TD): the payload's `scores` row carries its finishing play, which says how it ended. A pick-six,
 * fumble return or punt return is still the drive team's turnover or punt; a safety or a missed or blocked kick
 * returned for a score is none of the columns. Loose on purpose: CFB and NFL word the same play differently
 * ("Fumble Return" / "fumbled, recovered by", "field goal is BLOCKED").
 */
export function scoringPlayEnd(play: string | null | undefined): DriveEnd | null {
    const p = String(play ?? '');
    if (/safety|\bblocked\b|\bmissed\b|no good/i.test(p)) return null;
    if (/intercept|fumble/i.test(p)) return 'turnover';
    if (/\bpunts?\b/i.test(p)) return 'punt';
    if (/field goal|\bFG\b/i.test(p)) return 'fg';
    if (/\b(TD|touchdown)\b|\byd (run|pass)\b/i.test(p)) return 'td';
    return null;
}

/** One line per team for the whole game, or null when the payload has no summary (an older copy): the table is then left out. */
export function driveSummaryLines(summary: DriveSummary | null | undefined, teamIds: (string | number)[]): DriveSummaryLine[] | null {
    const teams = summary?.teams;
    if (!teams || !teamIds.some((id) => teams[String(id)])) return null;
    const chart = summary!.chart ?? [];
    return teamIds.map(String).map((id) => {
        const t = teams[id];
        const ends = [
            ...chart.filter((c) => String(c.team_id) === id).map((c) => driveEnd(c.result)),
            // a scoring drive its code missed (null above, so each drive counts once: the producer writes the chart row and
            // the scores row from the same result)
            ...(summary!.scores ?? []).filter((s) => String(s.team_id) === id && driveEnd(s.result) === null).map((s) => scoringPlayEnd(s.finishing_play)),
        ];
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
