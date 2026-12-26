/**
 * Our line and total beside the market's (/lines, 'cfb-line-board'): what the pregame model made each game between two FBS teams, which side of
 * the closing number that is, and whether it was right. The margin is the site's pregame model (resources/sdv/predictions.ts) on ratings that lean
 * on last season while this one is young, as /win-totals has them. The total is python/tools/fit_game_totals.py's, which writes
 * static/game-totals-model.json with its held-out record; `expectedTotal` repeats that script's steps, so change both together. Pure;
 * resources/lineBoard.ts reads.
 */
import MODEL from '../static/game-totals-model.json';
import MARGIN from '../static/win-chances-model.json';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../resources/sdv/predictions';
import type { Tally } from './bballTeamGames';
import { gameState, weekKey, weekLabel, type GameState } from './unitBattles';

/** The first season the total never saw: every pick on the page is out of sample. */
export const LINES_FIRST_SEASON = MODEL.holdout[0];
export const LINES_HELD_OUT = { train: MODEL.train, ...MODEL.record };
/** What a bettor laying 11 to win 10 has to get right to break even. */
export const BREAK_EVEN = 11 / 21;

type Id = number | string;
export interface LineGameRow {
    game_id: Id; season: Id; week: number | null; season_type: string; start_date: string; neutral_site: boolean | null;
    home_team_id: Id; home_team: string; home_points: number | null;
    away_team_id: Id; away_team: string; away_points: number | null;
    /** the home team's: -5 gives five points */
    spread: number | null; spread_open: number | null; over_under: number | null; over_under_open: number | null;
}
export const LINE_GAME_COLUMNS = ['game_id', 'season', 'week', 'season_type', 'start_date', 'neutral_site',
    ...['home', 'away'].flatMap((s) => [`${s}_team_id`, `${s}_team`, `${s}_points`]), 'spread', 'spread_open', 'over_under', 'over_under_open'].join(',');
export interface LineRatingRow { team_id: Id; through_week: number; games: number | null; adj_net: number | null; adj_off_epa: number | null; adj_def_epa: number | null; off_pace: number | null }
export const LINE_RATING_COLUMNS = 'team_id,through_week,games,adj_net,adj_off_epa,adj_def_epa,off_pace';
/** A season's games between two FBS teams, finished or not. */
export interface LineScoreRow { game_id: Id; start_date: string | null; completed: boolean | null; home_id: Id; home_points: number | null; away_id: Id; away_points: number | null }
export interface LineTables {
    games: readonly LineGameRow[];
    ratings: readonly LineRatingRow[]; lastRatings: readonly LineRatingRow[];
    scores: readonly LineScoreRow[]; lastScores: readonly LineScoreRow[];
}

export type Grade = 'right' | 'wrong' | 'push';
export interface Call<S extends string> {
    /** null: the market never opened it, or the game has no close */
    open: number | null; close: number | null; ours: number;
    /** the side of the close our number is on; null without a close, or on the same number */
    pick: S | null;
    /** null before the game is over */
    grade: Grade | null;
}
export interface LineTeam { id: number; name: string; points: number | null }
export interface LineGame {
    id: number; neutral: boolean; state: GameState; away: LineTeam; home: LineTeam;
    /** the home team's spreads */
    spread: Call<'home' | 'away'>;
    total: Call<'over' | 'under'>;
    /** the home team's chance to win */
    chance: number;
}
export interface LineWeek { key: string; label: string; games: LineGame[]; record: LineRecord }
export interface Winners { ours: number; close: number; games: number }
export interface LineRecord { spread: Tally; total: Tally; winners: Winners }
/** Points a game each number missed by, over the games that have all three. */
export interface Misses { games: number; open: number; close: number; ours: number }
export interface GapRow { label: string; spread: Tally; total: Tally }
export interface LineBoard { weeks: LineWeek[]; current: string; record: LineRecord; misses: Record<'spread' | 'total', Misses | null>; gaps: GapRow[] }

