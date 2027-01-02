/**
 * The reads behind /<league>/teams/wall ('bball-season-wall', ACC-2026-0715), from the league's ESPN-keyed games schema: `game_margins` (the margin at the
 * end of every minute, a row a game) and the schedule. Until sdv-db's `game_margins` is loaded, one finished season of each pro league ships with the site
 * (static/<league>-season-wall.json, python/tools/build_bball_season_wall.py); any other season has no rows yet, which the page says.
 */
import { BASKETBALL } from '../basketball/config';
import { PRO_LEAGUES, type BasketballLeague } from '../utils/league';
import type { MarginRow } from '../utils/seasonWall';
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom, SDVRequestError } from './sdv';
import type { ScheduleGameRow } from './teamSeason';

const TTL = 6 * 60 * 60;
const TEAM_LIMIT = '200';
/** An NBA season is 1,230 games and its cup final; only the pros have a wall of every team. */
const LEAGUE_LIMIT = 3000;
const SCHEDULE_SELECT = 'id,date,status_type_completed,neutral_site,home_id,away_id,home_abbreviation,away_abbreviation,home_display_name,away_display_name,home_score,away_score';
const MARGIN_SELECT = 'game_id,home_team_id,away_team_id,home_score,away_score,home_lead_seconds,away_lead_seconds,margins';

interface Saved { season: number; columns: string[]; rows: unknown[][] }
const SAVED: Partial<Record<BasketballLeague, () => Promise<{ default: unknown }>>> = {
    nba: () => import('../static/nba-season-wall.json'), wnba: () => import('../static/wnba-season-wall.json'),
};
async function savedMargins(league: BasketballLeague, season: number): Promise<MarginRow[] | null> {
    const file = (await SAVED[league]?.())?.default as Saved | undefined;
    return file?.season === season ? file.rows.map((r) => Object.fromEntries(file.columns.map((c, i) => [c, r[i]])) as unknown as MarginRow) : null;
}

/** The margins of a season, or of one team in it. `[]`: the table isn't there yet, or holds nothing for the season. Strict otherwise. */
export async function retrieveMargins(league: BasketballLeague, season: number, espnId: number | null): Promise<MarginRow[]> {
    const saved = await savedMargins(league, season);
    if (saved) return espnId === null ? saved : saved.filter((r) => Number(r.home_team_id) === espnId || Number(r.away_team_id) === espnId);
    const read = (side: Record<string, string>, limit: string) =>
        retrieveRowsFrom<MarginRow>(BASKETBALL[league].gamesSource, 'game_margins', { season: String(season), ...side, select: MARGIN_SELECT, limit }, TTL, true, NBA_READ_TIMEOUT_MS);
    try {
        return espnId === null ? await read({}, String(LEAGUE_LIMIT))
            : (await Promise.all([read({ home_team_id: String(espnId) }, TEAM_LIMIT), read({ away_team_id: String(espnId) }, TEAM_LIMIT)])).flat();
    } catch (e) {
        if (e instanceof SDVRequestError && e.status === 404) return [];
        throw e;
    }
}

/** The games of a season, or of one team in it: the pros' regular season, every college game. Strict. */
export async function retrieveWallSchedule(league: BasketballLeague, season: number, espnId: number | null): Promise<ScheduleGameRow[]> {
    const scope: Record<string, string> = PRO_LEAGUES.includes(league) ? { season_type: '2' } : {};
    const read = (side: Record<string, string>, limit: string) =>
        retrieveRowsFrom<ScheduleGameRow>(BASKETBALL[league].gamesSource, 'schedule', { season: String(season), ...scope, ...side, select: SCHEDULE_SELECT, limit }, TTL, true, NBA_READ_TIMEOUT_MS);
    if (espnId !== null) return (await Promise.all([read({ home_id: String(espnId) }, TEAM_LIMIT), read({ away_id: String(espnId) }, TEAM_LIMIT)])).flat();
    const rows = await read({}, String(LEAGUE_LIMIT));
    if (rows.length >= LEAGUE_LIMIT) throw new Error(`${league} schedule filled its ${LEAGUE_LIMIT}-row limit`);
    return rows;
}
