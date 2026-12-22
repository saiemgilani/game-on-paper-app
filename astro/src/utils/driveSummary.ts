/**
 * G2, 'game-drive-summary': the Drives panel's condensed drive summary (moved out of Team Stats, Jack 2026-12-13), from
 * the /process payload's `driveSummary` (the whole game), which sportsdataverse-py's cfb_drive_summary builds for both
 * leagues (python/app.py). One line of display strings per team, in the order the page passes teams (away, home).
 * Pure, so vitest runs it.
 */

interface DriveTeam { total_drives?: number; avg_start_text?: string | null }
interface DriveChartRow { team_id: string | number; period?: number | null; start_clock?: string | null; end_clock?: string | null; obtained?: string | null; result?: string | null }
interface DriveScore { team_id: string | number; period?: number | null; result?: string | null; finishing_play?: string | null }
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

/**
 * How a drive ESPN filed as a plain touchdown really ended (NM-0458). ESPN also writes `TD` when the points came on a
 * return, on the drive of either team: a kickoff return filed under the kicker, a pick-six or a punt return under the
 * team that lost the ball. The finishing play tells them apart. A pick-six is the drive team's turnover, a punt return
 * its punt, and a returned kickoff or a missed or blocked field goal none of the columns. Only the words before the
 * score count: after it come the conversion ("(Luke Doty intercepted)") and penalties enforced on the kickoff.
 * A fumble recovery for a score that is not worded as a return stays a touchdown: ESPN words the offense's own recovery
 * and the defense's alike ("recovered by <player> for a TD"), and own recoveries are most of them.
 */
export function touchdownDriveEnd(play: string | null | undefined): DriveEnd | null {
    const p = String(play ?? '').replace(/\([^)]*\)/g, ' ').split(/\bTD\b|\bTOUCHDOWN\b|\btwo-point\b/i)[0]!;
    if (/\bkickoff\b|\bon-?side\b|\bKO return\b|\bkicks? (for )?\d+ (yds?|yards)\b/i.test(p)) return null;
    if (/\b(field goal|FG)\b/i.test(p) && /\b(returns?|blocked|no good|missed)\b/i.test(p)) return null;
    if (/\bintercept|\bfumble return\b/i.test(p)) return 'turnover';
    if (/\bpunt/i.test(p)) return 'punt';
    return 'td';
}

/** Seconds left in regulation at a chart row's start or end, or null without a clock. `period` is the drive's first. */
function secondsLeft(c: DriveChartRow, which: 'start_clock' | 'end_clock'): number | null {
    const clock = (v: string | null | undefined) => {
        const m = /^(\d+):(\d\d)$/.exec(String(v ?? '').trim());
        return m ? Number(m[1]) * 60 + Number(m[2]) : null;
    };
    const at = clock(c[which]);
    const start = clock(c.start_clock);
    if (at === null || typeof c.period !== 'number' || c.period > 4) return null;
    // a drive that ends with more on the clock than it began with ran into the next quarter
    const period = which === 'end_clock' && start !== null && at > start ? c.period + 1 : c.period;
    return (4 - period) * 900 + at;
}

/**
 * Drives filed `FUMBLE` that kept the ball (NM-0459): a muffed punt the kicking team recovers, or a fumble won straight
 * back, is followed at once by another drive of the same team in the same half. "At once" is up to 15 seconds: ESPN
 * sometimes leaves the other side's drive out of the list, and then the clock jumps (or is missing), so that fumble
 * stays a turnover. A fumble returned for a score is also followed by the same team, on the kickoff, but it has a
 * `scores` row, written by the producer from the same result.
 */
function keptFumbles(chart: DriveChartRow[], scores: DriveScore[]): Set<DriveChartRow> {
    const half = (c: DriveChartRow) => (typeof c.period !== 'number' || c.period > 4 ? null : c.period > 2 ? 2 : 1);
    const isFumble = (r: string | null | undefined) => String(r ?? '').trim().toUpperCase() === 'FUMBLE';
    return new Set(chart.filter((c, i) => {
        const next = chart[i + 1];
        if (!isFumble(c.result) || !next || String(next.team_id) !== String(c.team_id)) return false;
        if (half(c) === null || half(next) !== half(c)) return false;
        const end = secondsLeft(c, 'end_clock');
        const start = secondsLeft(next, 'start_clock');
        if (end === null || start === null || end < start || end - start > 15) return false;
        return !scores.some((s) => isFumble(s.result) && String(s.team_id) === String(c.team_id) && s.period === c.period);
    }));
}

/** One line per team for the whole game, or null when the payload has no summary (an older copy): the table is then left out. */
export function driveSummaryLines(summary: DriveSummary | null | undefined, teamIds: (string | number)[]): DriveSummaryLine[] | null {
    const teams = summary?.teams;
    if (!teams || !teamIds.some((id) => teams[String(id)])) return null;
    const chart = summary!.chart ?? [];
    const scores = summary!.scores ?? [];
    const kept = keptFumbles(chart, scores);
    return teamIds.map(String).map((id) => {
        const t = teams[id];
        const mine = scores.filter((s) => String(s.team_id) === id);
        const ends = [
            ...chart.filter((c) => String(c.team_id) === id && !kept.has(c)).map((c) => driveEnd(c.result)),
            // a scoring drive its code missed (null above, so each drive counts once: the producer writes the chart row and
            // the scores row from the same result)
            ...mine.filter((s) => driveEnd(s.result) === null).map((s) => scoringPlayEnd(s.finishing_play)),
        ];
        // a touchdown code whose finishing play is a return
        for (const s of mine.filter((x) => driveEnd(x.result) === 'td')) {
            const end = touchdownDriveEnd(s.finishing_play);
            const at = ends.indexOf('td');
            if (end !== 'td' && at >= 0) ends[at] = end;
        }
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
