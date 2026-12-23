/**
 * The game finder's read (BB-G57; every league, ACC-2026-0355): sdv-db's `/v1/<league>/game_finder` (BB-D41) over the league's
 * ESPN-keyed player_box / team_box (basketball: BASKETBALL[league].gamesSource; football: the league's own schema, whose ESPN
 * boxes the route folds). Every count is the route's: `count` (every matching game), `entities` and the games-per-player (or
 * per-team, per-coach) `counts`; `data` holds the first rows only.
 */
import { BASKETBALL } from '../../basketball/config';
import { isBasketball, leagueSource, type League } from '../../utils/league';
import { retrieveBodyFrom } from '../../resources/sdv';

interface FinderRow {
    game_id: number;
    season: number;
    season_type: number;
    game_date: string;
    team_id: number;
    team_abbreviation: string | null;
    team_display_name: string | null;
    team_winner: boolean | null;
    team_score: number | null;
    opponent_team_id: number;
    opponent_team_abbreviation: string | null;
    opponent_team_score: number | null;
    home_away: 'home' | 'away' | null;
    /** football: the schedule's week */
    week?: number | null;
    /** player unit only */
    athlete_id?: number;
    athlete_display_name?: string | null;
    starter?: boolean | null;
    /** coach unit only: the stats.nba.com / stats.wnba.com coach id, the stats.ncaa.org person id (college basketball), or the coach's name (football) */
    coach_id?: number | string;
    coach?: string | null;
    /** NBA / WNBA player unit: the stats person id the player pages key on; null when the crosswalk has no pair */
    stats_player_id?: string | null;
    [stat: string]: unknown;
}

interface FinderCount { id: number | string; name: string | null; games: number; stats_player_id?: string | null }

export interface FinderBody {
    league: League;
    unit: 'player' | 'team' | 'coach';
    count: number;
    entities: number;
    counts: FinderCount[];
    data: FinderRow[];
}

/** The route answers in well under a second over a season; a wide range scans more, so past this the page says unavailable. */
const FINDER_TIMEOUT_MS = 15_000;
/** The boxes move with the nightly ingest. */
const TTL = 60 * 60;

/** Strict: a failed read, or an answer without the totals and counts the page prints, throws (the page's 503). */
export async function retrieveGameFinder(league: League, query: Record<string, string>): Promise<FinderBody> {
    const source = isBasketball(league) ? BASKETBALL[league].gamesSource : leagueSource(league);
    const body = await retrieveBodyFrom<FinderBody>(source, 'game_finder', query, TTL, FINDER_TIMEOUT_MS);
    if (typeof body.count !== 'number' || typeof body.entities !== 'number' || !Array.isArray(body.counts)) throw new Error('game finder: no totals or counts in the response');
    return body;
}
