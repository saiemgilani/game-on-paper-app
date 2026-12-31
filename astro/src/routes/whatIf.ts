/**
 * Page-side step of the college what-if pages: the bracket picker (/playoff/pick, 'cfb-bracket-picker'), playoff formats (/playoff/formats,
 * 'cfb-playoff-formats'), the schedule swap (/schedule-swap, 'cfb-schedule-swap'), bowl eligibility (/bowl-eligibility,
 * 'cfb-bowl-eligibility'), the rank builder (/rankings/build, 'cfb-rank-builder'), title paths (/conferences/paths, 'cfb-title-paths'),
 * realignment (/realignment, 'cfb-realignment'), stadiums (/stadiums, 'cfb-stadiums'), game records (/records, 'cfb-game-records'),
 * territory (/territory, 'cfb-territory'), rivalries (/rivalries, 'cfb-rivalries') and milestones (/milestones, 'cfb-milestones'). Each runs in the page frontmatter while the response headers are open. A read that failed is
 * `null` in the props (the rivalries stop at their last kept season instead): the page keeps its controls,
 * answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import rivalryList from '../static/cfb-rivalries.json';
import { retrieveLaterPlayoffs } from '../resources/cfpHistory';
import { retrieveListTeams } from '../resources/playerScores';
import { retrieveApRankings, retrieveCommitteeRankings, retrieveFbsGames, retrieveFbsStadiums, retrieveHomeCrowds, retrieveRecordGames, retrieveSeasonRatings, retrieveSeasonSchedule, retrieveStadiums, retrieveTeamPlaces, retrieveWeeklyRatings, retrieveYardLines } from '../resources/whatIf';
import { BOWL_FIRST_SEASON, NO_BOWL_RULE, bowlBoard, type BowlBoard } from '../utils/bowlEligibility';
import { pickGames, type PickTeam, type Picks } from '../utils/bracketPick';
import { CFP_FIRST_SEASON, CFP_LAST_KEPT, cfpSize, finishedGames, historyBracket, roundsOf, scheduleGames, winnerOf, type CfpGame } from '../utils/cfpHistory';
import { METRIC_YEAR } from '../utils/constants';
import { gameRecords, type RecordList } from '../utils/gameRecords';
import { cleanTextForTeam } from '../utils/misc';
import { MILESTONES, MILESTONE_FIRST_SEASON, milestones, type MilestoneBoard, type MilestoneStat } from '../utils/milestones';
import { FORMATS, FORMATS_FIRST_SEASON, newestRanking, playoffFormats, ranksGroup, type Format, type PlayoffFormats } from '../utils/playoffFormats';
import { PLUS_TEASER_ROWS, playerSectionLocked, teaserCutsBoard } from '../utils/plus';
import { EVEN, RANK_FIRST_SEASON, buildRanking, rankBoard, type RankBoard } from '../utils/rankBuilder';
import { realign, type RealignRivalry, type RealignTeam } from '../utils/realignment';
import { RIVALRY_SORTS, rivalries, type Rivalry, type RivalryEntry, type RivalrySort } from '../utils/rivalries';
import { SWAP_FIRST_SEASON, scheduleSwap, type ScheduleSwap } from '../utils/scheduleSwap';
import { STADIUM_SORTS, sortStadiums, stadiums, type Stadium, type StadiumSort } from '../utils/stadiums';
import { teamAbbr } from '../utils/teams';
import { PATH_FIRST_SEASON, pathBoard, pathConferences, pathDefault, pickedStandings, type PathBoard } from '../utils/titlePaths';
import { TERRITORY_FIRST_SEASON, territory, type TerritoryBoard } from '../utils/territory';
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
    const rounds = roundsOf(teams.length);
    const count = pickGames(teams, []).length;
    for (let i = 0; i < count; i++) {
        const g = pickGames(teams, results)[i];
        const played = games.find((x) => x.round === rounds[g.round] && x.teams.every((t) => g.sides.includes(t.seed)));
        results.push(played ? winnerOf(played)?.seed ?? null : null);
    }
    return results;
}

const playoffGames = async (season: number): Promise<CfpGame[]> => (season > CFP_LAST_KEPT ? scheduleGames(await retrieveLaterPlayoffs()) : finishedGames());

export async function prepareBracketPicker(Astro: AstroGlobal): Promise<PickProps> {
    const view = seasonOf(Astro, CFP_FIRST_SEASON);
    try {
        const [games, rated] = await Promise.all([playoffGames(view.season), retrieveSeasonRatings(view.season)]);
        const bracket = historyBracket(games, view.season);
        const ratings = new Map(rated?.teams.map((t) => [t.id, t.rating]));
        const size = cfpSize(view.season);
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
    board: (Pick<PlayoffFormats, 'teams' | 'groupBy'> & Partial<Pick<PlayoffFormats, 'brackets' | 'given'>>) | null | undefined;
    /** a reader without Plus once it launched: the top five teams' chances, no bracket and no format to pick */
    locked: boolean;
    /** a game of the season's real playoff is over, so /playoff/history has something to show */
    played: boolean;
}
export async function prepareFormats(Astro: AstroGlobal): Promise<FormatsProps> {
    const at = seasonOf(Astro, FORMATS_FIRST_SEASON);
    const locked = playerSectionLocked(Astro.locals);
    const asked = locked ? undefined : FORMATS.find((f) => String(f) === Astro.url.searchParams.get('format'));
    const view = { ...at, format: asked ?? 16, played: at.season <= CFP_LAST_KEPT, locked };
    try {
        const [polls, rated, read] = await Promise.all([retrieveCommitteeRankings(view.season), retrieveSeasonRatings(view.season), playoffGames(view.season).catch(() => null)]);
        const ranking = newestRanking(polls);
        if (!ranking || !rated) { uncacheable(Astro); return { ...view, board: undefined }; }
        const ranked = ranksGroup(ranking.ids, rated.teams, view.season);
        // only a year the committee ranked no Group team needs the real field, so only then is a failed read tried again
        const games = read ?? (ranked ? null : await playoffGames(view.season));
        view.played = games?.some((g) => g.season === view.season && g.teams.every((t) => t.points !== null)) ?? false;
        const field = ranked ? [] : historyBracket(games ?? [], view.season)?.field.map((t) => t.id);
        const board = playoffFormats(ranking.ids, rated.teams, view.season, field);
        if (!board) throw new Error('a ranked or playoff team has no rating');
        // a team picked by its rating stands in only until the real field is out, and a failed read of the later playoffs leaves out their link
        setCache(Astro, board.groupBy === 'rating' || !games ? { ...HOLD, maxAge: HOUR, swr: HOUR } : HOLD);
        return { ...view, board: locked ? { teams: board.teams.slice(0, PLUS_TEASER_ROWS), groupBy: board.groupBy } : board };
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
    /** a reader without Plus once it launched: one pair of teams, and no others to pick */
    locked: boolean;
}
/** The pair a bare address opens on. */
const DEFAULT_PAIR = ['61', '84'];
export async function prepareSwap(Astro: AstroGlobal): Promise<SwapProps> {
    const view = { ...seasonOf(Astro, SWAP_FIRST_SEASON), locked: playerSectionLocked(Astro.locals) };
    const asked = ['team', 'opponent'].map((k) => (view.locked ? null : Astro.url.searchParams.get(k)));
    try {
        const [rows, rated] = await Promise.all([retrieveSeasonSchedule(view.season), retrieveSeasonRatings(view.season)]);
        const teams = [...(rated?.teams ?? [])].sort((a, b) => a.name.localeCompare(b.name));
        const known = (id: string | null) => (teams.some((t) => t.id === id) ? id : null);
        const team = known(asked[0]) ?? DEFAULT_PAIR[0];
        const other = known(asked[1]) ?? DEFAULT_PAIR.find((id) => id !== team)!;
        const swap = scheduleSwap(rows, teams, team, other, Date.now()) ?? undefined;
        if (swap) setCache(Astro, HOLD); else uncacheable(Astro);
        return { ...view, team, other, teams: view.locked ? [] : teams, swap };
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
    /** a reader without Plus once it launched: the top five teams at even weights, no sliders */
    locked: boolean;
}
export async function prepareRankBuilder(Astro: AstroGlobal): Promise<RankProps> {
    const view = { ...seasonOf(Astro, RANK_FIRST_SEASON), locked: playerSectionLocked(Astro.locals) };
    try {
        const [rows, rated, committee, ap] = await Promise.all([
            retrieveSeasonSchedule(view.season), retrieveSeasonRatings(view.season),
            view.season >= FORMATS_FIRST_SEASON ? retrieveCommitteeRankings(view.season) : [], retrieveApRankings(view.season),
        ]);
        const cfp = newestRanking(committee), other = newestRanking(ap);
        const ranks = (ids: string[]) => new Map(ids.map((id, i) => [id, i + 1]));
        const board = (rated && rankBoard(rows, rated.teams, cfp ? { name: 'cfp', ranks: ranks(cfp.ids) } : other ? { name: 'ap', ranks: ranks(other.ids) } : null)) ?? undefined;
        if (board) setCache(Astro, HOLD); else uncacheable(Astro);
        if (board && view.locked) {
            return { ...view, board: { ...board, teams: (buildRanking(board.teams, EVEN) ?? []).slice(0, PLUS_TEASER_ROWS).map((l) => l.team), bowls: [] } };
        }
        return { ...view, board };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} ranking parts`, e) };
    }
}

export interface PathsProps {
    season: number; seasons: number[]; conference: string; weeks: number[];
    /** null: the read failed. undefined: too early, or no league games yet */
    board: PathBoard | null | undefined;
    /** a reader without Plus once it launched: the season's own first league as it stands, five places, and no board */
    sample: PathSample | null;
}
export interface PathSample { week: number; divisions: boolean; places: { id: string; name: string; wins: number; losses: number }[] }
export async function preparePaths(Astro: AstroGlobal): Promise<PathsProps> {
    const q = Astro.url.searchParams;
    const years = seasonOf(Astro, PATH_FIRST_SEASON);
    const locked = playerSectionLocked(Astro.locals);
    const asked = locked ? undefined : pathConferences(years.season).find((c) => c === q.get('conference'));
    const view = { ...years, conference: asked ?? pathDefault(years.season), sample: null };
    try {
        const [rows, ratings] = await Promise.all([retrieveSeasonSchedule(view.season), retrieveWeeklyRatings(view.season)]);
        const found = ratings && pathBoard(rows, ratings, view.conference, locked ? null : Number(q.get('week')) || null, Date.now());
        if (found) setCache(Astro, HOLD); else uncacheable(Astro);
        if (found && locked) {
            const { board } = found;
            const places = pickedStandings(board, {})[0].slice(0, PLUS_TEASER_ROWS)
                .map((p) => ({ id: board.teams[p.team].id, name: board.teams[p.team].name, wins: p.wins, losses: p.losses }));
            return { ...view, weeks: [], board: undefined, sample: { week: board.week, divisions: Boolean(board.divisions), places } };
        }
        return { ...view, weeks: found?.weeks ?? [], board: found?.board };
    } catch (e) {
        return { ...view, weeks: [], board: failed(Astro, `the ${view.season} schedules`, e) };
    }
}

export interface RealignProps { season: number; /** by name. null: the read failed. undefined: no ratings yet */ teams: RealignTeam[] | null | undefined; /** between two of the teams, by title */ rivalries: RealignRivalry[]; /** a reader without Plus once it launched: the first five leagues as they are, and no teams to move */ sample: RealignSample[] | null }
export interface RealignSample { name: string; teams: number; miles: number | null; rating: number | null }
export async function prepareRealignment(Astro: AstroGlobal): Promise<RealignProps> {
    Astro.locals.league = 'cfb';
    const season = METRIC_YEAR;
    try {
        const [rated, stadiums] = await Promise.all([retrieveSeasonRatings(season), retrieveStadiums()]);
        if (!rated) { uncacheable(Astro); return { season, teams: undefined, rivalries: [], sample: null }; }
        const at = new Map(stadiums.map((s) => [String(s.team_id), s]));
        const teams = rated.teams.map((t): RealignTeam => {
            const s = at.get(t.id);
            // a team left off the list would change its league's numbers without a word
            if (s?.latitude == null || s.longitude == null || !t.conference) throw new Error(`no stadium or conference for ${t.name}`);
            return { id: t.id, name: cleanTextForTeam(t.name, t.id), abbr: cleanTextForTeam(teamAbbr('cfb', t.id, t.name), t.id), conference: t.conference, rating: Math.round(t.rating * 1e4) / 1e4, lat: Number(s.latitude), lon: Number(s.longitude) };
        }).sort((a, b) => a.name.localeCompare(b.name));
        if (playerSectionLocked(Astro.locals)) {
            setCache(Astro, HOLD);
            const sample = realign(teams, {}).slice(0, PLUS_TEASER_ROWS).map(({ name, now }) => ({ name, teams: now.teams.length, miles: now.miles, rating: now.rating }));
            return { season, teams: undefined, rivalries: [], sample };
        }
        const ids = new Set(teams.map((t) => t.id));
        const rivals = (rivalryList as unknown as { rivalries: RivalryEntry[] }).rivalries.map((r) => ({ title: r.name ?? r.trophy ?? '', a: String(r.a), b: String(r.b) }))
            .filter((r) => ids.has(r.a) && ids.has(r.b)).sort((a, b) => a.title.localeCompare(b.title));
        setCache(Astro, HOLD);
        return { season, teams, rivalries: rivals, sample: null };
    } catch (e) {
        return { season, teams: failed(Astro, 'the conferences', e), rivalries: [], sample: null };
    }
}

export interface StadiumProps {
    season: number; sort: StadiumSort;
    conference: string | null; conferences: string[];
    /** null: the read failed */
    list: Stadium[] | null;
    /** a reader without Plus once it launched: the whole map, the first rows of the table, and nothing to pick */
    locked: boolean;
}
export async function prepareStadiums(Astro: AstroGlobal): Promise<StadiumProps> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals), q = locked ? new URLSearchParams() : Astro.url.searchParams, asked = q.get('sort') ?? '';
    const view = { season: METRIC_YEAR, locked, sort: (Object.hasOwn(STADIUM_SORTS, asked) ? asked : 'capacity') as StadiumSort };
    try {
        const [rows, games] = await Promise.all([retrieveFbsStadiums(), retrieveHomeCrowds(METRIC_YEAR)]);
        if (!rows.length) throw new Error('no FBS team');
        const all = stadiums(rows, games);
        const conferences = [...new Set(all.map((s) => s.conference))].sort();
        const conference = conferences.find((c) => c === q.get('conference')) ?? null;
        setCache(Astro, HOLD);
        return { ...view, conference, conferences, list: sortStadiums(all.filter((s) => !conference || s.conference === conference), view.sort) };
    } catch (e) {
        return { ...view, conference: null, conferences: [], list: failed(Astro, 'the stadiums', e) };
    }
}

export interface TerritoryProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: no schedule yet */
    board: TerritoryBoard | null | undefined;
    /** a reader without Plus once it launched: this season's newest map and the teams with the most of it */
    locked: boolean;
}
export async function prepareTerritory(Astro: AstroGlobal): Promise<TerritoryProps> {
    const view = { ...seasonOf(Astro, TERRITORY_FIRST_SEASON), locked: playerSectionLocked(Astro.locals) };
    try {
        const [rows, places] = await Promise.all([retrieveFbsGames(view.season), retrieveTeamPlaces()]);
        const board = territory(rows, places, view.locked ? null : Astro.url.searchParams.get('week')) ?? undefined;
        if (board) setCache(Astro, HOLD); else uncacheable(Astro);
        return { ...view, board };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} territory`, e) };
    }
}

