/**
 * Records against the spread and on totals (/against-the-spread, 'cfb-betting-record'), by team, by head coach and by situation, over every
 * finished game between two FBS teams with a line. The coach is the one on the sideline that day, never the season's opening-day coach.
 * Pure; resources/lineBoard.ts reads.
 */
import type { Tally } from './bballTeamGames';
import { coachGames, coachSlug, type CoachScheduleRow, type StintRow } from './headCoaches';

/** The first season with a line for every regular-season game; the bowls have them from 2020 (utils/bowlLines.ts). */
export const BET_FIRST_SEASON = 2015;
/** Days since the last game that make an open week, and a short one. */
export const OPEN_WEEK_DAYS = 12;
export const SHORT_WEEK_DAYS = 5;
/** Games over all the seasons before a coach is listed: about a season. */
export const COACH_MIN_GAMES = 12;

type Id = number | string;
export interface BetGameRow {
    game_id: Id; season: Id; season_type: string; neutral_site: boolean | null; spread: number | null; over_under: number | null;
    home_team_id: Id; home_team: string; home_conference: string | null; home_points: number | null;
    away_team_id: Id; away_team: string; away_conference: string | null; away_points: number | null;
}
export const BET_GAME_COLUMNS = ['game_id', 'season', 'season_type', 'neutral_site', 'spread', 'over_under',
    ...['home', 'away'].flatMap((s) => [`${s}_team_id`, `${s}_team`, `${s}_conference`, `${s}_points`])].join(',');

/** One team's side of a finished game. */
export interface BetSide {
    game: number; season: number; team: number; name: string; conference: string | null; coach: string | null;
    /** points better than the spread; null when the game had none */
    edge: number | null;
    /** the team's own spread: negative when favored */
    line: number | null;
    /** the combined points over the total; null when the game had none */
    over: number | null;
    /** 1 at home, -1 away, 0 at a neutral site */
    home: 1 | 0 | -1;
    /** regular season only: from 2024 the schedule's playoff ranks are seeds */
    ranked: boolean; opponentRanked: boolean;
    /** days since the team's last game of the regular season; null for the first one and for bowls */
    rest: number | null; opponentRest: number | null;
}

const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Both sides of every finished game with a line, given the season's schedule (FCS opponents included, for the days between games). */
export function betSides(games: readonly BetGameRow[], schedule: readonly CoachScheduleRow[], stints: readonly StintRow[] = []): BetSide[] {
    const rest = new Map<string, number>(), last = new Map<string, number>(), ranks = new Map<number, { home: boolean; away: boolean }>();
    for (const g of [...schedule].sort((a, b) => a.start_date.localeCompare(b.start_date))) {
        // a canceled game is 0-0
        if (g.season_type !== 'regular' || !((g.home_points ?? 0) + (g.away_points ?? 0))) continue;
        const id = Number(g.game_id), day = Date.parse(DAY.format(new Date(g.start_date))) / 864e5;
        ranks.set(id, { home: g.home_rank !== null, away: g.away_rank !== null });
        for (const team of [Number(g.home_id), Number(g.away_id)]) {
            const key = `${Number(g.season)}:${team}`, before = last.get(key);
            if (before !== undefined) rest.set(`${id}:${team}`, day - before);
            last.set(key, day);
        }
    }
    const coaches = new Map(stints.length ? coachGames({ stints, games: schedule, talent: [], net: [] }).map((g) => [`${g.id}:${g.team}`, g.coach]) : []);
    return games.flatMap((g) => {
        const { home_points: hp, away_points: ap, spread, over_under: total } = g;
        if (hp === null || ap === null || hp + ap === 0 || (spread === null && total === null)) return [];
        const id = Number(g.game_id), over = total === null ? null : hp + ap - total, rank = ranks.get(id);
        return (['home', 'away'] as const).map((us): BetSide => {
            const them = us === 'home' ? 'away' : 'home', sign = us === 'home' ? 1 : -1, team = Number(g[`${us}_team_id`]);
            const line = spread === null ? null : us === 'home' ? spread : 0 - spread;
            return {
                game: id, season: Number(g.season), team, name: g[`${us}_team`], conference: g[`${us}_conference`], coach: coaches.get(`${id}:${team}`) ?? null,
                line, edge: line === null ? null : sign * (hp - ap) + line, over, home: g.neutral_site ? 0 : sign,
                ranked: rank?.[us] ?? false, opponentRanked: rank?.[them] ?? false,
                rest: rest.get(`${id}:${team}`) ?? null, opponentRest: rest.get(`${id}:${Number(g[`${them}_team_id`])}`) ?? null,
            };
        });
    });
}

/** Better than the spread (or over the total), worse, and on it. */
const tallyOf = (values: readonly (number | null)[]): Tally => ({ w: values.filter((v) => v !== null && v > 0).length, l: values.filter((v) => v !== null && v < 0).length, p: values.filter((v) => v === 0).length });
const favored = (s: BetSide) => s.line !== null && s.line < 0;
const openWeek = (days: number | null) => days !== null && days >= OPEN_WEEK_DAYS;

