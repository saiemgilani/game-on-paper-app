/**
 * Page-side step of six college football boards: talent against results (/talent, 'cfb-talent-results'), hometowns (/hometowns,
 * 'cfb-hometowns'), role changes (/roles, 'cfb-role-changes'), transfer classes (/transfers, 'cfb-transfer-classes'),
 * offense styles (/styles, 'cfb-team-styles') and unit battles (/battles, 'cfb-unit-battles'). The view from the URL, the reads and the cache policy run in the page
 * frontmatter while the response headers are open. A read that failed is `null` in the props: the page keeps its controls, answers 503
 * and is never cached.
 */
import type { AstroGlobal } from 'astro';
import { retrieveHometowns, retrieveRoleRows, retrieveTalentResults, retrieveTeamStyles, retrieveTransferClasses, retrieveTransferNames, retrieveUnitBattles } from '../resources/programBoards';
import { METRIC_YEAR } from '../utils/constants';
import { HOMETOWN_FIRST_SEASON, STATE_TILES, hometownSort, hometowns, type HometownSort, type HometownTeam, type Hometowns } from '../utils/hometowns';
import { ROLE_FIRST_SEASON, roleChanges, roleKind, type RoleBoards, type RoleKind } from '../utils/roleChanges';
import { TALENT_FIRST_SEASON, talentResults, type TalentResults } from '../utils/talentResults';
import { STYLES_FIRST_SEASON, styleSort, styleView, teamStyles, type StyleSort, type StyleView, type TeamStyles } from '../utils/teamStyles';
import { CLASS_FIRST_SEASON, TACKLES_FIRST_SEASON, classSort, classSorts, transferClasses, type ClassSort, type TransferClasses } from '../utils/transferClasses';
import { transferMoves, type TransferMoves } from '../utils/transferMoves';
import { isFeatureEnabled } from '../utils/features';
import { playerSectionLocked } from '../utils/plus';
import { BATTLES_FIRST_SEASON, unitBattles, type BattleWeek, type UnitBattles } from '../utils/unitBattles';
import { setCache, uncacheable } from './basketball/cache';

/** The season tables' hold (routes/teamTools.ts): they move once a night. */
const HOLD = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['season'] };

export function failed(Astro: AstroGlobal, what: string, err: unknown): null {
    console.error(`ERROR while reading ${what}: ${err}`);
    uncacheable(Astro);
    Astro.response.status = 503;
    Astro.response.headers.set('Retry-After', '60');
    return null;
}

/** Every season back to `first`, newest first, and the one the URL picks. */
export function seasonOf(Astro: AstroGlobal, first: number): { season: number; seasons: number[] } {
    Astro.locals.league = 'cfb';
    const seasons = Array.from({ length: METRIC_YEAR - first + 1 }, (_, i) => METRIC_YEAR - i);
    return { seasons, season: seasons.find((s) => String(s) === Astro.url.searchParams.get('season')) ?? METRIC_YEAR };
}
/** What the page shows, held only once the season has something to show. */
export function held<T>(Astro: AstroGlobal, shown: T | null): T | undefined {
    if (shown === null) { uncacheable(Astro); return undefined; }
    setCache(Astro, HOLD);
    return shown;
}

