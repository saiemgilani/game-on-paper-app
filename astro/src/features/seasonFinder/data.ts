/**
 * The season finders' reads: sdv-db's GraphQL `playerSeasons` and `teamSeasons` (resources/sdv requestSDVGraphQL), one fixed
 * document each, with the whitelisted variables filters.ts builds. Server-side only: the API key never reaches the page.
 *
 * `playerSeasons` has no position and no conference filter, so those two are applied here after the read: the position from
 * each player's latest roster entry (the API's `player` link; about 1 college player in 22 changed position group),
 * the conference from the league's team seasons (a team's conference that season, so 2023 Oregon is Pac-12 and 2024 Oregon is
 * Big Ten). Such a search reads up to FINDER_READ_ROWS seasons in the sort's order and stops once
 * the page is full; `checked` says how far it got when that was not to the end.
 */
import { requestSDVGraphQL, type GraphQLResult } from '../../resources/sdv';
import { InvalidPayload } from '../../resources/sdv/response';
import { shortPosition } from '../../utils/compare';
import { finderConferences, finderStats, finderVariables, positionGroup, type FinderKind, type FinderLeague, type SeasonFinderFilter } from './filters';

/** Rows on the page; a CSV holds up to FINDER_READ_ROWS. */
export const FINDER_PAGE_ROWS = 200;
/** The API's largest page, and the most rows one search reads. */
const PAGE = 1000;
export const FINDER_READ_ROWS = 5000;
/** One search's budget over all its reads; the API gives up on a query at 30 s. */
const FINDER_TIMEOUT_MS = 20_000;
const HOUR = 60 * 60;

export interface FinderRow {
    season: number;
    /** player: the id the player page takes (null: no page). team: null */
    playerId: string | null;
    name: string;
    teamId: number | null;
    teamAbbr: string | null;
    position: string | null;
    conference: string | null;
    games: number | null;
    /** by URL key (filters.ts), as the API has them: a rate is a fraction */
    values: Record<string, number | null>;
}
export interface FinderResult {
    rows: FinderRow[];
    /** how many seasons match; null when only part of them was checked (a position or conference search that filled the page) */
    total: number | null;
    /** the first N seasons in the sort's order were checked and more were left; null when all were */
    checked: number | null;
    /** the API did not answer: an earlier answer to the same search */
    stale: boolean;
}

const fields = (kind: FinderKind) => [...new Set(Object.values(finderStats(kind, 'nfl')).map((s) => s.field))].join(' ');
const PLAYERS = `query SeasonFinderPlayers($league: League!, $filter: PlayerSeasonFilter!, $orderBy: PlayerSeasonOrderBy!, $first: Int!, $after: String, $count: Boolean!) {
  playerSeasons(league: $league, filter: $filter, orderBy: $orderBy, first: $first, after: $after) {
    nodes { season sourcePlayerId playerId playerName teamId teamAbbreviation ${fields('player')} player { position } }
    pageInfo { hasNextPage endCursor }
    totalCount @include(if: $count)
  }
}`;
const TEAMS = `query SeasonFinderTeams($league: League!, $filter: TeamSeasonFilter!, $orderBy: TeamSeasonOrderBy!, $first: Int!, $after: String, $count: Boolean!) {
  teamSeasons(league: $league, filter: $filter, orderBy: $orderBy, first: $first, after: $after) {
    nodes { season teamId teamName conference division ${fields('team')} team { school abbreviation } }
    pageInfo { hasNextPage endCursor }
    totalCount @include(if: $count)
  }
}`;
/** A conference's teams, season by season: 23 seasons of 18 teams is 414 rows, so one page holds any of them. */
const MEMBERS = `query SeasonFinderMembers($league: League!, $filter: TeamSeasonFilter!) {
  teamSeasons(league: $league, filter: $filter, orderBy: SEASON_ASC, first: ${PAGE}) {
    nodes { season teamId }
    pageInfo { hasNextPage endCursor }
  }
}`;
/** For the test that validates every document against the API's schema. */
export const FINDER_DOCUMENTS = [PLAYERS, TEAMS, MEMBERS];

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const numeric = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

interface Page { nodes: Json[]; endCursor: string | null; total: number | null }

/** `connection` of the answer: a list of rows with a season each, and a cursor when it says there is more. Anything else throws. */
function decodePage(connection: 'playerSeasons' | 'teamSeasons', count: boolean) {
    return (data: unknown, endpoint: string): Page => {
        const c = isObject(data) ? data[connection] : null;
        const info = isObject(c) ? c.pageInfo : null;
        const total = isObject(c) ? numeric(c.totalCount) : null;
        const more = isObject(info) && info.hasNextPage === true;
        const endCursor = more ? text(info.endCursor) : null;
        if (!isObject(c) || !Array.isArray(c.nodes) || !isObject(info) || (more && !endCursor) || (count && total === null)
            || !c.nodes.every((n) => isObject(n) && numeric(n.season) !== null)) {
            throw new InvalidPayload(endpoint, `the ${connection} answer is not a page of seasons`);
        }
        return { nodes: c.nodes, endCursor, total };
    };
}