interface Form { efficiency: number; pace: number; net: number; games: number }
type Rated = ReadonlyMap<number, Form>;
/** Each rated week's teams, rows with a gap left out. */
function ratedWeeks(rows: readonly LineRatingRow[]): Map<number, Map<number, Form>> {
    const out = new Map<number, Map<number, Form>>();
    for (const r of rows) {
        if (r.adj_net === null || r.adj_off_epa === null || r.adj_def_epa === null || r.off_pace === null || r.games === null) continue;
        const week = Number(r.through_week), teams = out.get(week) ?? new Map<number, Form>();
        out.set(week, teams.set(Number(r.team_id), { efficiency: r.adj_off_epa + r.adj_def_epa, pace: r.off_pace, net: r.adj_net, games: r.games }));
    }
    return out;
}
const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
/** This season's number with last season's counted as `k` games. */
const blend = (now: number, games: number, prior: number, k: number) => (now * games + k * prior) / (games + k);

interface Score { start: string; total: number }
/** Each team's combined points in its finished games between FBS teams. */
function combined(rows: readonly LineScoreRow[]): Map<number, Score[]> {
    const out = new Map<number, Score[]>();
    for (const g of rows) {
        // a canceled game is 0-0
        if (g.completed !== true || g.start_date === null || g.home_points === null || g.away_points === null || g.home_points === g.away_points) continue;
        for (const id of [Number(g.home_id), Number(g.away_id)]) {
            const own = out.get(id), score = { start: g.start_date, total: g.home_points + g.away_points };
            if (own) own.push(score); else out.set(id, [score]);
        }
    }
    return out;
}

const tally = (): Tally => ({ w: 0, l: 0, p: 0 });
function count(into: Tally, grade: Grade | null) {
    if (grade) into[grade === 'right' ? 'w' : grade === 'wrong' ? 'l' : 'p'] += 1;
}
/** Our side of the market's number, both on the scale where `over` is the higher side, and how it did. */
function call<S extends string>(ours: number, close: number | null, result: number | null, over: S, under: S): { pick: S | null; grade: Grade | null } {
    const pick = close === null || ours === close ? null : ours > close ? over : under;
    if (pick === null || close === null || result === null) return { pick, grade: null };
    return { pick, grade: result === close ? 'push' : (result > close) === (pick === over) ? 'right' : 'wrong' };
}

function recordOf(games: readonly LineGame[]): LineRecord {
    const out: LineRecord = { spread: tally(), total: tally(), winners: { ours: 0, close: 0, games: 0 } };
    for (const g of games) {
        count(out.spread, g.spread.grade);
        count(out.total, g.total.grade);
        // the same games for both: a pick'em names no winner
        if (g.state !== 'final' || !g.spread.close || g.home.points === g.away.points) continue;
        const won = g.home.points! > g.away.points!;
        out.winners.games += 1;
        out.winners.ours += Number(g.spread.ours < 0 === won);
        out.winners.close += Number(g.spread.close < 0 === won);
    }
    return out;
}
const GAPS = [['Under 3 points', 0, 3], ['3 to 7 points', 3, 7], ['7 points or more', 7, Infinity]] as const;

