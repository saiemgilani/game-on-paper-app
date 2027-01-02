/**
 * Page-side step of the football team pages: Roster Make-up ('cfb-roster-board'), team compare ('team-compare'), all-time
 * series ('team-series'), team history ('team-history'), season review ('cfb-season-review') and roster and depth ('cfb-depth-chart'). The view from the URL, the reads and the cache policy run in the
 * page frontmatter while the response headers are open. A read that failed is `null` in the props: the page still renders its
 * controls, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveAvailability } from '../resources/availability';
import { retrieveDepthRows } from '../resources/depthChart';
import { retrieveRosterTeams } from '../resources/rosterBoard';
import { retrieveTeamSummaries, type SDVTeamSummary } from '../resources/sdv';
import { retrieveSeasonReview } from '../resources/seasonReview';
import { retrieveSeriesRows, retrieveTeamGameRows } from '../resources/teamGames';
import { availabilityBoard, teamMarks, type TeamMarks } from '../utils/availability';
import { METRIC_YEAR } from '../utils/constants';
import { depthChart, depthSeasons } from '../utils/depthChart';
import { ROSTER_FIRST_SEASON, rosterSort, withoutPortal, type RosterMetric, type RosterTeam } from '../utils/rosterBoard';
import { REVIEW_FIRST_SEASON, seasonReview, type NameOf, type SeasonReview } from '../utils/seasonReview';
import { COMPARE_COLUMNS, FREE_TEAMS, parsePicks, type TeamPick } from '../utils/teamCompare';
import { cleanTextForTeam } from '../utils/misc';
import { playerSectionLocked } from '../utils/plus';
import { retrieveAllTeams, type TeamIndex } from '../utils/teams';
import { recordOf, teamGames, type FootballLeague, type TeamGame } from '../utils/teamGames';
import { setCache, uncacheable } from './basketball/cache';

/** The season tables' hold (routes/form.ts): they move once a night. */
const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60 };

function failed(Astro: AstroGlobal, what: string, err: unknown): null {
    console.error(`ERROR while reading ${what}: ${err}`);
    uncacheable(Astro);
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
    return null;
}

