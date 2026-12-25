/**
 * Page-side step of /pro/mbb/staff and /pro/wbb/staff (ACC-2026-0541): one team ("us"), an opponent, and the sheet asked for.
 * Each sheet reads only what it prints, from the tables the free team, compare and game pages read; the pure steps are in
 * utils/staffReport.ts. A read that fails leaves its own panel saying so (null); only a sheet whose main read failed is a
 * whole-page `unavailable`. Always uncacheable: the page is one subscriber's.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import type { Team } from '../../nba/data/teams';
import { retrieveScheduleContext, type OppStrength } from '../../resources/bballScheduleContext';
import { retrieveGameStory } from '../../resources/gameStory';
import { retrieveLineups, type LineupRow } from '../../resources/lineups';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveMatchupPriors } from '../../resources/pregameProjection';
import { retrieveRowsFrom } from '../../resources/sdv';
import { retrieveMeetings } from '../../resources/seriesHistory';
import { retrieveTeamShotZones } from '../../resources/shotZones';
import { retrieveTeamSeason, type GameRateRow, type ScheduleGameRow, type TeamSeasonRateRow, type TeamStrengthRow } from '../../resources/teamSeason';
import { rotation, teamProj } from '../../utils/bballScheduleContext';
import { storyView, visibleStory, type StoryView } from '../../utils/gameStory';
import { leagueSource } from '../../utils/league';
import { playerNames, unitLabels, type UnitLabel } from '../../utils/lineups';
import { matchupModel, parseVenue, projectMatchup, sideRating, type Venue } from '../../utils/matchupProjection';
import { STAFF_PAGES, type StaffLeague } from '../../utils/proStaff';
import { seriesHistory } from '../../utils/seriesHistory';
import { zoneSide, type ZoneSide } from '../../utils/shotProfile';
import {
    gameBox, gameEdges, gameLines, lastGames, parseSheet, planPlayers, resultLine, rotationLines, scoutNotes,
    type Edge, type GameBoxRow, type GameLine, type PlanPlayer, type PlayerValueRow, type RotationLine, type Sheet,
} from '../../utils/staffReport';
import { scheduleRows, type ScheduleRow } from '../../utils/teamSeason';
import { uncacheable } from './cache';
import { resolveBasketballSeason } from './season';
import type { TeamCompareParams } from './teamCompare';

const TTL = 6 * 60 * 60;
/** A roster is under 25 players; one game's box holds both. */
const VALUE_LIMIT = '60', GAME_BOX_LIMIT = '80';
const GAME_BOX_SELECT = 'game_id,team_id,athlete_id,athlete_short_name,athlete_display_name,minutes,starter,did_not_play,points,rebounds,assists,steals,blocks,turnovers,fouls,'
    + 'field_goals_made,field_goals_attempted,three_point_field_goals_made,three_point_field_goals_attempted,free_throws_made,free_throws_attempted';
const LINEUPS_SHOWN = 5;

/** One team's season, as every sheet starts from it. */
export interface TeamBlock { team: Team; rates: TeamSeasonRateRow | null; strength: TeamStrengthRow | null; rows: ScheduleRow[]; games: ScheduleGameRow[] }
export interface ScoutData {
    notes: string[];
    /** taken and allowed; null when the read failed, 'none' when the season has no shot locations for the team */
    zones: { taken: ZoneSide; allowed: ZoneSide | null } | 'none' | null;
    /** null: the read failed */
    rotation: RotationLine[] | null;
    five: { names: string[]; starts: number } | null;
    /** the most used fives; null: the read failed */
    lineups: { unit: LineupRow; label: UnitLabel }[] | null;
    last: ScheduleRow[];
    /** opponents' strength by ESPN id, for the last games; null: the read failed */
    opponents: Map<string, OppStrength> | null;
}
export interface PregameData {
    projection: NonNullable<TeamCompareParams['projection']> | null;
    series: NonNullable<TeamCompareParams['series']> | null;
    edges: { us: Edge[]; them: Edge[] } | null;
}
export interface PostgameData {
    /** the team's finished games, newest first: the picker */
    games: ScheduleRow[];
    game: ScheduleRow | null;
    result: string | null;
    lines: { offense: GameLine[]; defense: GameLine[] } | null;
    /** null: the read failed */
    box: ReturnType<typeof gameBox> | null;
    story: StoryView | null;
}
export interface RotationData {
    players: PlanPlayer[];
    /** the projection the plan moves; null without an opponent or without ratings for both */
    base: { margin: number; sd: number; venue: Venue } | null;
    /** the team's possessions a game / 100: points per 100 possessions into points in a game */
    scale: number;
}

