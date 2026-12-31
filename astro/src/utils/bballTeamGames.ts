/**
 * Two boards over a season's finished games, a line a team: each team's best, worst and typical game ('bball-team-range', ACC-2026-0539) and its
 * record against the closing spread and total ('bball-betting-record', ACC-2026-0523). The scores are the schedule's; the spread's and total's
 * results are the producer's (sdv-db game_lines).
 */
export interface GameRow {
    id: number | string; game_date: string | null; season_type?: number | null; type_abbreviation?: string | null; status_type_completed: boolean | string | null;
    home_id: number | string | null; away_id: number | string | null; home_abbreviation: string | null; away_abbreviation: string | null;
    home_score: number | string | null; away_score: number | string | null;
}
export interface LineRow { game_id: number | string; spread_home_close: number | null; ats_result: 'home' | 'away' | 'push' | null; total_result: 'over' | 'under' | 'push' | null }
export interface TeamGame { id: string; date: string; home: boolean; opp: string; scored: number; allowed: number }

/** Every finished game twice, once a side, by ESPN team id. The pros' boards are the regular season: ESPN's type 2 without the Cup final
 *  (`CC`), which counts in no standings; the All-Star sides are no team of ours. College's are every game. */
export function gamesByTeam(rows: readonly GameRow[], regularOnly: boolean): Map<string, TeamGame[]> {
    const out = new Map<string, TeamGame[]>();
    for (const g of rows) {
        const home = g.home_score === null ? NaN : Number(g.home_score), away = g.away_score === null ? NaN : Number(g.away_score);
        // a finished game never ends level: a canceled one is 0-0
        if (String(g.status_type_completed) !== 'true' || !Number.isFinite(home) || !Number.isFinite(away) || home === away || (regularOnly && (Number(g.season_type) !== 2 || g.type_abbreviation === 'CC'))) continue;
        const add = (team: unknown, game: TeamGame) => { const own = out.get(String(team)); if (own) own.push(game); else out.set(String(team), [game]); };
        const base = { id: String(g.id), date: g.game_date ?? '' };
        add(g.home_id, { ...base, home: true, opp: g.away_abbreviation ?? '', scored: home, allowed: away });
        add(g.away_id, { ...base, home: false, opp: g.home_abbreviation ?? '', scored: away, allowed: home });
    }
    return out;
}

export const RANGE_STATS = [
    { key: 'margin', label: 'Margin', of: (g: TeamGame) => g.scored - g.allowed, lowBetter: false },
    { key: 'scored', label: 'Points scored', of: (g: TeamGame) => g.scored, lowBetter: false },
    { key: 'allowed', label: 'Points allowed', of: (g: TeamGame) => g.allowed, lowBetter: true },
] as const;
export type RangeStat = (typeof RANGE_STATS)[number];
export const RANGE_SORTS = ['worst', 'low', 'mid', 'high', 'best', 'gap'] as const;
export type RangeSort = (typeof RANGE_SORTS)[number];
export interface RangeLine { games: number; worst: TeamGame; best: TeamGame; values: Record<RangeSort, number> }

/** The value a share of the way through sorted numbers, straight between the two it falls between. */
export function quantile(sorted: readonly number[], q: number): number {
    const at = (sorted.length - 1) * q, i = Math.floor(at);
    return sorted[i] + (sorted[Math.min(i + 1, sorted.length - 1)] - sorted[i]) * (at - i);
}
/** Fewer games than this say nothing about a floor. */
export const RANGE_MIN_GAMES = 5;
/** `trim` leaves out the team's single best and single worst game, so one freak night does not set its floor. Null: too few games. */
export function teamRange(games: readonly TeamGame[], stat: RangeStat, trim: boolean): RangeLine | null {
    const sign = stat.lowBetter ? -1 : 1;
    // worst first, whichever way the stat runs; the earlier game wins a tie
    const all = [...games].sort((a, b) => sign * (stat.of(a) - stat.of(b)) || a.date.localeCompare(b.date));
    const kept = trim ? all.slice(1, -1) : all;
    if (kept.length < RANGE_MIN_GAMES) return null;
    const v = kept.map((g) => sign * stat.of(g)), at = (q: number) => sign * quantile(v, q), worst = kept[0], best = kept.at(-1)!;
    return { games: kept.length, worst, best, values: { worst: stat.of(worst), low: at(0.1), mid: at(0.5), high: at(0.9), best: stat.of(best), gap: Math.abs(at(0.9) - at(0.1)) } };
}
/** Best first by a column; the smallest gap is first, being the steadiest team. */
export const rangeOrder = (sort: RangeSort, stat: RangeStat) => (a: RangeLine, b: RangeLine) => (sort === 'gap' || stat.lowBetter ? 1 : -1) * (a.values[sort] - b.values[sort]);

