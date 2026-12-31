/**
 * Page-side step of the college season tools: win totals (/win-totals, 'cfb-win-totals'), win path (/team/<id>/wins, 'cfb-win-path'),
 * schedule strength (/schedule-strength, 'cfb-schedule-strength'), roster continuity (/continuity, 'cfb-roster-continuity'), the field
 * matchup (/field-matchup, 'cfb-field-matchup'), yards (/yards, 'cfb-yards-projections') and the conference hub's comparison
 * ('cfb-conference-compare'). The view from the URL, the reads and the cache policy run in the page frontmatter while the response headers are open. A read that failed is `null` in the props:
 * the page keeps its controls, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveConferenceGames, retrieveContinuity, retrieveField, retrieveForecast, retrievePaperShares, retrieveStrength, retrieveYards, type ForecastRead } from '../resources/seasonTools';
import { conferenceCompare, type ConferenceCompare } from '../utils/conferenceCompare';
import { members } from '../utils/conferenceHub';
import type { LadderTeamRow } from '../utils/conferenceLadder';
import { METRIC_YEAR } from '../utils/constants';
import { isFeatureEnabled } from '../utils/features';
import { depthChart } from '../utils/depthChart';
import { FIELD_FIRST_SEASON, fieldSide, type FieldSide } from '../utils/fieldMatchup';
import { PLUS_TEASER_ROWS, playerSectionLocked, teaserCutsBoard } from '../utils/plus';
import { positionRooms } from '../utils/positionRooms';
import { CONTINUITY_FIRST_SEASON, CONTINUITY_SORTS, continuity, sortContinuity, type ContinuitySort, type ContinuityTeam } from '../utils/rosterContinuity';
import { STRENGTH_FIRST_SEASON, STRENGTH_SORTS, scheduleStrength, sortStrength, type StrengthBoard, type StrengthSort } from '../utils/scheduleStrength';
import { retrieveAllTeams, type TeamIndex } from '../utils/teams';
import { DEFAULT_WINS, TOTALS_FIRST_SEASON, WIN_CHOICES, blendedWeeks, winBoard, type WinBoard, type WinTeam } from '../utils/winForecast';
import { winPath, winPathSeasons, type WinPath } from '../utils/winPath';
import { YARDS_FIRST_SEASON, YARDS_VIEWS, yardsBoard, type YardsBoard, type YardsView } from '../utils/yardsProjection';
import { uncacheable } from './basketball/cache';
import { failed, held, seasonOf } from './programBoards';

const forecastWeeks = (read: ForecastRead) => blendedWeeks(read.weeks, read.before, read.names.map((t) => ({ id: String(t.team_id), name: t.pos_team ?? String(t.team_id), conference: t.conference })));
/** One of the season's conferences, by the name the URL gives. */
const conferencesOf = (teams: readonly { conference: string | null }[]) => [...new Set(teams.map((t) => t.conference).filter((c) => c !== null))].sort();

/** A team as the page gets it: without its range and its chance for a reader the Plus lock holds back. */
export type ShownWinTeam = Omit<WinTeam, 'range' | 'chance'> & { range: WinTeam['range'] | null; chance: number | null };
export interface WinTotalsProps {
    season: number; seasons: number[]; wins: number;
    conference: string | null; conferences: string[];
    /** null: the read failed. undefined: the season has no ratings yet */
    board: (Omit<WinBoard, 'teams'> & { teams: ShownWinTeam[] }) | null | undefined;
    /** a reader without Plus once it launched: the projected wins alone, and no number to pick */
    locked: boolean;
}
export async function prepareWinTotals(Astro: AstroGlobal): Promise<WinTotalsProps> {
    const { season, seasons } = seasonOf(Astro, TOTALS_FIRST_SEASON), q = Astro.url.searchParams, week = q.get('week');
    const locked = playerSectionLocked(Astro.locals);
    const view = { season, seasons, locked, wins: (locked ? undefined : WIN_CHOICES.find((n) => String(n) === q.get('wins'))) ?? DEFAULT_WINS };
    try {
        const read = await retrieveForecast(season);
        const board = held(Astro, read && winBoard(read.games, forecastWeeks(read), { week: week && /^\d{1,2}$/.test(week) ? Number(week) : null, wins: view.wins }, Date.now()));
        const conferences = conferencesOf(board?.teams ?? []), conference = conferences.find((c) => c === q.get('conference')) ?? null;
        const teams = (board?.teams ?? []).filter((t) => !conference || t.conference === conference);
        return { ...view, conference, conferences, board: board && { ...board, teams: locked ? teams.map((t) => ({ ...t, range: null, chance: null, key: null })) : teams } };
    } catch (e) {
        return { ...view, conference: null, conferences: [], board: failed(Astro, `the ${season} win totals`, e) };
    }
}

