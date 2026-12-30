/**
 * A football team's games across every season the schedule tables hold, for the all-time series page ('team-series') and the
 * team history page ('team-history'): finals only, seen from one team's side, with the records both pages read off them.
 * Pure: resources/teamGames.ts reads the rows.
 */
import { roundNumber } from './misc';
import { formatRecord } from './resume';
import type { League } from './league';

export type FootballLeague = 'cfb' | 'nfl';

/** The columns both schedule tables have (cfb.schedule, nfl.espn_schedule). */
const COLUMNS = 'game_id,season,season_type_id,start_date,completed,neutral_site,home_id,home_team,home_abbreviation,home_points,'
    + 'away_id,away_team,away_abbreviation,away_points';
export const GAME_COLUMNS: Record<FootballLeague, string> = {
    // the poll ranks are the ones at kickoff; `notes` names a bowl
    cfb: `${COLUMNS},notes,home_rank,away_rank`,
    nfl: COLUMNS,
};

/** College poll ranks start here in the table; an earlier game's blank rank is unknown, not unranked. */
export const FIRST_RANKED_SEASON = 2004;
/** One score: a touchdown and a two-point conversion. */
export const ONE_SCORE = 8;

export interface ScheduleRow {
    game_id: number | string;
    season: number;
    season_type_id: number | null;
    start_date: string | null;
    completed: boolean | null;
    neutral_site: boolean | null;
    home_id: number | string | null;
    home_team: string | null;
    home_abbreviation: string | null;
    home_points: number | null;
    away_id: number | string | null;
    away_team: string | null;
    away_abbreviation: string | null;
    away_points: number | null;
    notes?: string | null;
    home_rank?: number | null;
    away_rank?: number | null;
}

export type Site = 'home' | 'away' | 'neutral';
export type Result = 'W' | 'L' | 'T';

/** One final, from the team's side. */
export interface TeamGame {
    gameId: string;
    season: number;
    /** ISO UTC kickoff */
    date: string;
    postseason: boolean;
    site: Site;
    opponent: { id: string; name: string; abbr: string; rank: number | null };
    rank: number | null;
    pf: number;
    pa: number;
    result: Result;
    /** a bowl's or a playoff game's name */
    note: string | null;
}

/** Ids under a million are not ESPN's: the table's second copy of a 2004 game carries one. */
const ESPN_ID_FLOOR = 1_000_000;
const DAY_MS = 86_400_000;
/** ESPN's season type for exhibition games, which count toward no record. */
const PRESEASON = 1;
const scheduleId = (id: unknown) => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
const pollRank = (rank: number | null | undefined) => rank != null && Number.isSafeInteger(rank) && rank > 0 ? rank : null;

/**
 * The finals among `rows`, one row a game, oldest first. The college table holds a few dozen games twice, under two ids and
 * sometimes with home and away switched (2004, 2008, 2012 and 2013 most of all): the same two teams with the same points a
 * day apart at most. The copy kept is the one with play-by-play behind it, which is ESPN's lower id. A canceled game is a
 * 0-0 row, so a scoreless final is not counted either: overtime has ruled one out in every season the tables hold.
 */
export function finals(rows: readonly ScheduleRow[]): ScheduleRow[] {
    const time = (r: ScheduleRow) => Date.parse(r.start_date ?? '');
    const espn = (r: ScheduleRow) => Number(r.game_id) >= ESPN_ID_FLOOR;
    const played = rows.filter((r) => r.completed === true && r.season_type_id !== PRESEASON && r.home_id != null && r.away_id != null && r.home_points != null && r.away_points != null
        && Number.isSafeInteger(r.home_points) && Number.isSafeInteger(r.away_points)
        && r.home_points >= 0 && r.away_points >= 0 && r.home_points + r.away_points > 0 && Number.isFinite(time(r))
        && [r.game_id, r.home_id, r.away_id].every(scheduleId) && Number(r.home_id) !== Number(r.away_id))
        .toSorted((a, b) => Number(espn(b)) - Number(espn(a)) || Number(a.game_id) - Number(b.game_id));
    // A reused game ID is a different failure from a schedule twin.
    // Decide which IDs are reliable before choosing the preferred copy.
    const resultKey = (r: ScheduleRow) => `${r.season}|${[`${r.home_id}:${r.home_points}`, `${r.away_id}:${r.away_points}`].sort().join('|')}`;
    const results = new Map<number, string | null>();
    for (const row of played) {
        const id = Number(row.game_id), key = resultKey(row), previous = results.get(id);
        results.set(id, previous === undefined || previous === key ? key : null);
    }
    const seen = new Map<string, number[]>();
    const kept = played.filter((r) => {
        const key = results.get(Number(r.game_id));
        if (!key) return false;
        results.delete(Number(r.game_id));
        const times = seen.get(key) ?? [];
        if (times.some((t) => Math.abs(t - time(r)) <= DAY_MS)) return false;
        seen.set(key, [...times, time(r)]);
        return true;
    });
    return kept.sort((a, b) => time(a) - time(b) || Number(a.game_id) - Number(b.game_id));
}

