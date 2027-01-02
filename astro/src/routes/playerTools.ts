/**
 * Page-side step of the college player boards: a position's players ('cfb-player-lists'), every team's position rooms
 * ('cfb-position-rooms') and the week's movers ('cfb-movers'). The view from the URL, the reads and the cache policy run in the page frontmatter while the response
 * headers are open. A read that failed is `null` in the props: the page still renders its controls, answers 503 and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveClasses, retrieveKickers, retrieveListTeams, retrievePlayerTables, retrieveRoomRows, retrieveTacklers, retrieveTeamWeeks } from '../resources/playerScores';
import { retrieveFormRows } from '../resources/form';
import { METRIC_YEAR } from '../utils/constants';
import { ROSTER_DETAIL_FIRST_SEASON, type StatColumn } from '../utils/depthChart';
import { listColumns, listEntries, listRows, listView, PAGE_SIZE, playerList, type ListEntry, type ListSource, type ListView, type PlayerList } from '../utils/playerLists';
import { moverWeeks, openingWeek, playerMoves, PLAYER_WINDOWS, teamMoves, type PlayerMoves, type TeamMove } from '../utils/movers';
import { positionScores, SCORE_FIRST_SEASON, SCORE_POSITIONS, targetsUsable, teamLines, type PositionScores, type ScorePosition, type TeamLine } from '../utils/playerScores';
import { positionRooms, roomSpec, sortRooms, type RoomKey, type RoomSpec, type RoomTeam } from '../utils/positionRooms';
import { playerSectionLocked, PLUS_TEASER_ROWS } from '../utils/plus';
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
/** newest first */
const SEASONS = Array.from({ length: METRIC_YEAR - SCORE_FIRST_SEASON + 1 }, (_, i) => METRIC_YEAR - i);
const seasonOf = (q: URLSearchParams) => SEASONS.find((s) => String(s) === q.get('season')) ?? METRIC_YEAR;

export interface PlayerListProps {
    list: PlayerList; season: number; seasons: number[]; columns: StatColumn[]; view: ListView; hasClass: boolean;
    scores: Omit<PositionScores, 'players'> | null;
    teams: { id: number; name: string }[]; conferences: string[];
    /** null: a read failed. Empty with no `total`: the season has no players yet */
    rows: ListEntry[] | null;
    /** players the view keeps, and every one listed */
    matched: number; total: number; pages: number;
    /** once Plus launched, a reader without it: the first PLUS_TEASER_ROWS rows in the list's own order, and no filter, sort or second page */
    locked: boolean;
}

async function sourcesOf(l: PlayerList, season: number): Promise<{ sources: ListSource[]; teams: Parameters<typeof listEntries>[2]; scores: PositionScores | null } | null> {
    if (l.group === 'DL' || l.group === 'LB' || l.group === 'DB' || l.group === 'K') {
        const [rows, teams] = await Promise.all([l.group === 'K' ? retrieveKickers(season) : retrieveTacklers(season, l.group), retrieveListTeams(season)]);
        if (!rows.length && !teams.length) return null;
        if (!rows.length || !teams.length) throw new Error(`a ${season} player table answered without rows`);
        return {
            teams, scores: null,
            sources: rows.map((r) => ('pos_team_id' in r ? { id: r.player_id, name: r.player_name, teamId: r.pos_team_id, games: r.games, kicking: r }
                : { id: r.player_id, name: r.player_name, teamId: r.def_pos_team_id, games: r.games, tackles: r })),
        };
    }
    const tables = await retrievePlayerTables(season, l.score ? [l.score] : ['TE']);
    if (!tables) return null;
    const runs = new Map(tables.usage.map((r) => [`${r.player_id}|${r.pos_team_id}`, r]));
    return {
        teams: tables.teams, scores: l.score && positionScores(tables, l.score, season),
        sources: l.group === 'P' ? tables.punting.map((r) => ({ id: r.player_id, name: r.player_name, teamId: r.pos_team_id, games: r.games, punting: r }))
            : l.group === 'QB' ? tables.passing.filter((r) => r.position_group === 'QB').map((r) => ({ id: r.player_id, name: r.passer_player_name, teamId: r.team_id, games: r.games, passing: r, usage: runs.get(`${r.player_id}|${r.team_id}`) }))
                : tables.usage.filter((r) => r.position_group === l.group).map((r) => ({ id: r.player_id, name: r.player_name, teamId: r.pos_team_id, games: r.games, usage: r })),
    };
}