export interface Tally { w: number; l: number; p: number }
export const BET_COLUMNS = ['all', 'favorite', 'underdog', 'home', 'away'] as const;
export type BetColumn = (typeof BET_COLUMNS)[number];
export type BetSort = BetColumn | 'edge';
export interface BetLine { lined: number; ats: Record<BetColumn, Tally>; totals: Tally; /** points per game better than the spread */ edge: number }

const tally = (): Tally => ({ w: 0, l: 0, p: 0 });
/** Null: none of the team's games has a graded spread. */
export function teamBets(games: readonly TeamGame[], lines: ReadonlyMap<string, LineRow>): BetLine | null {
    const ats = Object.fromEntries(BET_COLUMNS.map((c) => [c, tally()])) as Record<BetColumn, Tally>, totals = tally();
    let lined = 0, edge = 0;
    for (const g of games) {
        const l = lines.get(g.id);
        if (!l) continue;
        if (l.total_result) totals[l.total_result === 'over' ? 'w' : l.total_result === 'under' ? 'l' : 'p']++;
        if (l.spread_home_close === null || !l.ats_result) continue;
        // the spread is the home team's: -5 gives five points
        const spread = g.home ? l.spread_home_close : -l.spread_home_close;
        const result = l.ats_result === 'push' ? 'p' : (l.ats_result === 'home') === g.home ? 'w' : 'l';
        lined++;
        edge += g.scored - g.allowed + spread;
        ats.all[result]++;
        ats[g.home ? 'home' : 'away'][result]++;
        if (spread !== 0) ats[spread < 0 ? 'favorite' : 'underdog'][result]++;
    }
    return lined ? { lined, ats, totals, edge: edge / lined } : null;
}
/** Wins over wins and losses, a push being neither; null without a decision. */
export const tallyPct = (t: Tally): number | null => (t.w + t.l ? t.w / (t.w + t.l) : null);
/** The games behind a column's record: the margin is over every game with a line, as the whole record is. */
export const betGames = (l: BetLine, sort: BetSort): number => { const t = l.ats[sort === 'edge' ? 'all' : sort]; return t.w + t.l + t.p; };
export const BET_MIN_GAMES = 10;
/**
 * Orders a board best first and puts the rows with few games in the sorted column below the rest, in the same order. Books price a minority of women's
 * college games, so some teams have one line all season, and 1-0 is not the best record. The floor is BET_MIN_GAMES, or half the most games of any
 * row while that is fewer (a season's first weeks), so a board always has ranked rows. `ranked` is how many come before the rest.
 */
export function rankBets<T extends { line: BetLine }>(rows: readonly T[], sort: BetSort): { rows: T[]; ranked: number; floor: number } {
    const value = (l: BetLine) => (sort === 'edge' ? l.edge : tallyPct(l.ats[sort]) ?? -1);
    const floor = Math.min(BET_MIN_GAMES, Math.ceil(Math.max(0, ...rows.map((r) => betGames(r.line, sort))) / 2));
    const ordered = [...rows].sort((a, b) => value(b.line) - value(a.line) || b.line.edge - a.line.edge), enough = (r: T) => betGames(r.line, sort) >= floor;
    const top = ordered.filter(enough);
    return { rows: [...top, ...ordered.filter((r) => !enough(r))], ranked: top.length, floor };
}
export const tallyText = (t: Tally): string => `${t.w}-${t.l}${t.p ? `-${t.p}` : ''}`;

/** One head coach of a team's season (`coach_seasons`). */
export interface CoachSeasonRow { team_id: number | string; coach_id: number | string; coach: string | null; games: number; team_games: number; wins: number }
/**
 * Each coach's own games of a team's season. The table counts a coach's games and wins without naming the games, but a job is a run of games from the
 * season's start or to its end: a coach of every game has them all, and any other the one run of that many games with that many wins. A coach whose
 * run fits at both ends, at neither, or over another's is left out, not guessed.
 */
export function coachRuns(games: readonly TeamGame[], coaches: readonly CoachSeasonRow[]): { coach: CoachSeasonRow; games: TeamGame[] }[] {
    const all = [...games].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)), n = all.length;
    const wins = (run: readonly TeamGame[]) => run.filter((g) => g.scored > g.allowed).length;
    if (coaches.length === 1 && coaches[0].games === coaches[0].team_games) return [{ coach: coaches[0], games: all }];
    const runs = coaches.flatMap((coach) => {
        if (!(coach.games > 0 && coach.games < n) || coach.team_games !== n) return [];
        const fit = [{ from: 0, to: coach.games }, { from: n - coach.games, to: n }].filter((r) => wins(all.slice(r.from, r.to)) === coach.wins);
        return fit.length === 1 ? [{ coach, ...fit[0] }] : [];
    });
    return runs.filter((r) => runs.every((o) => o === r || o.to <= r.from || o.from >= r.to)).map((r) => ({ coach: r.coach, games: all.slice(r.from, r.to) }));
}