export interface RecordProps {
    bowls: boolean;
    /** null: the read failed */
    lists: RecordList[] | null;
}
export async function prepareRecords(Astro: AstroGlobal): Promise<RecordProps> {
    Astro.locals.league = 'cfb';
    const bowls = Astro.url.searchParams.get('type') === 'bowls';
    try {
        const rows = await retrieveRecordGames(bowls);
        if (!rows.length) throw new Error('no game');
        setCache(Astro, HOLD);
        return { bowls, lists: gameRecords(rows) };
    } catch (e) {
        return { bowls, lists: failed(Astro, 'the game records', e) };
    }
}

export interface RivalryProps {
    sort: RivalrySort; list: Rivalry[];
    /** this season's results could not be read, so the page stops at the last kept season */
    stale: boolean; through: number;
}
export async function prepareRivalries(Astro: AstroGlobal): Promise<RivalryProps> {
    Astro.locals.league = 'cfb';
    const asked = Astro.url.searchParams.get('sort') ?? '';
    const sort = (Object.hasOwn(RIVALRY_SORTS, asked) ? asked : 'name') as RivalrySort;
    const kept = rivalryList as unknown as { through: number; rivalries: RivalryEntry[] };
    const seasons = Array.from({ length: Math.max(0, METRIC_YEAR - kept.through) }, (_, i) => kept.through + 1 + i);
    try {
        const later = await Promise.all(seasons.map(async (season) => ({ season, rows: await retrieveSeasonSchedule(season) })));
        setCache(Astro, HOLD);
        return { sort, list: rivalries(kept.rivalries, later, Date.now()), stale: false, through: METRIC_YEAR };
    } catch (e) {
        failed(Astro, 'the rivalries', e);
        return { sort, list: rivalries(kept.rivalries, [], Date.now()), stale: true, through: kept.through };
    }
}