/** Null for a position with no list: the page is the site's 404. */
export async function preparePlayerList(Astro: AstroGlobal): Promise<PlayerListProps | null> {
    Astro.locals.league = 'cfb';
    const l = playerList(Astro.params.position), locked = playerSectionLocked(Astro.locals);
    if (!l) return null;
    const season = seasonOf(Astro.url.searchParams), q = locked ? new URLSearchParams() : Astro.url.searchParams, columns = listColumns(l, season), hasClass = season >= ROSTER_DETAIL_FIRST_SEASON;
    const base = { list: l, season, seasons: SEASONS, columns, hasClass, locked };
    const none = { scores: null, teams: [], conferences: [], matched: 0, total: 0, pages: 1, view: listView(q, columns, false, l.first, [], hasClass) };
    try {
        const [found, classes] = await Promise.all([sourcesOf(l, season), hasClass ? retrieveClasses(season, l.positions) : null]);
        if (!found) { uncacheable(Astro); return { ...base, ...none, rows: [] }; }
        const entries = listEntries(l, found.sources, found.teams, found.scores, classes);
        const view = listView(q, columns, found.scores !== null, l.first, entries, hasClass);
        const kept = listRows(entries, view), pages = Math.max(1, Math.ceil(kept.length / PAGE_SIZE)), page = Math.min(view.page, pages);
        setCache(Astro, { ...HOLD, tags: ['season'] });
        const { players: _players, ...scores } = found.scores ?? { players: [] };
        return {
            ...base, view: { ...view, page }, scores: found.scores && scores as Omit<PositionScores, 'players'>, matched: kept.length, total: entries.length, pages,
            rows: locked ? kept.slice(0, PLUS_TEASER_ROWS) : kept.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
            teams: locked ? [] : [...new Map(entries.map((e) => [e.teamId, e.team]))].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
            conferences: locked ? [] : [...new Set(entries.flatMap((e) => (e.conference ? [e.conference] : [])))].sort(),
        };
    } catch (e) {
        return { ...base, ...none, rows: failed(Astro, `the ${season} ${l.noun} tables`, e) };
    }
}

