/** All-time meetings of two teams ('bball-series-history', ACC-2026-0524), as far back as our schedules go: the record, where, the run and the scores. */
export interface MeetingRow {
    game_id: number | string; season: number | string; season_type: number | string; game_date: string; home_id: number | string; away_id: number | string;
    home_score: number | string | null; away_score: number | string | null; neutral_site: boolean | string | null; notes_headline: string | null;
}
export interface Meeting { id: string; season: number; date: string; where: 'home' | 'away' | 'neutral'; /** the first team's points, then the second's */ points: [number, number]; postseason: boolean }
export interface SeriesHistory {
    meetings: Meeting[]; wins: number; losses: number;
    split: Record<Meeting['where'], [number, number]>;
    /** the first team's average margin */
    margin: number;
    /** who won the last games, and how many in a row */
    streak: { first: boolean; games: number };
    biggest: Meeting;
}

const PRESEASON = 1;
const yes = (v: unknown) => v === true || v === 'true';

/** Newest first; preseason games and games not played are left out. null without a meeting. */
export function seriesHistory(rows: readonly MeetingRow[], firstEspnId: number): SeriesHistory | null {
    const meetings = [...new Map(rows.map((r) => [String(r.game_id), r])).values()].flatMap((r): Meeting[] => {
        const home = Number(r.home_score), away = Number(r.away_score), atHome = Number(r.home_id) === firstEspnId;
        if (Number(r.season_type) === PRESEASON || r.home_score == null || r.away_score == null || !(home || away) || home === away) return [];
        return [{ id: String(r.game_id), season: Number(r.season), date: r.game_date.slice(0, 10), where: yes(r.neutral_site) ? 'neutral' : atHome ? 'home' : 'away',
            points: atHome ? [home, away] : [away, home], postseason: Number(r.season_type) === 3 }];
    }).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));
    if (!meetings.length) return null;
    const won = (m: Meeting) => m.points[0] > m.points[1], gap = (m: Meeting) => m.points[0] - m.points[1];
    const split: SeriesHistory['split'] = { home: [0, 0], away: [0, 0], neutral: [0, 0] };
    for (const m of meetings) split[m.where][won(m) ? 0 : 1]++;
    const first = won(meetings[0]), end = meetings.findIndex((m) => won(m) !== first);
    const wins = meetings.filter(won).length;
    return { meetings, wins, losses: meetings.length - wins, split, margin: meetings.reduce((n, m) => n + gap(m), 0) / meetings.length,
        streak: { first, games: end < 0 ? meetings.length : end }, biggest: meetings.reduce((a, b) => (Math.abs(gap(b)) > Math.abs(gap(a)) ? b : a)) };
}