export interface WinPathProps {
    team: TeamIndex; season: number; seasons: number[];
    /** null: the read failed. undefined: the team has no counted game that season */
    path: WinPath | null | undefined;
}
export async function prepareWinPath(Astro: AstroGlobal): Promise<WinPathProps | { notFound: true }> {
    Astro.locals.league = 'cfb';
    const team = retrieveAllTeams('cfb').find((t) => String(t.team_id) === Astro.params.id);
    const seasons = winPathSeasons(team);
    if (!team || !seasons.length) { uncacheable(Astro); return { notFound: true }; }
    const season = seasons.find((s) => String(s) === Astro.url.searchParams.get('season')) ?? seasons[0];
    try {
        const [read, shares] = await Promise.all([retrieveForecast(season), retrievePaperShares(season)]);
        if (season < METRIC_YEAR && !shares.length) throw new Error(`the ${season} deserved wins answered without rows`);
        return { team, season, seasons, path: held(Astro, read && winPath(String(team.team_id), read.games, forecastWeeks(read), shares, Date.now())) };
    } catch (e) {
        return { team, season, seasons, path: failed(Astro, `the ${season} win path of team ${team.team_id}`, e) };
    }
}

export interface StrengthProps {
    season: number; seasons: number[]; sort: StrengthSort; ascending: boolean;
    conference: string | null; conferences: string[];
    /** null: the read failed. undefined: the season has no ratings yet */
    board: StrengthBoard | null | undefined;
    /** Plus launched and this reader is without it: what is left and the two sides stay out of the board */
    locked: boolean;
}
export async function prepareStrength(Astro: AstroGlobal): Promise<StrengthProps> {
    const locked = playerSectionLocked(Astro.locals), free: readonly StrengthSort[] = locked ? ['played', 'record'] : STRENGTH_SORTS;
    const q = Astro.url.searchParams, picked = free.find((s) => s === q.get('sort')) ?? 'played';
    const view = { ...seasonOf(Astro, STRENGTH_FIRST_SEASON), sort: picked as StrengthSort, ascending: q.get('dir') === 'asc', locked };
    try {
        const read = await retrieveStrength(view.season);
        const board = held(Astro, read && scheduleStrength(read.games, read.weeks, read.names, Date.now()));
        const conferences = conferencesOf(board?.teams ?? []), conference = conferences.find((c) => c === q.get('conference')) ?? null;
        // a finished season has nothing left to sort by
        const sort = board?.over && picked === 'left' ? 'played' : picked;
        const teams = sortStrength(board?.teams ?? [], sort, view.ascending).filter((t) => !conference || t.conference === conference);
        return { ...view, sort, conference, conferences, board: board && { ...board, teams: locked ? teams.map((t) => ({ ...t, left: null, offense: null, defense: null })) : teams } };
    } catch (e) {
        return { ...view, conference: null, conferences: [], board: failed(Astro, `the ${view.season} schedules`, e) };
    }
}

export interface ContinuityProps {
    season: number; seasons: number[]; sort: ContinuitySort; ascending: boolean;
    /** null: the read failed. undefined: the season has no roster numbers yet */
    teams: ContinuityTeam[] | null | undefined;
    /** the picked team, every season it has, newest first */
    history: ContinuityTeam[] | null;
    /** a reader without Plus, once it launched: the first teams by the score, with no history and no sort */
    locked?: boolean;
}
export async function prepareContinuity(Astro: AstroGlobal): Promise<ContinuityProps> {
    const q = Astro.url.searchParams;
    const view = { ...seasonOf(Astro, CONTINUITY_FIRST_SEASON), sort: CONTINUITY_SORTS.find((s) => s === q.get('sort')) ?? 'score', ascending: q.get('dir') === 'asc' };
    try {
        const tables = await retrieveContinuity(), teams = continuity(view.season, tables);
        if (playerSectionLocked(Astro.locals)) {
            const shown = held(Astro, teams.length ? sortContinuity(teams, 'score', false) : null);
            return { ...view, sort: 'score', ascending: false, teams: shown?.slice(0, PLUS_TEASER_ROWS), history: null, locked: teaserCutsBoard(teams.length) };
        }
        const shown = held(Astro, teams.length ? sortContinuity(teams, view.sort, view.ascending) : null);
        const id = teams.find((t) => t.id === q.get('team'))?.id;
        return { ...view, teams: shown, history: id ? view.seasons.flatMap((s) => (s === view.season ? teams : continuity(s, tables)).filter((t) => t.id === id)) : null };
    } catch (e) {
        return { ...view, teams: failed(Astro, 'the roster tables', e), history: null };
    }
}

