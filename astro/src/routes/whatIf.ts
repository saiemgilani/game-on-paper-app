/**
 * Page-side step of the college what-if pages: the bracket picker (/playoff/pick, 'cfb-bracket-picker'), playoff formats (/playoff/formats,
 * 'cfb-playoff-formats'), the schedule swap (/schedule-swap, 'cfb-schedule-swap'), bowl eligibility (/bowl-eligibility,
 * 'cfb-bowl-eligibility') and the rank builder (/rankings/build, 'cfb-rank-builder'). The view from the URL, the reads and the cache policy
 * run in the page frontmatter while the response headers are open. A read that failed is `null` in the props: the page keeps its controls,
 * answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveLaterPlayoffs } from '../resources/cfpHistory';
import { retrieveApRankings, retrieveCommitteeRankings, retrieveSeasonRatings, retrieveSeasonSchedule, retrieveWeeklyRatings } from '../resources/whatIf';
import { BOWL_FIRST_SEASON, NO_BOWL_RULE, bowlBoard, type BowlBoard } from '../utils/bowlEligibility';
import { pickGames, type PickTeam, type Picks } from '../utils/bracketPick';
import { CFP_FIRST_SEASON, CFP_LAST_KEPT, CFP_TWELVE_FROM, finishedGames, historyBracket, scheduleGames, winnerOf, type CfpGame } from '../utils/cfpHistory';
import { METRIC_YEAR } from '../utils/constants';
import { cleanTextForTeam } from '../utils/misc';
import { FORMATS, FORMATS_FIRST_SEASON, newestRanking, playoffFormats, type Format, type PlayoffFormats } from '../utils/playoffFormats';
import { RANK_FIRST_SEASON, rankBoard, type RankBoard } from '../utils/rankBuilder';
import { SWAP_FIRST_SEASON, scheduleSwap, type ScheduleSwap } from '../utils/scheduleSwap';
import { teamAbbr } from '../utils/teams';
import type { RatedTeam } from '../utils/whatIf';
import { setCache, uncacheable } from './basketball/cache';

const HOUR = 60 * 60;
/** Ratings and polls move once a night. */
const HOLD = { maxAge: 6 * HOUR, swr: 6 * HOUR, tags: ['season', 'playoff'] };

function failed(Astro: AstroGlobal, what: string, err: unknown): null {
    console.error(`ERROR while reading ${what}: ${err}`);
    uncacheable(Astro);
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
    return null;
}
function seasonOf(Astro: AstroGlobal, first: number): { season: number; seasons: number[] } {
    Astro.locals.league = 'cfb';
    const seasons = Array.from({ length: METRIC_YEAR - first + 1 }, (_, i) => METRIC_YEAR - i);
    return { seasons, season: seasons.find((s) => String(s) === Astro.url.searchParams.get('season')) ?? METRIC_YEAR };
}

export interface PickProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: the field is not set yet */
    board: { teams: PickTeam[]; rounds: string[]; results: Picks } | null | undefined;
}

/** Each finished game's winner by seed, in the picker's order. */
export function pickResults(teams: readonly PickTeam[], games: readonly CfpGame[]): Picks {
    const results: Picks = [];
    const rounds = teams.length === 12 ? ['first', 'quarterfinal', 'semifinal', 'final'] : ['semifinal', 'final'];
    const count = pickGames(teams, []).length;
    for (let i = 0; i < count; i++) {
        const g = pickGames(teams, results)[i];
        const played = games.find((x) => x.round === rounds[g.round] && x.teams.every((t) => g.sides.includes(t.seed)));
        results.push(played ? winnerOf(played)?.seed ?? null : null);
    }
    return results;
}