export const BET_SPLITS = {
    favorite: favored, underdog: (s: BetSide) => s.line !== null && s.line > 0, home: (s: BetSide) => s.home === 1, away: (s: BetSide) => s.home === -1,
    ranked: (s: BetSide) => s.opponentRanked, open: (s: BetSide) => openWeek(s.rest),
} as const;
export type BetSplit = keyof typeof BET_SPLITS;
export interface BetRecord {
    games: number; ats: Tally; totals: Tally;
    /** points a game better or worse than the spread */
    edge: number;
}
export interface BetRow extends BetRecord { key: string; team: { id: number; name: string } | null; label: string; conference: string | null; splits: Record<BetSplit, Tally> }

/** Null without a game that had a spread. */
function recordOf(sides: readonly BetSide[]): BetRecord | null {
    const edges = sides.flatMap((s) => (s.edge === null ? [] : [s.edge]));
    return edges.length ? { games: edges.length, ats: tallyOf(edges), totals: tallyOf(sides.map((s) => s.over)), edge: edges.reduce((a, b) => a + b, 0) / edges.length } : null;
}

export const BET_VIEWS = ['team', 'coach', 'situation'] as const;
export type BetView = (typeof BET_VIEWS)[number];
/** A row a team, or a coach with every school they coached; the name and conference are the newest game's. */
export function betRows(sides: readonly BetSide[], by: 'team' | 'coach', least = 1): BetRow[] {
    const groups = new Map<string, BetSide[]>();
    for (const s of sides) {
        const key = by === 'team' ? String(s.team) : s.coach && coachSlug(s.coach);
        if (!key) continue;
        const own = groups.get(key);
        if (own) own.push(s); else groups.set(key, [s]);
    }
    return [...groups].flatMap(([key, own]) => {
        const record = recordOf(own), now = own.reduce((a, b) => (b.season >= a.season ? b : a));
        if (!record || record.games < least) return [];
        const splits = Object.fromEntries(Object.entries(BET_SPLITS).map(([k, on]) => [k, tallyOf(own.filter(on).map((s) => s.edge))])) as Record<BetSplit, Tally>;
        return [{ ...record, key, team: { id: now.team, name: now.name }, label: by === 'team' ? now.name : now.coach!, conference: now.conference, splits }];
    });
}

/** Each names one side of a game, so the other side's record is the reverse. */
const SITUATIONS: readonly (readonly [group: string, label: string, on: (s: BetSide) => boolean])[] = [
    ['Spread', 'Favorites', favored],
    ['Spread', 'Favorites by less than 7', (s) => favored(s) && s.line! > -7],
    ['Spread', 'Favorites by 7 to 14', (s) => favored(s) && s.line! <= -7 && s.line! > -14],
    ['Spread', 'Favorites by 14 to 21', (s) => favored(s) && s.line! <= -14 && s.line! > -21],
    ['Spread', 'Favorites by 21 or more', (s) => favored(s) && s.line! <= -21],
    ['Site', 'Home teams', (s) => s.home === 1],
    ['Site', 'Home favorites', (s) => s.home === 1 && favored(s)],
    ['Site', 'Home underdogs', (s) => s.home === 1 && s.line !== null && s.line > 0],
    ['Site', 'Favorites at a neutral site', (s) => s.home === 0 && favored(s)],
    ['Rest', 'Off an open week, opponent not', (s) => openWeek(s.rest) && s.opponentRest !== null && !openWeek(s.opponentRest)],
    ['Rest', 'On a short week, opponent not', (s) => s.rest !== null && s.rest <= SHORT_WEEK_DAYS && s.opponentRest !== null && s.opponentRest > SHORT_WEEK_DAYS],
    ['Ranking', 'Ranked against unranked', (s) => s.ranked && !s.opponentRanked],
    ['Ranking', 'Ranked on the road against unranked', (s) => s.ranked && !s.opponentRanked && s.home === -1],
];
export interface SituationRow extends BetRecord { group: string; label: string }
export const betSituations = (sides: readonly BetSide[]): SituationRow[] => SITUATIONS.flatMap(([group, label, on]) => {
    const record = recordOf(sides.filter(on));
    return record ? [{ group, label, ...record }] : [];
});

export const BET_SORTS = ['covered', 'games', 'edge', 'over', ...(Object.keys(BET_SPLITS) as BetSplit[])] as const;
export type BetSort = (typeof BET_SORTS)[number];
const rate = (t: Tally) => (t.w + t.l ? t.w / (t.w + t.l) : null);
/** Highest first (or lowest); a row with no game in the column goes last either way, and even rows go by more games. */
export function sortBets(rows: readonly BetRow[], sort: BetSort, ascending: boolean): BetRow[] {
    const value = (r: BetRow) => (sort === 'covered' ? rate(r.ats) : sort === 'games' ? r.games : sort === 'edge' ? r.edge : sort === 'over' ? rate(r.totals) : rate(r.splits[sort]));
    return [...rows].sort((a, b) => {
        const x = value(a), y = value(b);
        if (x === null || y === null) return Number(x === null) - Number(y === null) || a.label.localeCompare(b.label);
        return (ascending ? x - y : y - x) || b.games - a.games || a.label.localeCompare(b.label);
    });
}