export interface FieldProps {
    season: number; seasons: number[];
    /** every FBS team of the season by name, for the two selects */
    teams: { id: string; name: string }[];
    pair: [string, string];
    /** the first team with the ball, then the second. null: the read failed. undefined: no starters yet */
    sides: [FieldSide, FieldSide] | null | undefined;
    /** a reader without Plus once it launched: the group ranks, without the starters and the edges */
    locked: boolean;
}
const ranksOnly = (side: FieldSide): FieldSide => {
    const bare = (spots: FieldSide['offense']) => spots.map((s) => ({ ...s, players: [] }));
    return { offense: bare(side.offense), defense: bare(side.defense), edges: [] };
};
/** The pair a bare address opens on (routes/whatIf.ts's). */
const DEFAULT_PAIR = ['61', '84'] as const;
export async function prepareField(Astro: AstroGlobal): Promise<FieldProps> {
    const locked = playerSectionLocked(Astro.locals), view = { ...seasonOf(Astro, FIELD_FIRST_SEASON), locked }, q = Astro.url.searchParams;
    const teams = retrieveAllTeams('cfb').filter((t) => t.seasons.includes(view.season)).map((t) => ({ id: String(t.team_id), name: t.name })).sort((a, b) => a.name.localeCompare(b.name));
    const known = (id: string | null) => (teams.some((t) => t.id === id) ? id : null);
    const a = known(q.get('team')) ?? DEFAULT_PAIR[0], asked = known(q.get('opponent'));
    const pair: [string, string] = [a, asked && asked !== a ? asked : DEFAULT_PAIR.find((id) => id !== a)!];
    try {
        const read = await retrieveField(view.season, ...pair);
        const rooms = read && positionRooms(read.rooms, view.season);
        const [first, second] = pair.map((id, i) => ({ groups: read ? depthChart(read.depth[i], id).groups : [], rooms: rooms?.find((t) => String(t.teamId) === id)?.rooms ?? {} }));
        const ready = first.groups.length > 0 && second.groups.length > 0;
        const sides: [FieldSide, FieldSide] | null = ready ? [fieldSide(first, second), fieldSide(second, first)] : null;
        return { ...view, teams, pair, sides: held(Astro, sides && locked ? [ranksOnly(sides[0]), ranksOnly(sides[1])] satisfies typeof sides : sides) };
    } catch (e) {
        return { ...view, teams, pair, sides: failed(Astro, `the ${view.season} starters`, e) };
    }
}

/** The hub's second look at two conferences. Null when the schedules could not be read: the hub is still shown, and the caller does not cache it. */
export async function prepareConferenceCompare(rows: readonly LadderTeamRow[], season: number, conference: string, vs: string): Promise<ConferenceCompare | null> {
    try {
        const games = await retrieveConferenceGames(season, conference, vs);
        return conferenceCompare({ conference, teams: members(rows, conference, season) }, { conference: vs, teams: members(rows, vs, season) }, games.season, games.between);
    } catch (e) {
        console.error(`ERROR while reading the games of ${conference} and ${vs}: ${e}`);
        return null;
    }
}

/** The comparison under two conferences ('cfb-conference-compare'): nothing when none was picked, a card in its place for a reader without Plus once it launched (no read), null when the read failed. */
export async function prepareHubCompare(locals: App.Locals, conference: string, view: { rows: readonly LadderTeamRow[]; season: number; vs: string | null } | null): Promise<{ compare?: ConferenceCompare | null; compareLocked?: true }> {
    if (!view?.vs || !isFeatureEnabled('cfb-conference-compare', locals)) return {};
    if (playerSectionLocked(locals)) return { compareLocked: true };
    return { compare: await prepareConferenceCompare(view.rows, view.season, conference, view.vs) };
}

export interface YardsProps {
    season: number; seasons: number[]; view: YardsView;
    conference: string | null; conferences: string[];
    /** a player list this reader needs Plus for: the board comes without its lines */
    locked: boolean;
    /** null: the read failed. undefined: no team has played enough games yet */
    board: YardsBoard | null | undefined;
}
export async function prepareYards(Astro: AstroGlobal): Promise<YardsProps> {
    const q = Astro.url.searchParams, week = q.get('week'), picked = YARDS_VIEWS.find((v) => v.key === q.get('view')) ?? YARDS_VIEWS[0];
    const view = { ...seasonOf(Astro, YARDS_FIRST_SEASON), view: picked, locked: picked.players !== null && playerSectionLocked(Astro.locals) };
    try {
        const read = await retrieveYards(view.season);
        const board = held(Astro, read && yardsBoard(read.games, read.lines, read.weeks, picked, week && /^\d{1,2}$/.test(week) ? Number(week) : null, Date.now()));
        if (!board || view.locked) return { ...view, conference: null, conferences: [], board: board && { ...board, lines: [], record: null } };
        const conferences = conferencesOf(board.lines.map((l) => l.team)), conference = conferences.find((c) => c === q.get('conference')) ?? null;
        return { ...view, conference, conferences, board: { ...board, lines: board.lines.filter((l) => !conference || l.team.conference === conference) } };
    } catch (e) {
        return { ...view, conference: null, conferences: [], board: failed(Astro, `the ${view.season} yards projections`, e) };
    }
}