/** `rows` as one team's games, oldest first; a row it did not play in is left out. */
export function teamGames(rows: readonly ScheduleRow[], teamId: string | number): TeamGame[] {
    const id = String(teamId);
    return finals(rows).flatMap((r): TeamGame[] => {
        const home = String(r.home_id) === id;
        if (!home && String(r.away_id) !== id) return [];
        const [pf, pa] = home ? [r.home_points!, r.away_points!] : [r.away_points!, r.home_points!];
        return [{
            gameId: String(r.game_id),
            season: Number(r.season),
            date: r.start_date!,
            postseason: r.season_type_id === 3,
            site: r.neutral_site ? 'neutral' : home ? 'home' : 'away',
            opponent: home
                ? { id: String(r.away_id), name: r.away_team ?? '', abbr: r.away_abbreviation ?? r.away_team ?? '', rank: pollRank(r.away_rank) }
                : { id: String(r.home_id), name: r.home_team ?? '', abbr: r.home_abbreviation ?? r.home_team ?? '', rank: pollRank(r.home_rank) },
            rank: pollRank(home ? r.home_rank : r.away_rank),
            pf, pa,
            result: pf > pa ? 'W' : pf < pa ? 'L' : 'T',
            note: r.season_type_id === 3 ? cleanNote(r.notes) : null,
        }];
    });
}

const NOTE_KEEP = new Set(['BCS', 'CFP', 'GMAC', 'BBVA', 'SBC', 'DXL', 'FBC', 'AZ', 'FL', 'TX', 'LA', 'CA', 'AL', 'ON']);
const NOTE_SMALL = new Set(['AT', 'OF', 'THE', 'AND', 'FROM']);
/**
 * A postseason game's name from ESPN's note. The presenting sponsor is dropped, and a note written in capitals (most before
 * 2019) is put in title case. Many games before 2010 have no note: null, never a guess.
 */
