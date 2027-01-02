/**
 * Play Finder's one read: every play of one team's season, through sdv-db's GraphQL `games { plays }` (resources/sdv
 * requestSDVGraphQL). Server-side only: the API key never reaches the page.
 *
 * The document is fixed, and so is its size: one league, one season, one team, at most 25 games of 300 plays (7,525 rows; a
 * team's longest season is 17 college or 21 NFL games, a game's most plays about 230). The API prices that before it runs it and answers it
 * with two statements, the team's games and then their plays by game id, which is what the play tables are indexed on. No
 * filter of the page reaches the API. A league-wide or player-only search has no safe query yet: docs/play-finder-load-test.md.
 */
import { requestSDVGraphQL, type GraphQLResult } from '../../resources/sdv';
import { InvalidPayload } from '../../resources/sdv/response';
import type { FinderGame, FinderPlay, FinderSide, PlayLeague } from './filters';

export const PLAY_FINDER_GAMES = 25;
export const PLAY_FINDER_PLAYS = 300;
/** One read's budget; the API gives up on a query at 30 s. */
const TIMEOUT_MS = 20_000;
const HOUR = 60 * 60;

/** scripts/play-finder-load.mjs sends this same text (test/playFinder.test.ts holds the two together). */
export const PLAY_FINDER_DOCUMENT = `query PlayFinder($league: League!, $season: Int!, $team: ID!) {
  games(league: $league, filter: { season: { eq: $season }, teamId: { eq: $team }, completed: { eq: true } }, orderBy: START_DATE_ASC, first: ${PLAY_FINDER_GAMES}) {
    nodes {
      id week seasonType startDate neutralSite homeTeamId homeTeamName homeAbbreviation awayTeamId awayTeamName awayAbbreviation
      plays(first: ${PLAY_FINDER_PLAYS}) {
        nodes { number id period clock type text offenseTeamId down distance yardsToEndzone yardsGained homeScore awayScore scoringPlay isPass isRush isTurnover passerName rusherName receiverName epa wpBefore wpa }
        pageInfo { hasNextPage }
      }
    }
    pageInfo { hasNextPage }
  }
}`;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);
const numeric = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const idOf = (v: unknown): number | null => (typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

function list(value: unknown, what: string, limit: number, endpoint: string): Json[] {
    if (!isObject(value) || !Array.isArray(value.nodes) || !value.nodes.every(isObject) || !isObject(value.pageInfo)) throw new InvalidPayload(endpoint, `${what} is not a list`);
    // more than the caps hold: part of a season would read as all of it
    if (value.nodes.length > limit || value.pageInfo.hasNextPage !== false) throw new InvalidPayload(endpoint, `${what} go past the query's limit`);
    return value.nodes as Json[];
}

function decodePlay(p: Json, endpoint: string): FinderPlay {
    const number = numeric(p.number), period = numeric(p.period), id = text(p.id);
    if (number === null || period === null || id === null) throw new InvalidPayload(endpoint, 'a play has no id, number or period');
    return {
        number, id, period, clock: text(p.clock), type: text(p.type) ?? '', text: text(p.text), offense: idOf(p.offenseTeamId),
        down: numeric(p.down), distance: numeric(p.distance), toGoal: numeric(p.yardsToEndzone), yards: numeric(p.yardsGained),
        homeScore: numeric(p.homeScore), awayScore: numeric(p.awayScore), scoring: p.scoringPlay === true,
        pass: p.isPass === true, rush: p.isRush === true, turnover: p.isTurnover === true,
        passer: text(p.passerName), rusher: text(p.rusherName), receiver: text(p.receiverName),
        epa: numeric(p.epa), wpBefore: numeric(p.wpBefore), wpa: numeric(p.wpa),
    };
}

function decodeSide(g: Json, side: 'home' | 'away', endpoint: string): FinderSide {
    const id = idOf(g[`${side}TeamId`]);
    if (id === null) throw new InvalidPayload(endpoint, `a game has no ${side} team`);
    const name = text(g[`${side}TeamName`]) ?? text(g[`${side}Abbreviation`]) ?? String(id);
    return { id, name, abbreviation: text(g[`${side}Abbreviation`]) ?? name };
}

function decodeGames(data: unknown, endpoint: string): FinderGame[] {
    if (!isObject(data)) throw new InvalidPayload(endpoint, 'no answer');
    return list(data.games, 'games', PLAY_FINDER_GAMES, endpoint)
        // the NFL's preseason is in the schedule too
        .filter((g) => g.seasonType === 'regular' || g.seasonType === 'postseason')
        .map((g) => {
            const id = idOf(g.id);
            if (id === null) throw new InvalidPayload(endpoint, 'a game has no id');
            return {
                id, week: numeric(g.week), date: text(g.startDate), postseason: g.seasonType === 'postseason', neutral: g.neutralSite === true,
                home: decodeSide(g, 'home', endpoint), away: decodeSide(g, 'away', endpoint),
                plays: list(g.plays, 'plays', PLAY_FINDER_PLAYS, endpoint).map((p) => decodePlay(p, endpoint)),
            };
        });
}

/** Every finished game of a team's season with its plays, first game first. Throws when the API does not answer in full. */
export function teamSeasonPlays(league: PlayLeague, season: number, team: number, current: number): Promise<GraphQLResult<FinderGame[]>> {
    return requestSDVGraphQL(PLAY_FINDER_DOCUMENT, { league: league.toUpperCase(), season, team: String(team) }, {
        tables: league === 'nfl' ? [['nfl', 'espn_pbp'], ['nfl', 'espn_schedule']] : [['cfb', 'pbp'], ['cfb', 'schedule']],
        cacheTTL: season >= current ? 6 * HOUR : 7 * 24 * HOUR,
        timeoutMs: TIMEOUT_MS,
        decode: decodeGames,
    });
}