export interface RosterBoardProps {
    season: number;
    /** newest first */
    seasons: number[];
    sort: RosterMetric;
    ascending: boolean;
    /** null: the read failed. Empty: the season has no rows yet */
    teams: RosterTeam[] | null;
    /** a reader without Plus, once it launched: this season's first teams by talent, with the main columns */
    locked?: boolean;
}
export async function prepareRosterBoard(Astro: AstroGlobal): Promise<RosterBoardProps> {
    Astro.locals.league = 'cfb';
    const params = Astro.url.searchParams;
    const seasons = Array.from({ length: METRIC_YEAR - ROSTER_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i);
    const season = seasons.find((s) => String(s) === params.get('season')) ?? METRIC_YEAR;
    const locked = playerSectionLocked(Astro.locals);
    const view = { season, seasons, locked, sort: rosterSort(locked ? null : params.get('sort'), season), ascending: !locked && params.get('dir') === 'asc' };
    try {
        const teams = await retrieveRosterTeams(season) ?? [];
        if (teams.length) setCache(Astro, { ...HOLD, tags: ['season'] });
        else uncacheable(Astro);
        return { ...view, teams };
    } catch (e) {
        return { ...view, teams: failed(Astro, `the ${season} roster tables`, e) };
    }
}

export interface CompareTeam extends TeamPick {
    team: TeamIndex;
    /** null: the season has no row in the table yet */
    summary: SDVTeamSummary | null;
    record: string | null;
    /** college only */
    roster: RosterTeam | null;
}
export interface TeamCompareProps {
    league: FootballLeague;
    picks: TeamPick[];
    /** asked for, but not a season the site has */
    dropped: number;
    /** null: a read failed */
    teams: CompareTeam[] | null;
    /** college only: each season's teams, which the roster ranks are counted among */
    rosters: Record<number, RosterTeam[]>;
    /** a reader without Plus, once it launched: the first two teams, without the transfer rows */
    locked?: boolean;
}
export async function prepareTeamCompare(Astro: AstroGlobal, league: FootballLeague): Promise<TeamCompareProps> {
    Astro.locals.league = league;
    const { picks: asked, dropped } = parsePicks(Astro.url.searchParams, league), locked = playerSectionLocked(Astro.locals);
    const picks = locked ? asked.slice(0, FREE_TEAMS) : asked;
    const base = { league, picks, dropped: dropped + asked.length - picks.length, locked };
    if (picks.length === 0) {
        setCache(Astro, { ...HOLD, tags: ['season', league] });
        return { ...base, teams: [], rosters: {} };
    }
    const index = new Map(retrieveAllTeams(league).map((t) => [String(t.team_id), t]));
    const ids = [...new Set(picks.map((p) => p.id))];
    const seasons = league === 'cfb' ? [...new Set(picks.map((p) => p.season))] : [];
    try {
        const [summaries, games, rosterRows] = await Promise.all([
            Promise.all(picks.map((p) => retrieveTeamSummaries({ season: p.season, team_id: p.id, columns: COMPARE_COLUMNS, league, strict: true, timeoutMs: 8000 }))),
            Promise.all(ids.map((id) => retrieveTeamGameRows(league, id))),
            Promise.all(seasons.map((s) => retrieveRosterTeams(s))),
        ]);
        const played = new Map(ids.map((id, i) => [id, teamGames(games[i].rows, id)]));
        const rosters = Object.fromEntries(seasons.map((s, i) => [s, locked ? (rosterRows[i] ?? []).map(withoutPortal) : rosterRows[i] ?? []]));
        // a team-season without its numbers or its games may be a table the API could not answer for: shown, not kept
        const whole = games.every((g) => g.held && g.rows.length > 0) && summaries.every((s) => s.length > 0);
        if (whole) setCache(Astro, { ...HOLD, tags: ['season', league] });
        else uncacheable(Astro);
        return {
            ...base, rosters,
            teams: picks.map((p, i) => {
                const own = played.get(p.id)!.filter((g) => g.season === p.season);
                return {
                    ...p, team: index.get(p.id)!, summary: summaries[i][0] ?? null, record: own.length ? recordOf(own) : null,
                    roster: rosters[p.season]?.find((t) => String(t.id) === p.id) ?? null,
                };
            }),
        };
    } catch (e) {
        return { ...base, teams: failed(Astro, `the ${league} team comparison`, e), rosters: {} };
    }
}

export interface TeamSeriesProps {
    league: FootballLeague;
    /** null: not picked, or not a team the site has */
    team: TeamIndex | null;
    opponent: TeamIndex | null;
    /** `team`'s side of every final between them, oldest first; null: the read failed */
    games: TeamGame[] | null;
}
export async function prepareTeamSeries(Astro: AstroGlobal, league: FootballLeague): Promise<TeamSeriesProps> {
    Astro.locals.league = league;
    const params = Astro.url.searchParams;
    const find = (id: string | null) => retrieveAllTeams(league).find((t) => String(t.team_id) === id) ?? null;
    const team = find(params.get('team')), other = find(params.get('vs'));
    const opponent = other !== team ? other : null;
    const cache = { ...HOLD, tags: ['season', league] };
    if (!team || !opponent) {
        setCache(Astro, cache);
        return { league, team, opponent, games: [] };
    }
    try {
        const id = String(team.team_id);
        const { rows, held } = await retrieveSeriesRows(league, id, String(opponent.team_id));
        const games = teamGames(rows, id);
        // two teams that never met read the same as a table that did not answer, so that page is not kept
        if (held && games.length > 0) setCache(Astro, cache);
        else uncacheable(Astro);
        return { league, team, opponent, games };
    } catch (e) {
        return { league, team, opponent, games: failed(Astro, `the ${league} series of ${team.team_id} and ${opponent.team_id}`, e) };
    }
}

export interface TeamHistoryProps {
    league: FootballLeague;
    team: TeamIndex;
    /** oldest first; null: the read failed */
    games: TeamGame[] | null;
    /** Plus is live and this reader lacks it: the record by season only */
    locked: boolean;
}
export async function prepareTeamHistory(Astro: AstroGlobal, league: FootballLeague): Promise<TeamHistoryProps | { notFound: true }> {
    Astro.locals.league = league;
    const team = retrieveAllTeams(league).find((t) => String(t.team_id) === Astro.params.id);
    if (!team) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const locked = playerSectionLocked(Astro.locals);
    try {
        const id = String(team.team_id);
        const { rows, held } = await retrieveTeamGameRows(league, id);
        const games = teamGames(rows, id);
        // every team the index holds has played, so no games at all is an outage, not a history
        if (games.length === 0) throw new Error('the schedule table answered without a game');
        if (held) setCache(Astro, { ...HOLD, tags: ['season', league] });
        else uncacheable(Astro);
        return { league, team, games, locked };
    } catch (e) {
        return { league, team, locked, games: failed(Astro, `the ${league} history of team ${team.team_id}`, e) };
    }
}

export interface TeamDepthProps {
    team: TeamIndex;
    season: number;
    /** null: a read failed. No groups: the season has no roster yet */
    chart: ReturnType<typeof depthChart> | null;
    /** who the team's newest availability report lists; null for an older season, without a recent report, or when the reports can't be read */
    report: TeamMarks | null;
}
/** With a report on the page: a game's reports come out up to an hour before kickoff. */
const REPORT_HOLD = { maxAge: 10 * 60, swr: 10 * 60 };
/**
 * The roster and depth page ('cfb-depth-chart'), college only. A season before the rosters have positions opens the team's first one that
 * does, and an unknown one the latest. A team with no such season has no page.
 */
export async function prepareTeamDepth(Astro: AstroGlobal): Promise<TeamDepthProps | { notFound: true }> {
    Astro.locals.league = 'cfb';
    const team = retrieveAllTeams('cfb').find((t) => String(t.team_id) === Astro.params.id);
    const seasons = depthSeasons(team?.seasons ?? []);
    if (!team || !seasons.length) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const asked = Astro.url.searchParams.get('season');
    const season = seasons.find((s) => String(s) === asked) ?? (team.seasons.some((s) => String(s) === asked) ? seasons[0] : seasons.at(-1)!);
    try {
        // the reports are this season's only, and the roster stands without them
        const [rows, read] = await Promise.all([
            retrieveDepthRows(season, String(team.team_id)),
            season === METRIC_YEAR ? retrieveAvailability(season).catch((e: unknown) => { console.error(`[roster] availability reports: ${(e as Error).message}`); return undefined; }) : null,
        ]);
        const chart = depthChart(rows, String(team.team_id)), now = Date.now();
        const report = read ? teamMarks(availabilityBoard(read.reporters, read.schedule, now), Number(team.team_id), chart.groups.flatMap((g) => g.players), now) : null;
        // a failed read is not held as "no report"
        if (chart.players && !rows.previousFailed) setCache(Astro, { ...HOLD, ...(report || read === undefined ? REPORT_HOLD : {}), tags: ['season', 'cfb'] });
        else uncacheable(Astro);
        return { team, season, chart, report };
    } catch (e) {
        return { team, season, report: null, chart: failed(Astro, `the ${season} roster of team ${team.team_id}`, e) };
    }
}

export interface SeasonReviewProps {
    team: TeamIndex;
    /** every season the team has played, newest first */
    seasons: number[];
    season: number;
    /** null: a read failed. undefined: the team has played no game that season */
    review: SeasonReview | null | undefined;
}
export async function prepareSeasonReview(Astro: AstroGlobal): Promise<SeasonReviewProps | { notFound: true }> {
    Astro.locals.league = 'cfb';
    const index = retrieveAllTeams('cfb'), team = index.find((t) => String(t.team_id) === Astro.params.id);
    if (!team) { uncacheable(Astro); return { notFound: true }; }
    const id = String(team.team_id), asked = Astro.url.searchParams.get('season');
    const every = Array.from({ length: METRIC_YEAR - REVIEW_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i);
    const wanted = every.find((s) => String(s) === asked);
    try {
        const { rows, held } = await retrieveTeamGameRows('cfb', id), games = teamGames(rows, id);
        const seasons = every.filter((s) => games.some((g) => g.season === s));
        // no season asked for: the last one the team played, so the page is not empty all summer
        const season = wanted ?? seasons[0] ?? METRIC_YEAR;
        if (!seasons.includes(season)) { uncacheable(Astro); return { team, seasons, season, review: undefined }; }
        const names = new Map(index.map((t) => [String(t.team_id), t.name]));
        const nameOf: NameOf = (o) => cleanTextForTeam(names.get(o.id) ?? o.name, o.id);
        const review = seasonReview({ id, name: cleanTextForTeam(team.name, team.team_id) }, season, METRIC_YEAR, games, await retrieveSeasonReview(season), nameOf);
        if (held) setCache(Astro, { ...HOLD, tags: ['season', 'cfb'] });
        else uncacheable(Astro);
        return { team, seasons, season, review: review ?? undefined };
    } catch (e) {
        return { team, seasons: every, season: wanted ?? METRIC_YEAR, review: failed(Astro, `the season of team ${id}`, e) };
    }
}