export function cleanNote(note: string | null | undefined): string | null {
    const text = (note ?? '').replace(/\s*(?:-\s*)?\bpres(?:ented|\.)\s+by\b.*?(?=\s-\s|$)/i, '').replace(/\s+/g, ' ').trim();
    if (!text) return null;
    if (!/BOWL|CHAMPIONSHIP|SEMIFINAL/.test(text)) return text;
    return text.split(' ').map((word, i) => (NOTE_KEEP.has(word) ? word : NOTE_SMALL.has(word) ? (i ? word.toLowerCase() : word[0] + word.slice(1).toLowerCase())
        : word.replace(/[A-Z][A-Z'\u2019\u02bb]+/g, (w) => w[0] + w.slice(1).toLowerCase()))).join(' ');
}

export interface Tally { wins: number; losses: number; ties: number; games: number; pf: number; pa: number }
export function tally(games: readonly TeamGame[]): Tally {
    const out: Tally = { wins: 0, losses: 0, ties: 0, games: games.length, pf: 0, pa: 0 };
    for (const g of games) {
        if (g.result === 'W') out.wins++; else if (g.result === 'L') out.losses++; else out.ties++;
        out.pf += g.pf;
        out.pa += g.pa;
    }
    return out;
}
export const recordOf = (games: readonly TeamGame[]): string => formatRecord(tally(games));
/** Wins plus half the ties, over games; null with no games. */
export function winRate(t: Tally): number | null {
    return t.games > 0 ? (t.wins + t.ties / 2) / t.games : null;
}

/** The run of one result the games end on: { result: 'W', length: 7 }. */
export function streak(games: readonly TeamGame[]): { result: Result; length: number; since: number } | null {
    const last = games[games.length - 1];
    if (!last) return null;
    let i = games.length;
    while (i > 0 && games[i - 1].result === last.result) i--;
    return { result: last.result, length: games.length - i, since: games[i].season };
}

const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
/** A count in a sentence: a word through nine, a numeral above it. */
const countWord = (n: number) => COUNT_WORDS[n] ?? String(n);
/** The sentences under a series' leader, from the first team's side, oldest game first: how many meetings and since when, who
 * won the previous one or more, and the average score. One meeting has a score, not an average or a run. */
export function seriesSummary(games: readonly TeamGame[], a: string, b: string): string {
    const run = streak(games);
    if (!run) return '';
    const n = games.length, first = games[0].season, t = tally(games);
    if (n === 1) return `One meeting, in ${first}. The score was ${a} ${t.pf}, ${b} ${t.pa}.`;
    const count = countWord(n);
    const previous = run.result === 'T' ? 'The previous game was a tie.'
        : `${run.result === 'W' ? a : b} won the previous ${run.length === 1 ? 'game' : `${countWord(run.length)} games`}.`;
    return `${count[0].toUpperCase()}${count.slice(1)} meetings since ${first}. ${previous} The average score is ${a} ${roundNumber(t.pf / n, 1, 1)}, ${b} ${roundNumber(t.pa / n, 1, 1)}.`;
}

/** The longest winning run, the latest of equal ones. */
export function longestWins(games: readonly TeamGame[]): { length: number; from: TeamGame; to: TeamGame } | null {
    let best: { length: number; from: TeamGame; to: TeamGame } | null = null, start = 0;
    games.forEach((g, i) => {
        if (g.result !== 'W') { start = i + 1; return; }
        const length = i - start + 1;
        if (!best || length >= best.length) best = { length, from: games[start], to: g };
    });
    return best;
}

/** The win with the largest margin, the latest of equal ones. */
export function biggestWin(games: readonly TeamGame[]): TeamGame | null {
    return games.reduce<TeamGame | null>((best, g) => (g.result === 'W' && (!best || g.pf - g.pa >= best.pf - best.pa) ? g : best), null);
}

export interface RecordLine { label: string; games: TeamGame[] }
/** The record by situation. Ranked lines are college only, and only from the season the ranks start. */
export function recordLines(games: readonly TeamGame[], league: League): RecordLine[] {
    const ranked = games.filter((g) => g.season >= FIRST_RANKED_SEASON);
    const lines: RecordLine[] = [
        { label: 'Home', games: games.filter((g) => g.site === 'home') },
        { label: 'Away', games: games.filter((g) => g.site === 'away') },
        { label: 'Neutral Site', games: games.filter((g) => g.site === 'neutral') },
        { label: 'One-Score Games', games: games.filter((g) => Math.abs(g.pf - g.pa) <= ONE_SCORE) },
        ...(league === 'cfb' ? [
            { label: 'When Ranked', games: ranked.filter((g) => g.rank !== null) },
            { label: 'vs. Ranked Teams', games: ranked.filter((g) => g.opponent.rank !== null) },
        ] : []),
        { label: 'Postseason', games: games.filter((g) => g.postseason) },
    ];
    return lines.filter((l) => l.games.length > 0);
}

export interface SeasonLine { season: number; games: TeamGame[]; record: string; postseason: TeamGame[] }
/** One line a season, newest first. */
export function seasonLines(games: readonly TeamGame[]): SeasonLine[] {
    const by = Map.groupBy(games, (g) => g.season);
    return [...by].sort(([a], [b]) => b - a).map(([season, own]) => ({ season, games: own, record: recordOf(own), postseason: own.filter((g) => g.postseason) }));
}

/** `games` by `value`, highest first, the later game first when equal, cut to `n`. */
export const topGames = (games: readonly TeamGame[], value: (g: TeamGame) => number, n = 5): TeamGame[] =>
    games.toSorted((a, b) => value(b) - value(a) || b.date.localeCompare(a.date)).slice(0, n);