export interface PositionRoomsProps {
    season: number; seasons: number[];
    view: 'rooms' | 'starters'; room: RoomSpec | null;
    sort: RoomKey | ScorePosition | 'average' | 'above'; ascending: boolean;
    /** null: the read failed. Empty: the season has no players yet */
    teams: RoomTeam[] | null;
    /** the season before's rank in `room`, by team id; null when that read failed or there is no season before */
    before: Record<number, number> | null;
    lines: TeamLine[];
    /** the positions with a line that season */
    scored: ScorePosition[];
    /** a reader without Plus once it launched: the first teams by average rank, with the quarterbacks' */
    locked: boolean;
}
export async function preparePositionRooms(Astro: AstroGlobal): Promise<PositionRoomsProps> {
    Astro.locals.league = 'cfb';
    const locked = playerSectionLocked(Astro.locals), q = locked ? new URLSearchParams() : Astro.url.searchParams, season = seasonOf(q), view = q.get('view') === 'starters' ? 'starters' as const : 'rooms' as const;
    const room = view === 'rooms' ? roomSpec(q.get('room')) : null, ascending = q.get('dir') === 'asc', asked = q.get('sort');
    const sort: PositionRoomsProps['sort'] = view === 'starters' ? SCORE_POSITIONS.find((p) => p === asked) ?? 'above' : room?.key ?? roomSpec(asked)?.key ?? 'average';
    const base = { season, seasons: SEASONS, view, room, sort, ascending, before: null, lines: [], scored: [], locked };
    try {
        const [rows, last] = await Promise.all([
            retrieveRoomRows(season),
            // last season's rank is an extra: without it the page still stands, uncached
            room && season > SCORE_FIRST_SEASON ? retrieveRoomRows(season - 1).catch((e) => { console.error(`position rooms: ${season - 1} failed: ${e}`); return undefined; }) : null,
        ]);
        if (rows && last !== undefined) setCache(Astro, { ...HOLD, tags: ['season'] }); else uncacheable(Astro);
        if (!rows) return { ...base, teams: [] };
        const teams = positionRooms(rows, season);
        if (view === 'starters') {
            const scores = Object.fromEntries(SCORE_POSITIONS.map((p) => [p, positionScores(rows, p, season)]));
            const at = (t: TeamLine) => (sort === 'above' ? t.above : t.counts[sort as ScorePosition].above);
            const lines = teamLines(scores, teams.map((t) => t.teamId)).sort((a, b) => (ascending ? at(a) - at(b) : at(b) - at(a)) || b.above - a.above || a.teamId - b.teamId);
            return { ...base, teams, lines, scored: SCORE_POSITIONS.filter((p) => scores[p]) };
        }
        const before = room && last ? Object.fromEntries(positionRooms(last, season - 1).flatMap((t) => (t.rooms[room.key] ? [[t.teamId, t.rooms[room.key]!.rank]] : []))) : null;
        return { ...base, before, teams: sortRooms(room ? teams.filter((t) => t.rooms[room.key]) : teams, sort as RoomKey | 'average', ascending) };
    } catch (e) {
        return { ...base, teams: failed(Astro, `the ${season} position rooms`, e) };
    }
}

export interface MoversProps {
    season: number;
    week: number | null;
    /** newest first */
    weeks: number[];
    /** the week /movers opens on (utils/movers.ts openingWeek) */
    opening: number | null;
    /** null: the read failed */
    moves: { up: TeamMove[]; down: TeamMove[] } | null;
    /** only with the opening week, since the windows are as of now; undefined: not shown or not read; null: the read failed */
    players?: PlayerMoves[] | null;
    playersLocked: boolean;
}
/** The current season's movers ('cfb-movers'); the players are a Plus section (utils/plus.ts), so a locked viewer's render reads none. */
export async function prepareMovers(Astro: AstroGlobal): Promise<MoversProps> {
    Astro.locals.league = 'cfb';
    const season = METRIC_YEAR, playersLocked = playerSectionLocked(Astro.locals), q = Astro.url.searchParams;
    const base = { season, week: null, weeks: [], opening: null, playersLocked };
    try {
        // without a week asked for the page opens on the opening one, so its players are read beside the teams, not after them
        const readPlayers = () => Promise.all(PLAYER_WINDOWS.filter((w) => w.unit !== 'target' || targetsUsable(season)).map(async ({ unit, windowN }) =>
            playerMoves(unit, windowN, await retrieveFormRows('cfb', season, { unit, metric: 'epa', windowN }))))
            .catch((e) => { console.error(`movers: the players failed: ${e}`); return null; });
        const early = playersLocked || q.get('week') ? null : readPlayers();
        const [rows, teams] = await Promise.all([retrieveTeamWeeks(season), retrieveListTeams(season)]);
        if (rows.length && !teams.length) throw new Error(`the ${season} teams answered without rows`);
        const names = new Map(teams.map((t) => [Number(t.team_id), t.pos_team ?? '']));
        const weeks = moverWeeks(rows), opening = openingWeek(rows, names), week = weeks.find((w) => String(w) === q.get('week')) ?? opening;
        if (week === null) { uncacheable(Astro); return { ...base, moves: { up: [], down: [] } }; }
        const moves = teamMoves(rows, names, week);
        const players = week !== opening || playersLocked ? undefined
            : await (early ?? readPlayers());
        if (players === null) uncacheable(Astro); else setCache(Astro, { ...HOLD, tags: ['season'] });
        return { ...base, week, weeks, opening, moves, ...(players === undefined ? {} : { players }) };
    } catch (e) {
        return { ...base, moves: failed(Astro, `the ${season} movers`, e) };
    }
}