export interface StaffParams {
    league: StaffLeague;
    sheet: Sheet;
    season: number;
    seasons: number[];
    current: number;
    venue: Venue;
    /** every team of the season, by name: the two pickers */
    teams: Team[];
    us: TeamBlock | null;
    them: TeamBlock | null;
    scout?: ScoutData;
    pregame?: PregameData;
    postgame?: PostgameData;
    /** null: the box scores could not be read */
    plan?: RotationData | null;
}
export type StaffPrep = { unavailable: true } | StaffParams;

const parseTeam = (raw: string | null): number | null => (/^[1-9]\d{0,6}$/.test(raw ?? '') ? Number(raw) : null);

/** The page's URL for a set of controls; the defaults stay off it. */
export function staffHref(p: { league: StaffLeague; sheet: Sheet; us?: number | null; them?: number | null; season: number; current: number; venue?: Venue; game?: string | null }): string {
    const q = new URLSearchParams({ sheet: p.sheet });
    if (p.us) q.set('us', String(p.us));
    if (p.them) q.set('them', String(p.them));
    if (p.season !== p.current) q.set('season', String(p.season));
    if (p.venue && p.venue !== 'home') q.set('venue', p.venue);
    if (p.game) q.set('game', p.game);
    return `${STAFF_PAGES[p.league].path}?${q}`;
}

/** A panel's read: null when it failed, so its panel says so and the rest of the sheet stands. */
async function panel<T>(what: string, read: Promise<T>): Promise<T | null> {
    try {
        return await read;
    } catch (e) {
        console.error(`ERROR while loading the staff workspace's ${what}: ${e}`);
        return null;
    }
}

async function teamBlock(league: StaffLeague, season: number, team: Team): Promise<TeamBlock> {
    const r = await retrieveTeamSeason(league, season, team.team_id, team.espn_id);
    return { team, rates: r.rates.find((x) => x.split === 'all') ?? null, strength: r.strength, rows: scheduleRows(r.games, r.gameRates, team.espn_id), games: r.games };
}

