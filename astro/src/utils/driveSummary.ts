/**
 * G2, 'game-drive-summary': the Team Stats "Drive Summary" table, from the /process payload's `driveSummary` (the whole
 * game) and `driveSummarySpans` (each quarter and half), which sportsdataverse-py's cfb_drive_summary builds for both
 * leagues (python/app.py). Rows are labels plus one display string per team, in the order the page passes teams
 * (away, home), computed on the server so the island carries strings, not the payload. Pure, so vitest runs it.
 */
import { clockText } from './garbageTime';

export interface DriveSummaryRow { label: string; values: string[]; sub?: boolean }

interface DriveTeam {
    total_drives?: number; top_seconds?: number; forced_three_and_outs?: number; points_off_turnovers?: number;
    first_downs?: { rush?: number; pass?: number; penalty?: number };
    largest_lead?: number; time_leading_seconds?: number; top_by_quarter?: Record<string, number>;
}
interface DriveChartRow { team_id: string | number; obtained?: string | null; result?: string | null }
export interface DriveSummary { teams?: Record<string, DriveTeam>; chart?: DriveChartRow[] }

// the producer's codes; anything else counts as Other, so a new code never drops a drive from the totals
const OBTAINED: [string, string][] = [['KO', 'Kickoff'], ['PUNT', 'Punt'], ['INT', 'Interception'], ['FUM', 'Fumble'], ['DOWNS', 'Downs'], ['FG MISS', 'Missed FG']];
const LOST: [string, string][] = [['TD', 'Touchdown'], ['FG', 'Field goal'], ['PUNT', 'Punt'], ['INT', 'Interception'], ['FUMBLE', 'Fumble'],
    ['DOWNS', 'Downs'], ['MISSED FG', 'Missed FG'], ['END OF HALF', 'End of half'], ['END OF GAME', 'End of game']];

// the producer charges a drive's whole time to the quarter it started in, so these rows say so (a quarter's two can pass 15:00)
const quarter = (p: number) => `Drives started in ${p <= 4 ? `Q${p}` : p === 5 ? 'OT' : `${p - 4}OT`}`;

/** The table's rows for one window, or null when the payload has no summary for it (the table is then left out). */
export function driveSummaryRows(summary: DriveSummary | null | undefined, teamIds: (string | number)[]): DriveSummaryRow[] | null {
    const teams = summary?.teams;
    if (!teams || !teamIds.length || !teamIds.some((id) => teams[String(id)])) return null;
    const ids = teamIds.map(String);
    const per = (f: (t: DriveTeam) => number | undefined, fmt: (n: number) => string = String) =>
        ids.map((id) => { const v = teams[id] ? f(teams[id]) : undefined; return typeof v === 'number' && Number.isFinite(v) ? fmt(v) : '—'; });
    const counts = (field: 'obtained' | 'result', codes: [string, string][]): DriveSummaryRow[] => {
        const by = ids.map((id) => (summary!.chart ?? []).filter((c) => String(c.team_id) === id).map((c) => String(c[field] ?? '').toUpperCase()));
        // a team the summary leaves out reads as dashes here too, like its other rows
        const n = (i: number, keep: (x: string) => boolean) => (teams[ids[i]] ? String(by[i].filter(keep).length) : '—');
        const rows = codes.map(([code, label]) => ({ label, sub: true, values: by.map((_, i) => n(i, (x) => x === code)) }));
        rows.push({ label: 'Other', sub: true, values: by.map((_, i) => n(i, (x) => !codes.some(([c]) => c === x))) });
        // a row no team has is noise on a phone
        return rows.filter((r) => r.values.some((v) => v !== '0' && v !== '—'));
    };
    const periods = [...new Set(ids.flatMap((id) => Object.keys(teams[id]?.top_by_quarter ?? {})))].map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    const chart = !!summary!.chart?.length;
    return [
        { label: 'Drives', values: per((t) => t.total_drives) },
        ...(chart ? [{ label: 'Took over on', values: ids.map(() => '') }, ...counts('obtained', OBTAINED)] : []),
        ...(chart ? [{ label: 'Ended in', values: ids.map(() => '') }, ...counts('result', LOST)] : []),
        { label: 'Three-and-outs forced', values: per((t) => t.forced_three_and_outs) },
        { label: 'Points off turnovers', values: per((t) => t.points_off_turnovers) },
        { label: 'First downs', values: ids.map(() => '') },
        { label: 'Rushing', sub: true, values: per((t) => t.first_downs?.rush) },
        { label: 'Passing', sub: true, values: per((t) => t.first_downs?.pass) },
        { label: 'Penalty', sub: true, values: per((t) => t.first_downs?.penalty) },
        { label: 'Largest lead', values: per((t) => t.largest_lead) },
        { label: 'Time in lead', values: per((t) => t.time_leading_seconds, clockText) },
        { label: 'Time of possession', values: per((t) => t.top_seconds, clockText) },
        ...periods.map((p) => ({ label: quarter(p), sub: true, values: per((t) => t.top_by_quarter?.[String(p)], clockText) })),
    ];
}

/** Every window's rows: 'all' from `driveSummary`, each span key from `driveSummarySpans`; a window without a summary is absent. */
export function driveSummaryTables(game: { driveSummary?: DriveSummary | null; driveSummarySpans?: Record<string, DriveSummary> | null },
    teamIds: (string | number)[]): Record<string, DriveSummaryRow[]> {
    const out: Record<string, DriveSummaryRow[]> = {};
    for (const [key, s] of [['all', game.driveSummary], ...Object.entries(game.driveSummarySpans ?? {})] as [string, DriveSummary | null | undefined][]) {
        const rows = driveSummaryRows(s, teamIds);
        if (rows) out[key] = rows;
    }
    return out;
}
