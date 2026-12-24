import { BASKETBALL } from '../../../basketball/config';
import { shotsTable } from '../../../basketball/dashboards';
import { LEAGUES, type BasketballLeague, type League } from '../../../utils/league';

/** A read the code does not make plain yet: the Data API check fails an entry that carries it. */
export const UNKNOWN = 'unknown';

export interface FlagEvidence {
    /** the surfaces it renders on; 'site' for a page outside any league */
    leagues: (League | 'site')[];
    /** up to 4 sample pages with a real season, team, player or game; each is loaded at 390 px and at 1280 px */
    routes: string[];
    /**
     * Data API reads as '<schema>/<table>' (GET https://data.sportsdataverse.org/v1/<schema>/<table>), only the
     * reads this flag adds; [] when it adds none (see `sources`); [UNKNOWN] when the code does not say.
     * An endpoint that takes its own query and refuses `order=-season` (game_finder) is '<schema>/<table>?<query>':
     * the evidence job sends that query with `limit=1`, newest first, and grades the first row's season. `{season}` in
     * the query is the season the schema should hold on the day of the run. A table too large to sort unbounded (pbp)
     * is read as `?season={season}` instead: one season's rows, any of them.
     */
    reads: string[];
    /** Additional bounded checks for the exact route inputs. Keep the table freshness read too. */
    samples?: { read: string; season: number; filter: { team_id: number } | { player_id: number | string; season_type?: 'Regular Season' } | { wnba_player_id: number } | { game_id: number }; metrics: string[]; columns?: string[]; storyPeriods?: number }[];
    /** inputs that are not Data API tables: the processor, ESPN, static files, KV, R2 */
    sources?: string[];
    /** sportsdataverse-data release tags the reads depend on, where the code names one */
    releases?: string[];
    /** named reviews outside the automated checks; the card shows each as cleared or not */
    gates?: string[];
    /**
     * other flags that must also be on for this one to show on its sample routes, beyond the league namespace flags
     * (nba, wnba, mbb, wbb) that every basketball entry needs for its leagues
     */
    requires?: string[];
    /**
     * Both screenshot surfaces are withheld for these routes. Review their visuals privately.
     * 'plus': load `routes` signed in as the evidence job's test customer (scripts/lib/journey.mjs plusViewerRoutes),
     * for a Plus page at a public URL that has no teaser. Not for a board 'plus-teasers' teases, which is read as a guest.
     */
    viewer?: 'plus';
    /**
     * Both screenshot surfaces and the page's own text are withheld, as for 'plus', while the routes load as a guest: a page
     * the owner reviews privately. The card stays incomplete without its screenshots, so the approval is made outside the
     * Flags tab. The PR evidence job does not read this: keep the routes off a PR's `Evidence routes:` line by hand.
     */
    privateShots?: true;
    /** the rendered root the live check looks for; default [data-flag="<flag>"]; null when no preview viewer can see one */
    selector?: string | null;
    /** Page-specific roots, including negative controls anchored on a populated page. */
    selectors?: Record<string, string>;
    /** the PR that added the flag */
    prs: number[];
    /** PRs that carry evidence for it (screenshots, checks, draft promotions) */
    evidence?: number[];
    /** what is missing from this entry or must happen before promotion */
    todo?: string;
}

export const BB: BasketballLeague[] = ['nba', 'wnba', 'mbb', 'wbb'];
export const PRO: BasketballLeague[] = ['nba', 'wnba'];
export const COLLEGE: BasketballLeague[] = ['mbb', 'wbb'];

/** reads from a league's stats source (leagueSource: nba_stats, wnba_stats, mbb, wbb) */
export const stats = (tables: string[], leagues: BasketballLeague[] = BB) =>
    leagues.flatMap((l) => tables.map((t) => `${LEAGUES[l].sdvSchema}/${t}`));
/** reads from a league's ESPN-keyed games source (BASKETBALL[league].gamesSource: nba, wnba, mbb, wbb) */
export const games = (tables: string[], leagues: BasketballLeague[] = BB) =>
    leagues.flatMap((l) => tables.map((t) => `${BASKETBALL[l].gamesSource.schema}/${t}`));

/**
 * game_finder's probe, what the page asks by default (utils/gameFinder.ts finderQuery): player rows in the current
 * season, newest game first. The endpoint answers 400 to `order=-season`, and times out without a season range.
 */
export const FINDER_PROBE = 'unit=player&season_from={season}&season_to={season}&order=-game_date';
/** The same probe for head coaches: they come from their own tables, so a player read says nothing about them. */
export const FINDER_COACH_PROBE = FINDER_PROBE.replace('unit=player', 'unit=coach');

/**
 * The play-by-play probe, bounded to a season. Unbounded (`order=-season`), it sorts the whole table: on mbb.pbp that took
 * 30 s and answered 503 (2026-12-05), where `season=2027` answered in 0.2 s. The pages themselves read pbp by game id.
 */
const PBP_PROBE = 'pbp?season={season}';

/** what a league namespace's own pages read: the landing and teams index, a team or player dashboard, a final */
export const namespace = (l: BasketballLeague) => [...new Set([
    ...games(['schedule', PBP_PROBE, 'team_box', 'player_box', 'play_wp', 'game_team_rates', 'game_player_rates'], [l]),
    ...stats([shotsTable(l), 'shot_player_games', 'shot_season_players', 'shot_team_context', 'shot_league_context'], [l]),
    ...(COLLEGE.includes(l) ? stats(['schedule', 'shot_coverage', 'team_group_seasons', 'group_seasons'], [l]) : []),
])];

// sample pages: ids from merged PRs' evidence and committed walkthroughs, the game ids checked against ESPN on 2026-12-03
// (finals unless named otherwise; *_PREGAME are scheduled for 2027 and stay pregame until then)
export const NBA_TEAM = '/nba/team/1610612751?season=2027';
export const MBB_TEAM = '/mbb/team/150?season=2027';
export const WNBA_TEAM = '/wnba/team/1611661328?season=2026';
export const NBA_PLAYER = '/nba/players/1629029?season=2027';
export const NBA_PLAYER_2026 = '/nba/players/1629008?season=2026';
export const WNBA_PLAYER = '/wnba/players/1628932?season=2026';
export const NBA_FINAL = '/nba/game/401909088';
export const NBA_FINAL_2 = '/nba/game/401909834';
export const MBB_FINAL = '/mbb/game/401920536';
export const NBA_PREGAME = '/nba/game/401910696'; // 2027-03-10
export const MBB_PREGAME = '/mbb/game/401926127'; // 2027-02-13
export const CFB_FINAL = '/game/401856682';

export const BASKETBALL_SIGNOFF = 'design-owner-signoff';

/** ACC-2026-0374, 0383 and 0389: the college scatter's medians and logos, and the leaderboards' conference select */
export const CBB_INBOX_PR = 850;

/** the batch of #gop-inbox asks (G22-G26) */
export const GOP_INBOX_PR = 769;