const playerValues = (league: StaffLeague, season: number, team: Team) => retrieveRowsFrom<PlayerValueRow>(leagueSource(league), 'player_value',
    { season: String(season), team_id: String(team.espn_id), select: 'player_id,player,min,box_bpm,qualified', limit: VALUE_LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS);

async function readScout(league: StaffLeague, season: number, them: TeamBlock): Promise<ScoutData> {
    const { team, rates, rows } = them;
    const [zones, lineups, context, values] = await Promise.all([
        panel('shot zones', retrieveTeamShotZones(league, season, team.team_id)),
        panel('lineups', retrieveLineups(league, season, team.team_id, 5)),
        retrieveScheduleContext(league, season, team.espn_id),
        panel('player values', playerValues(league, season, team)),
    ]);
    const taken = zones?.zones ? zoneSide([zones.zones]) : null;
    const rot = context.box && rotation(rows, context.box);
    const units = lineups?.units.slice(0, LINEUPS_SHOWN) ?? [];
    const labels = lineups ? unitLabels(units, playerNames([], lineups.names)) : [];
    return {
        notes: scoutNotes(rates, zones?.zones ?? null),
        zones: zones === null ? null : taken ? { taken, allowed: zoneSide([zones.zones!], 'opp_') } : 'none',
        rotation: rot && rotationLines(rot, values ?? []),
        five: rot?.five ?? null,
        lineups: lineups && units.map((unit, i) => ({ unit, label: labels[i] })),
        last: lastGames(rows),
        opponents: context.strength,
    };
}

/** The two teams' ratings, projection and league constants; 'none' without ratings for both. */
async function readProjection(league: StaffLeague, season: number, us: Team, them: Team, venue: Venue) {
    const rows = await retrieveMatchupPriors(league, season, [us.espn_id, them.espn_id]);
    const first = sideRating(rows.teams, us.espn_id, false), second = sideRating(rows.teams, them.espn_id, false), model = matchupModel(rows.league, false);
    return first && second && model ? { game: projectMatchup(first, second, model, venue), first, second, model } : 'none' as const;
}

async function readPregame(league: StaffLeague, season: number, us: TeamBlock, them: TeamBlock, venue: Venue): Promise<PregameData> {
    const [projection, series] = await Promise.all([
        panel('projection', readProjection(league, season, us.team, them.team, venue)),
        panel('series', retrieveMeetings(league, us.team.espn_id, them.team.espn_id).then((r) => seriesHistory(r, us.team.espn_id) ?? 'none' as const)),
    ]);
    return { projection, series, edges: us.rates && them.rates ? gameEdges({ name: us.team.tricode, rates: us.rates }, { name: them.team.tricode, rates: them.rates }) : null };
}

async function readPostgame(league: StaffLeague, season: number, us: TeamBlock, wanted: string | null): Promise<PostgameData> {
    const games = lastGames(us.rows, us.rows.length);
    const game = games.find((g) => g.gameId === wanted) ?? games[0] ?? null;
    if (!game) return { games, game, result: null, lines: null, box: null, story: null };
    const source = BASKETBALL[league].gamesSource;
    const listed = us.games.find((g) => String(g.id) === game.gameId)!;
    const [rates, box, story, context] = await Promise.all([
        panel('game rates', retrieveRowsFrom<GameRateRow & { team_id: number | string }>(source, 'game_team_rates',
            { season: String(season), game_id: game.gameId, select: 'game_id,team_id,off_rtg,def_rtg,pace,efg_pct,tov_pct,orb_pct,ft_rate', limit: '4' }, TTL, true)),
        panel('game box', retrieveRowsFrom<GameBoxRow>(source, 'player_box', { season: String(season), game_id: game.gameId, select: GAME_BOX_SELECT, limit: GAME_BOX_LIMIT }, TTL, true)),
        panel('game story', retrieveGameStory(source, game.gameId)),
        retrieveScheduleContext(league, season, us.team.espn_id),
    ]);
    const mine = rates?.find((r) => Number(r.team_id) === us.team.espn_id) ?? game.rates;
    const theirs = rates?.find((r) => Number(r.team_id) === game.oppId) ?? null;
    const atHome = Number(listed.home_id) === us.team.espn_id;
    const { proj } = teamProj(context.proj?.get(game.gameId), atHome, game);
    return {
        games, game,
        result: resultLine(game, us.team.name, game.oppName, proj),
        lines: mine && gameLines(mine, theirs, us.rates, us.rows),
        box: box && gameBox(box, us.team.espn_id),
        story: visibleStory(storyView(story, false, { homeId: listed.home_id, awayId: listed.away_id, homeScore: listed.home_score ?? '', awayScore: listed.away_score ?? '' }), true),
    };
}

async function readPlan(league: StaffLeague, season: number, us: TeamBlock, them: TeamBlock | null, venue: Venue): Promise<RotationData | null> {
    const [context, values, projection] = await Promise.all([
        retrieveScheduleContext(league, season, us.team.espn_id),
        panel('player values', playerValues(league, season, us.team)),
        them ? panel('projection', readProjection(league, season, us.team, them.team, venue)) : null,
    ]);
    // without the values every plan would read as no change
    if (!context.box || !values) return null;
    const rot = rotation(us.rows, context.box);
    const p = projection === 'none' ? null : projection;
    return {
        players: planPlayers(rotationLines(rot, values), rot.games.length),
        base: p && { margin: p.game.margin, sd: p.model.sd, venue },
        // possessions, as MINUTES_SLOPE was measured: the projection's own college scale is already shrunk toward an even game
        scale: us.rates?.pace ? us.rates.pace / 100 : STAFF_PAGES[league].scale,
    };
}

export async function prepareStaffWorkspace(Astro: AstroGlobal, league: StaffLeague): Promise<StaffPrep> {
    uncacheable(Astro);
    const params = Astro.url.searchParams;
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const module = BASKETBALL[league].teams;
    const teams = module.all
        .map((t) => module.inSeason(t.team_id, season))
        .filter((t): t is Team => t !== undefined)
        .sort((a, b) => a.name.localeCompare(b.name));
    const find = (raw: string | null) => { const id = parseTeam(raw); return id === null ? undefined : teams.find((t) => t.espn_id === id); };
    const sheet = parseSheet(params.get('sheet')), venue = parseVenue(params.get('venue'));
    const us = find(params.get('us')), them = find(params.get('them'));
    const opponent = them && them !== us ? them : undefined;
    const base: StaffParams = { league, sheet, season, seasons, current, venue, teams, us: null, them: null };
    const empty = (team: Team | undefined): TeamBlock | null => (team ? { team, rates: null, strength: null, rows: [], games: [] } : null);
    try {
        // the opponent's season is read for the two sheets that print it; ours for every sheet but the scouting report
        const [ours, theirs] = await Promise.all([
            us && sheet !== 'scout' ? teamBlock(league, season, us) : empty(us),
            opponent && (sheet === 'scout' || sheet === 'pregame') ? teamBlock(league, season, opponent) : empty(opponent),
        ]);
        const out: StaffParams = { ...base, us: ours, them: theirs };
        if (sheet === 'scout' && theirs) out.scout = await readScout(league, season, theirs);
        if (sheet === 'pregame' && ours && theirs) out.pregame = await readPregame(league, season, ours, theirs, venue);
        if (sheet === 'postgame' && ours) out.postgame = await readPostgame(league, season, ours, params.get('game'));
        if (sheet === 'rotation' && ours) out.plan = await readPlan(league, season, ours, theirs, venue);
        return out;
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} staff workspace (${sheet}) for ${us?.team_id} and ${them?.team_id}: ${e}, ${e?.stack}`);
        return { unavailable: true };
    }
}