export interface TalentProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: too few teams have both numbers yet */
    board: TalentResults | null | undefined;
    /** teams with a rating and no talent number: they are on neither the chart nor the table */
    missing: string[];
}
export async function prepareTalent(Astro: AstroGlobal): Promise<TalentProps> {
    const view = seasonOf(Astro, TALENT_FIRST_SEASON);
    try {
        const read = await retrieveTalentResults(view.season);
        const board = held(Astro, read && talentResults(read.talent, read.results));
        const on = new Set(board?.teams.map((t) => t.id));
        return { ...view, board, missing: board ? read!.results.filter((r) => r.net_adj_epa !== null && !on.has(Number(r.team_id))).map((r) => r.pos_team).sort() : [] };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} talent tables`, e), missing: [] };
    }
}

export interface HometownProps {
    season: number; seasons: number[]; sort: HometownSort;
    /** the state picked on the map, or null for every team */
    state: string | null;
    /** the team whose players the map shows, or null for every team */
    team: HometownTeam | null;
    towns: Hometowns | null | undefined;
}
export async function prepareHometowns(Astro: AstroGlobal): Promise<HometownProps> {
    const { season, seasons } = seasonOf(Astro, HOMETOWN_FIRST_SEASON), q = Astro.url.searchParams;
    const picked = (q.get('state') ?? '').toUpperCase();
    const view = { season, seasons, sort: hometownSort(q.get('sort'), season), state: Object.hasOwn(STATE_TILES, picked) ? picked : null };
    try {
        const read = await retrieveHometowns(season);
        const towns = held(Astro, read && hometowns(season, read.rows, read.campuses, read.teams.map((t) => ({ team_id: Number(t.team_id), name: t.pos_team ?? String(t.team_id) }))));
        return { ...view, towns, team: towns?.teams.find((t) => String(t.id) === q.get('team')) ?? null };
    } catch (e) {
        return { ...view, team: null, towns: failed(Astro, `the ${season} rosters`, e) };
    }
}

export interface RoleProps {
    season: number; seasons: number[]; kind: RoleKind;
    boards: RoleBoards | null | undefined;
    /** team id to name */
    names: ReadonlyMap<number, string>;
}
export async function prepareRoles(Astro: AstroGlobal): Promise<RoleProps> {
    const { season, seasons } = seasonOf(Astro, ROLE_FIRST_SEASON);
    const view = { season, seasons, kind: roleKind(Astro.url.searchParams.get('view'), season) };
    try {
        const read = await retrieveRoleRows(season);
        const names = new Map((read?.teams ?? []).map((t) => [Number(t.team_id), t.pos_team ?? String(t.team_id)]));
        const boards = read && roleChanges(read.rows, read.games, new Set(names.keys()), view.kind);
        return { ...view, names, boards: held(Astro, boards && boards.up.length + boards.down.length > 0 ? boards : null) };
    } catch (e) {
        return { ...view, names: new Map(), boards: failed(Astro, `the ${season} usage games`, e) };
    }
}

export interface TransferClassProps {
    season: number; seasons: number[]; sort: ClassSort; sorts: ClassSort[];
    board: TransferClasses | null | undefined;
    /** 'cfb-transfer-players': one team's transfers by name. Absent with the flag off */
    players?: {
        /** every FBS team of the season by name */
        teams: { id: number; name: string }[];
        /** the team the URL picks; `moves` null for a reader without Plus, undefined when the names could not be read */
        picked: { id: number; name: string; moves: TransferMoves | null | undefined; schools: ReadonlyMap<number, string> } | null;
    };
}
export async function prepareTransferClasses(Astro: AstroGlobal): Promise<TransferClassProps> {
    const { season, seasons } = seasonOf(Astro, CLASS_FIRST_SEASON), sorts = classSorts(season, season < METRIC_YEAR), q = Astro.url.searchParams;
    const view = { season, seasons, sorts, sort: classSort(q.get('sort'), sorts) };
    const named = isFeatureEnabled('cfb-transfer-players', Astro.locals), asked = named && /^\d{1,7}$/.test(q.get('team') ?? '') ? q.get('team')! : null;
    const locked = playerSectionLocked(Astro.locals);
    try {
        const read = await retrieveTransferClasses(season, asked !== null && !locked);
        const teams = (read?.teams ?? []).map((t) => ({ team_id: Number(t.team_id), name: t.pos_team ?? String(t.team_id) }));
        const board = held(Astro, read && transferClasses(season, teams, read, { before: read.was, now: read.is }));
        if (!named || !read || !board) return { ...view, board };
        const list = teams.map((t) => ({ id: t.team_id, name: t.name })).sort((a, b) => a.name.localeCompare(b.name)), team = list.find((t) => String(t.id) === asked);
        if (!team || locked) return { ...view, board, players: { teams: list, picked: team ? { ...team, moves: null, schools: new Map() } : null } };
        // the names are a section under the board: without them the board is still shown, and not cached
        const more = await retrieveTransferNames(season, String(team.id)).catch((e) => { console.error(`ERROR while reading the ${season} transfers of team ${team.id}: ${e}`); return null; });
        if (!more) {
            uncacheable(Astro);
            return { ...view, board, players: { teams: list, picked: { ...team, moves: undefined, schools: new Map() } } };
        }
        // too many tackles name nobody before TACKLES_FIRST_SEASON, so none is shown for those seasons
        const stats = (s: number, of: typeof read.was) => (s < TACKLES_FIRST_SEASON ? { ...of, tackles: [] } : of);
        const moves = transferMoves(team.id, read, more.named, { before: stats(season - 1, read.was), now: stats(season, read.is) }, {
            before: new Set(more.before.map((t) => Number(t.team_id))), now: new Set(teams.map((t) => t.team_id)),
        });
        return { ...view, board, players: { teams: list, picked: { ...team, moves, schools: more.schools } } };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${season} transfer classes`, e) };
    }
}

export interface StylesProps {
    season: number; seasons: number[]; view: StyleView; sort: StyleSort;
    /** null: the read failed. undefined: too few teams have played enough yet */
    board: TeamStyles | null | undefined;
}
export async function prepareStyles(Astro: AstroGlobal): Promise<StylesProps> {
    const picked = styleView(Astro.url.searchParams.get('view'));
    const view = { ...seasonOf(Astro, STYLES_FIRST_SEASON), view: picked, sort: styleSort(picked, Astro.url.searchParams.get('sort')) };
    try {
        const read = await retrieveTeamStyles(view.season);
        return { ...view, board: held(Astro, read && teamStyles(read.rows, read.teams, read.games)) };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} offense styles`, e) };
    }
}

export interface BattlesProps {
    season: number; seasons: number[];
    /** null: the read failed. undefined: the season has no games yet */
    board: UnitBattles | null | undefined;
    /** the week the URL picks, else the one being played */
    week: BattleWeek | null;
}
export async function prepareBattles(Astro: AstroGlobal): Promise<BattlesProps> {
    const view = seasonOf(Astro, BATTLES_FIRST_SEASON);
    try {
        const read = await retrieveUnitBattles(view.season);
        const board = held(Astro, read && unitBattles(read.games, read.log, read.lastLog));
        const at = (key: string | null) => board?.weeks.find((w) => w.key === key);
        return { ...view, board, week: (board && (at(Astro.url.searchParams.get('week')) ?? at(board.current))) ?? null };
    } catch (e) {
        return { ...view, board: failed(Astro, `the ${view.season} unit battles`, e), week: null };
    }
}