function toRow(n: Json, kind: FinderKind, league: FinderLeague, stats: ReturnType<typeof finderStats>): FinderRow {
    const player = isObject(n.player) ? n.player : null;
    const team = isObject(n.team) ? n.team : null;
    const teamId = Number(n.teamId);
    const listed = text(player?.position);
    return {
        season: n.season as number,
        // an NFL player with no ESPN id is reached by the GSIS id (as Season Search links him)
        playerId: kind === 'player' ? text(n.playerId) ?? text(n.sourcePlayerId) : null,
        // the NFL's team names are abbreviations in this table; the team index has the full one
        name: (kind === 'player' ? text(n.playerName) : text(team?.school) ?? text(n.teamName)) ?? 'Unknown',
        teamId: Number.isInteger(teamId) && teamId > 0 ? teamId : null,
        teamAbbr: kind === 'player' ? text(n.teamAbbreviation) : text(team?.abbreviation),
        // "Unknown" is no position; a spelled-out college one is shortened as on Compare
        position: positionGroup(listed) ? shortPosition(listed) : null,
        conference: league === 'nfl' ? text(n.division) : text(n.conference),
        games: numeric(n.games),
        values: Object.fromEntries(Object.entries(stats).map(([key, s]) => [key, numeric(n[s.field])])),
    };
}

/**
 * Runs one search, `limit` rows at most. Throws when the API gives no answer and never answered this search before.
 * `current`: the season in progress, whose searches are held 6 hours; a finished span is held a week.
 */
export async function runSeasonFinder(f: SeasonFinderFilter, { kind, league, current }: { kind: FinderKind; league: FinderLeague; current: number }, limit = FINDER_PAGE_ROWS): Promise<FinderResult> {
    const stats = finderStats(kind, league);
    const deadline = Date.now() + FINDER_TIMEOUT_MS;
    const connection = kind === 'team' ? 'teamSeasons' : 'playerSeasons';
    const { filter, orderBy } = finderVariables(f, kind, league);
    const teamTable: [string, string] = [league, 'team_summaries'];
    const tables: [string, string][] = kind === 'team' ? [teamTable] : [[league, 'player_seasons_wide'], [league, league === 'nfl' ? 'espn_rosters' : 'rosters']];
    const options = () => ({ cacheTTL: f.to >= current ? 6 * HOUR : 7 * 24 * HOUR, timeoutMs: Math.max(deadline - Date.now(), 1) });
    const apiLeague = league.toUpperCase();
    let stale = false;

    const keep: ((n: Json) => boolean)[] = [];
    if (kind === 'player' && f.position) {
        keep.push((n) => positionGroup(isObject(n.player) ? text(n.player.position) : null) === f.position);
    }
    const conference = kind === 'player' ? finderConferences(league).find((c) => c.slug === f.conference) : undefined;
    if (conference) {
        const members = await requestSDVGraphQL(MEMBERS, {
            league: apiLeague, filter: { season: { gte: f.from, lte: f.to }, [conference.field]: { in: conference.values }, ...(f.team !== null ? { teamId: { eq: String(f.team) } } : {}) },
        }, { ...options(), tables: [teamTable], decode: decodePage('teamSeasons', false) });
        stale ||= members.stale;
        const pairs = new Set(members.data.nodes.map((n) => `${n.season}|${n.teamId}`));
        const ids = [...new Set(members.data.nodes.map((n) => String(n.teamId)))];
        if (ids.length === 0) return { rows: [], total: 0, checked: null, stale };
        filter.teamId = { in: ids };
        keep.push((n) => pairs.has(`${n.season}|${n.teamId}`));
    }

    const rows: FinderRow[] = [];
    let after: string | null = null, total: number | null = null, read = 0;
    do {
        const count: boolean = keep.length === 0 && after === null;
        const { data: page, stale: old }: GraphQLResult<Page> = await requestSDVGraphQL(kind === 'team' ? TEAMS : PLAYERS, {
            league: apiLeague, filter, orderBy, first: keep.length || limit > PAGE ? PAGE : limit, after, count,
        }, { ...options(), tables, decode: decodePage(connection, count) });
        stale ||= old;
        if (count) total = page.total;
        read += page.nodes.length;
        for (const n of page.nodes) if (keep.every((k) => k(n))) rows.push(toRow(n, kind, league, stats));
        after = page.endCursor;
    } while (after !== null && rows.length < limit && read < FINDER_READ_ROWS);

    return {
        rows: rows.slice(0, limit),
        total: keep.length ? (after === null ? rows.length : null) : total,
        checked: keep.length && after !== null ? read : null,
        stale,
    };
}