/** Every week's games beside the market, graded where the game is over. Null when the season has no games with a line yet. */
export function lineBoard({ games, ratings, lastRatings, scores, lastScores }: LineTables, now: number = Date.now()): LineBoard | null {
    const weekly = ratedWeeks(ratings), lastWeekly = ratedWeeks(lastRatings), last: Rated = lastWeekly.get(Math.max(...lastWeekly.keys())) ?? new Map();
    const rated = [...weekly.keys()].sort((a, b) => a - b);
    const soFar = combined(scores), before = combined(lastScores), starts = new Map(scores.map((g) => [Number(g.game_id), g.start_date]));
    const oldPace = mean([...last.values()].map((t) => t.pace)), oldPoints = mean([...before.values()].flat().map((s) => s.total));
    const K = MODEL.prior_games, W = MODEL.weights;
    const weeks = new Map<string, LineGame[]>(), quality = new Map<number, number>();
    for (const g of games) {
        if (g.spread === null && g.over_under === null) continue;
        const id = Number(g.game_id), start = starts.get(id) ?? g.start_date;
        // a regular-season game reads the ratings of an earlier week, a bowl or playoff game the season's last
        const at = g.season_type === 'regular' ? rated.findLast((w) => w < Number(g.week)) : rated.at(-1);
        const form = (team: number) => {
            const cur = (at === undefined ? undefined : weekly.get(at)?.get(team)) ?? { efficiency: 0, pace: 0, net: 0, games: 0 }, old = last.get(team);
            const mine = (soFar.get(team) ?? []).filter((s) => s.start < start), prior = before.get(team);
            return {
                efficiency: blend(cur.efficiency, cur.games, old?.efficiency ?? 0, K), pace: blend(cur.pace, cur.games, old?.pace ?? oldPace, K),
                scoring: blend(mine.length ? mean(mine.map((s) => s.total)) : 0, mine.length, prior ? mean(prior.map((s) => s.total)) : oldPoints, K),
                net: blend(cur.net, cur.games, old?.net ?? MARGIN.new_team, MARGIN.prior_games),
            };
        };
        const h = form(Number(g.home_team_id)), a = form(Number(g.away_team_id));
        const margin = calculatePredictedPointMargin(a.net, h.net, g.neutral_site === true)!, chance = calculatePredictedWinProb(margin)!;
        const total = W.intercept + W.efficiency * (h.efficiency + a.efficiency) + (W.pace * (h.pace + a.pace)) / 2 + (W.scoring * (h.scoring + a.scoring)) / 2;
        const state = gameState(g, now), final = state === 'final';
        const key = weekKey(g), own = weeks.get(key);
        const row: LineGame = {
            id, neutral: g.neutral_site === true, state, chance,
            away: { id: Number(g.away_team_id), name: g.away_team, points: g.away_points }, home: { id: Number(g.home_team_id), name: g.home_team, points: g.home_points },
            spread: { open: g.spread_open, close: g.spread, ours: -margin, ...call(margin, g.spread === null ? null : 0 - g.spread, final ? g.home_points! - g.away_points! : null, 'home', 'away') },
            total: { open: g.over_under_open, close: g.over_under, ours: total, ...call(total, g.over_under, final ? g.home_points! + g.away_points! : null, 'over', 'under') },
        };
        quality.set(id, h.net + a.net);
        if (own) own.push(row); else weeks.set(key, [row]);
    }
    if (!weeks.size) return null;
    // games still to come, then the finished ones, each from the two best teams down
    const ORDER = { next: 0, final: 1, none: 2 };
    const list = [...weeks].sort(([a], [b]) => (Number(a) || 99) - (Number(b) || 99)).map(([key, of]): LineWeek => ({
        key, label: weekLabel(key), record: recordOf(of), games: of.sort((x, y) => ORDER[x.state] - ORDER[y.state] || quality.get(y.id)! - quality.get(x.id)! || x.id - y.id),
    }));
    const all = list.flatMap((w) => w.games);
    const misses = (kind: 'spread' | 'total'): Misses | null => {
        const done = all.flatMap((g) => {
            const { open, close, ours } = g[kind], home = g.home.points!, away = g.away.points!;
            return g.state === 'final' && open !== null && close !== null ? [{ open, close, ours, result: kind === 'total' ? home + away : away - home }] : [];
        });
        const by = (of: 'open' | 'close' | 'ours') => mean(done.map((d) => Math.abs(d[of] - d.result)));
        return done.length ? { games: done.length, open: by('open'), close: by('close'), ours: by('ours') } : null;
    };
    const gaps = GAPS.map(([label, from, to]): GapRow => {
        const row = { label, spread: tally(), total: tally() };
        for (const g of all) for (const kind of ['spread', 'total'] as const) {
            const { ours, close, grade } = g[kind], gap = close === null ? -1 : Math.abs(ours - close);
            if (gap >= from && gap < to) count(row[kind], grade);
        }
        return row;
    });
    return { weeks: list, current: (list.find((w) => w.games.some((g) => g.state === 'next')) ?? list.at(-1)!).key, record: recordOf(all), misses: { spread: misses('spread'), total: misses('total') }, gaps };
}

/** A spread as it is written: -6.5, +3, PK. The market's is an average across sportsbooks, so it can land between half points. */
export const spreadText = (v: number, digits = 2): string => { const n = Number(v.toFixed(digits)); return n === 0 ? 'PK' : `${n > 0 ? '+' : ''}${n}`; };
export const totalText = (v: number, digits = 2): string => String(Number(v.toFixed(digits)));
