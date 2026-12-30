/**
 * The season finders' reads: sdv-db's GraphQL `playerSeasons` and `teamSeasons` (resources/sdv requestSDVGraphQL), one fixed
 * document each, with the whitelisted variables filters.ts builds. Server-side only: the API key never reaches the page.
 *
 * The API does all the filtering. A position is the player's latest roster listing (about 1 college player in 22 changed position
 * group), a conference the team's that season (2023 Oregon is Pac-12 and 2024 Oregon is Big Ten).
 */
import { requestSDVGraphQL, type GraphQLResult } from '../../resources/sdv';
import { InvalidPayload } from '../../resources/sdv/response';
import { shortPosition } from '../../utils/compare';
import { finderStats, finderVariables, positionGroup, type FinderKind, type FinderLeague, type SeasonFinderFilter } from './filters';

/** Rows on the page; a CSV holds every season that matches. */
export const FINDER_PAGE_ROWS = 200;
/** The API's largest page. */
const PAGE = 1000;
/** One read's budget; the API gives up on a query at 30 s. */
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
    /** how many seasons match (0 on a page that did not ask) */
    total: number;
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
/** For the test that validates every document against the API's schema. */
export const FINDER_DOCUMENTS = [PLAYERS, TEAMS];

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
 * One search, a page of `first` rows at a time, to the end. Throws when the API gives no answer and never answered this before.
 * `current`: the season in progress, whose searches are held 6 hours; a finished span is held a week.
 */
export async function* seasonPages(f: SeasonFinderFilter, { kind, league, current }: { kind: FinderKind; league: FinderLeague; current: number }, first = PAGE, count = false): AsyncGenerator<FinderResult> {
    const stats = finderStats(kind, league);
    const connection = kind === 'team' ? 'teamSeasons' : 'playerSeasons';
    const { filter, orderBy } = finderVariables(f, kind, league);
    const teamTable: [string, string] = [league, 'team_summaries'];
    const tables: [string, string][] = kind === 'team' ? [teamTable]
        : [[league, 'player_seasons_wide'], [league, league === 'nfl' ? 'espn_rosters' : 'rosters'], ...(f.conference ? [teamTable] : [])];
    const seen = new Set<string>();
    let after: string | null = null;
    do {
        const { data: page, stale }: GraphQLResult<Page> = await requestSDVGraphQL(kind === 'team' ? TEAMS : PLAYERS, {
            league: league.toUpperCase(), filter, orderBy, first, after, count: count && after === null,
        }, { cacheTTL: f.to >= current ? 6 * HOUR : 7 * 24 * HOUR, timeoutMs: FINDER_TIMEOUT_MS, tables, decode: decodePage(connection, count && after === null) });
        // Stop cycles of any length before emitting another copy of a page.
        if (page.endCursor !== null) {
            if (seen.has(page.endCursor)) throw new InvalidPayload('/v1/graphql', 'season pagination repeated a cursor');
            seen.add(page.endCursor);
        }
        yield { rows: page.nodes.map((n) => toRow(n, kind, league, stats)), total: page.total ?? 0, stale };
        after = page.endCursor;
    } while (after !== null);
}

/** The page's own search: its first rows and how many seasons match in all. */
export async function runSeasonFinder(f: SeasonFinderFilter, at: { kind: FinderKind; league: FinderLeague; current: number }): Promise<FinderResult> {
    const { value } = await seasonPages(f, at, FINDER_PAGE_ROWS, true).next();
    return value as FinderResult;
}