export async function prepareBracketPicker(Astro: AstroGlobal): Promise<PickProps> {
    const view = seasonOf(Astro, CFP_FIRST_SEASON);
    try {
        const [games, rated] = await Promise.all([
            view.season > CFP_LAST_KEPT ? retrieveLaterPlayoffs().then(scheduleGames) : finishedGames(), retrieveSeasonRatings(view.season),
        ]);
        const bracket = historyBracket(games, view.season);
        const ratings = new Map(rated?.teams.map((t) => [t.id, t.rating]));
        const size = view.season >= CFP_TWELVE_FROM ? 12 : 4;
        if (!bracket || bracket.field.length < size) { uncacheable(Astro); return { ...view, board: undefined }; }
        const teams = bracket.field.map((t): PickTeam => {
            const rating = ratings.get(t.id);
            if (rating === undefined) throw new Error(`no ${view.season} rating for ${t.name}`);
            return { seed: t.seed, id: t.id, name: cleanTextForTeam(t.name, t.id), abbr: cleanTextForTeam(teamAbbr('cfb', t.id, t.name), t.id), rating };
        });
        setCache(Astro, view.season > CFP_LAST_KEPT ? { ...HOLD, maxAge: HOUR, swr: HOUR } : HOLD);
        return { ...view, board: { teams, rounds: bracket.rounds.map((r) => r.name), results: pickResults(teams, games.filter((g) => g.season === view.season)) } };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} playoff field`, e) };
    }
}

export interface FormatsProps {
    season: number; seasons: number[]; format: Format;
    /** null: the read failed. undefined: the committee has not ranked 24 teams yet */
    board: PlayoffFormats | null | undefined;
}
export async function prepareFormats(Astro: AstroGlobal): Promise<FormatsProps> {
    const view = { ...seasonOf(Astro, FORMATS_FIRST_SEASON), format: FORMATS.find((f) => String(f) === Astro.url.searchParams.get('format')) ?? 16 };
    try {
        const [polls, rated] = await Promise.all([retrieveCommitteeRankings(view.season), retrieveSeasonRatings(view.season)]);
        const ranking = newestRanking(polls);
        if (!ranking || !rated) { uncacheable(Astro); return { ...view, board: undefined }; }
        const board = playoffFormats(ranking.ids, rated.teams);
        if (!board) throw new Error('a ranked team has no rating');
        setCache(Astro, HOLD);
        return { ...view, board };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} committee ranking`, e) };
    }
}

export interface SwapProps {
    season: number; seasons: number[]; team: string; other: string;
    /** every rated team of the season by name, for the two selects */
    teams: RatedTeam[];
    /** null: the read failed. undefined: no pair to show (the same team twice, or a team with no games) */
    swap: ScheduleSwap | null | undefined;
}
/** The pair a bare address opens on. */
const DEFAULT_PAIR = ['61', '84'];
export async function prepareSwap(Astro: AstroGlobal): Promise<SwapProps> {
    const view = seasonOf(Astro, SWAP_FIRST_SEASON);
    const asked = ['team', 'opponent'].map((k) => Astro.url.searchParams.get(k));
    try {
        const [rows, rated] = await Promise.all([retrieveSeasonSchedule(view.season), retrieveSeasonRatings(view.season)]);
        const teams = [...(rated?.teams ?? [])].sort((a, b) => a.name.localeCompare(b.name));
        const known = (id: string | null) => (teams.some((t) => t.id === id) ? id : null);
        const team = known(asked[0]) ?? DEFAULT_PAIR[0];
        const other = known(asked[1]) ?? DEFAULT_PAIR.find((id) => id !== team)!;
        const swap = scheduleSwap(rows, teams, team, other, Date.now()) ?? undefined;
        if (swap) setCache(Astro, HOLD); else uncacheable(Astro);
        return { ...view, team, other, teams, swap };
    } catch (e) {
        return { ...view, team: DEFAULT_PAIR[0], other: DEFAULT_PAIR[1], teams: [], swap: failed(Astro, `the ${view.season} schedules`, e) };
    }
}

export interface BowlProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: too early in the season */
    board: BowlBoard | null | undefined;
}
export async function prepareBowls(Astro: AstroGlobal): Promise<BowlProps> {
    const { season, seasons } = seasonOf(Astro, BOWL_FIRST_SEASON);
    // every team could play in a bowl in 2020, whatever its record
    const view = { season: season === NO_BOWL_RULE ? METRIC_YEAR : season, seasons: seasons.filter((s) => s !== NO_BOWL_RULE) };
    const week = Number(Astro.url.searchParams.get('week')) || null;
    try {
        const [rows, ratings] = await Promise.all([retrieveSeasonSchedule(view.season), retrieveWeeklyRatings(view.season)]);
        const board = (ratings && bowlBoard(rows, ratings, week, Date.now())) ?? undefined;
        if (board) setCache(Astro, HOLD); else uncacheable(Astro);
        return { ...view, board };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} schedules`, e) };
    }
}

export interface RankProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: too few games yet */
    board: RankBoard | null | undefined;
}
export async function prepareRankBuilder(Astro: AstroGlobal): Promise<RankProps> {
    const view = seasonOf(Astro, RANK_FIRST_SEASON);
    try {
        const [rows, rated, committee, ap] = await Promise.all([
            retrieveSeasonSchedule(view.season), retrieveSeasonRatings(view.season),
            view.season >= FORMATS_FIRST_SEASON ? retrieveCommitteeRankings(view.season) : [], retrieveApRankings(view.season),
        ]);
        const cfp = newestRanking(committee), other = newestRanking(ap);
        const ranks = (ids: string[]) => new Map(ids.map((id, i) => [id, i + 1]));
        const board = (rated && rankBoard(rows, rated.teams, cfp ? { name: 'cfp', ranks: ranks(cfp.ids) } : other ? { name: 'ap', ranks: ranks(other.ids) } : null)) ?? undefined;
        if (board) setCache(Astro, HOLD); else uncacheable(Astro);
        return { ...view, board };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} ranking parts`, e) };
    }
}