export interface MilestoneProps {
    season: number; seasons: number[];
    /** null: a read failed */
    boards: MilestoneBoard[] | null;
    /** a reader without Plus once it launched: five players a list, and every count */
    locked: boolean;
}
export async function prepareMilestones(Astro: AstroGlobal): Promise<MilestoneProps> {
    const view = { ...seasonOf(Astro, MILESTONE_FIRST_SEASON), locked: false };
    const stats = Object.keys(MILESTONES) as MilestoneStat[];
    try {
        const [teams, games, ...lines] = await Promise.all([retrieveListTeams(view.season), retrieveSeasonSchedule(view.season), ...stats.map((s) => retrieveYardLines(view.season, s))]);
        // one table loaded before the others would empty the boards, or call every season over
        if (lines.some((l) => l.length) && !(teams.length && games.length)) throw new Error('box scores without their teams or schedule');
        const names = new Map(teams.map((t) => [String(t.team_id), t.pos_team ?? '']));
        setCache(Astro, HOLD);
        const boards = stats.map((s, i) => milestones(s, lines[i], names, games, Date.now()));
        if (!playerSectionLocked(Astro.locals)) return { ...view, boards };
        const first = <T,>(list: readonly T[]) => list.slice(0, PLUS_TEASER_ROWS);
        return {
            ...view, locked: teaserCutsBoard(Math.max(...boards.flatMap((b) => [b.close.length, b.short.length]))),
            boards: boards.map((b) => ({ ...b, close: first(b.close), short: first(b.short) })),
        };
    } catch (e) {
        return { ...view, boards: failed(Astro, `the ${view.season} box scores`, e) };
    }
}
