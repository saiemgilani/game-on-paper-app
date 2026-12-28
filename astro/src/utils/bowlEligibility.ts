/**
 * Who can still reach six wins (/bowl-eligibility, 'cfb-bowl-eligibility'): each FBS team's countable wins after a week, the games it has
 * left, and the exact chance of a sixth from each remaining game's chance (utils/whatIf.ts) on ratings through that week only.
 */
import { atLeast, winChance, winDistribution, type RatedTeam } from './whatIf';

export const WINS_NEEDED = 6;
export const BOWL_FIRST_SEASON = 2004;
/** The NCAA waived the six wins this season. */
export const NO_BOWL_RULE = 2020;
/** Before it too few games are behind a rating: of teams given 80 to 90% after Week 4, 73% got there. */
export const BOWL_FIRST_WEEK = 5;
/** FBS teams over FCS teams, 2004 to 2026 without 2020: 2,076 of 2,237. An FCS team has no rating here. */
export const FCS_CHANCE = 0.928;
/**
 * How the chances have done: every team still short of six wins, and able to get there, after Weeks 6, 8 and 10 of the 2004 to 2026 seasons
 * without 2020 (6,135 of them), each rated through that week only. `given` and `made` are of the teams given 80 to 90% after Week 6.
 */
export const ELIGIBILITY_RECORD = { week: 6, teams: 229, given: 0.86, made: 0.77 };

export interface BowlScheduleRow {
    game_id: number | string; week: number | null; season_type_id: number | null; start_date: string | null; completed: boolean | null; neutral_site: boolean | null; notes: string | null;
    home_id: number | string | null; home_points: number | null; away_id: number | string | null; away_points: number | null;
}
export interface BowlTeam {
    id: string; name: string; conference: string | null;
    wins: number; losses: number;
    /** wins that count: every one over an FBS team, and one over an FCS team */
    countable: number;
    left: number;
    /** the chance of six countable wins: 1 once there, 0 once out of reach */
    chance: number;
    /** six countable wins by the end of the regular season; null while it is still being played */
    made: boolean | null;
}
export interface BowlBoard { week: number; weeks: number[]; inAlready: BowlTeam[]; alive: BowlTeam[]; out: BowlTeam[]; over: boolean }

const REGULAR = 2;
export const POSTSEASON = 3;
const DAY_MS = 86_400_000;

/** A season's regular-season games, once each: finished, or still to come. Title games are left out from 2022, when the table starts to name them. */
export function regularGames<T extends BowlScheduleRow>(rows: readonly T[], now: number): T[] {
    return gamesOnce(rows.filter((r) => r.season_type_id === REGULAR && !titleGame(r)), now);
}
/** The games after them, once each: the conference title games the table names, bowls and playoff games. */
export function laterGames<T extends BowlScheduleRow>(rows: readonly T[], now: number): T[] {
    return gamesOnce(rows.filter((r) => r.season_type_id === POSTSEASON || (r.season_type_id === REGULAR && titleGame(r))), now);
}
const titleGame = (r: BowlScheduleRow) => /championship/i.test(r.notes ?? '');
function gamesOnce<T extends BowlScheduleRow>(rows: readonly T[], now: number): T[] {
    const seen = new Set<string>();
    return [...rows].sort((a, b) => Number(a.game_id) - Number(b.game_id)).filter((r) => {
        if (!r.start_date || r.week === null) return false;
        // never played: a canceled game stays unfinished, or finished at 0-0
        if (r.completed ? Number(r.home_points) === Number(r.away_points) : Date.parse(r.start_date) < now - DAY_MS) return false;
        if (!r.completed) return true;
        // a few games are in the table twice, under two ids, a day apart at most
        const key = `${r.season_type_id}:${[String(r.home_id), String(r.away_id)].sort().join(':')}:${Number(r.home_points) + Number(r.away_points)}:${r.start_date.slice(0, 7)}`;
        return seen.has(key) ? false : Boolean(seen.add(key));
    });
}

/** `ratings` holds each week's, by week. The newest week at or before `week` that has any is used. */
export function bowlBoard(rows: readonly BowlScheduleRow[], ratings: ReadonlyMap<number, readonly RatedTeam[]>, asked: number | null, now: number): BowlBoard | null {
    const weeks = [...ratings.keys()].filter((w) => w >= BOWL_FIRST_WEEK).sort((a, b) => b - a);
    if (!weeks.length) return null;
    const week = asked !== null && weeks.includes(asked) ? asked : weeks[0];
    const teams = ratings.get(week)!;
    const rated = new Map(teams.map((t) => [t.id, t]));
    const games = regularGames(rows, now);
    const over = games.every((g) => g.completed);
    const lines = teams.map((t): BowlTeam => {
        const mine = games.filter((g) => String(g.home_id) === t.id || String(g.away_id) === t.id).map((g) => {
            const home = String(g.home_id) === t.id;
            const other = rated.get(String(home ? g.away_id : g.home_id)) ?? null;
            const won = g.completed ? (Number(g.home_points) > Number(g.away_points)) === home : null;
            const site = g.neutral_site ? 'neutral' : home ? 'home' : 'away';
            return { played: Number(g.week) <= week && g.completed === true, won, fcs: !other, chance: other ? winChance(t.rating, other.rating, site) : FCS_CHANCE };
        });
        const count = (list: typeof mine) => list.filter((g) => g.won && !g.fcs).length + (list.some((g) => g.won && g.fcs) ? 1 : 0);
        const played = mine.filter((g) => g.played), left = mine.filter((g) => !g.played);
        const countable = count(played);
        const fcsUsed = played.some((g) => g.won && g.fcs);
        // of the games left, one win over an FCS team at most can count, and none once there has been one
        const fcsLeft = fcsUsed ? [] : left.filter((g) => g.fcs).slice(0, 1);
        const chances = [...left.filter((g) => !g.fcs), ...fcsLeft].map((g) => g.chance);
        const need = WINS_NEEDED - countable;
        return {
            id: t.id, name: t.name, conference: t.conference, countable, left: left.length,
            wins: played.filter((g) => g.won).length, losses: played.filter((g) => g.won === false).length,
            chance: need <= 0 ? 1 : need > chances.length ? 0 : atLeast(winDistribution(chances), need),
            made: over ? count(mine) >= WINS_NEEDED : null,
        };
    });
    const by = (a: BowlTeam, b: BowlTeam) => b.chance - a.chance || b.countable - a.countable || a.name.localeCompare(b.name);
    return {
        week, weeks, over,
        inAlready: lines.filter((t) => t.countable >= WINS_NEEDED).sort((a, b) => b.countable - a.countable || a.losses - b.losses || a.name.localeCompare(b.name)),
        alive: lines.filter((t) => t.countable < WINS_NEEDED && t.chance > 0).sort(by),
        out: lines.filter((t) => t.chance === 0).sort((a, b) => b.countable - a.countable || a.name.localeCompare(b.name)),
    };
}
