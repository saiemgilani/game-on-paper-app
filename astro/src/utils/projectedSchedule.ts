/**
 * Behind 'cfb-projected-schedule' (CFBE-3): the college football team-season page's Schedule panel. Finals first, then
 * every game still to play with the site's pregame projection, the one the pregame page shows (resources/sdv.ts
 * calculatePredictedPointMargin / calculatePredictedWinProb on the two teams' season-to-date Net Adj EPA/Play from
 * team_summaries), and expected wins = the SUM of those win probabilities, never a count of the games the team is favoured in.
 *
 * The projected score is the one number with no fitted model behind it: the two teams' scoring averages to date set a total
 * (each side's points per game averaged with the other side's points allowed per game), split around the projected margin,
 * so the score always agrees with the margin. Walk-forward on 2024 and 2025 regular seasons (weeks 5-15, both teams >= 3
 * games, averages from earlier weeks only) that total's MAE was 12.94 / 12.54 points against 13.27 / 13.06 for the mean
 * total of the games to date (545 / 566 games), measured 2026-12-01 on the Data API's team_opponent_splits. sportsdataverse-py's
 * predict_total is not used: its constants were fit on the rating scale before the 2026-11-26 refit and want a blended pace.
 *
 * The NFL's (behind 'nfl-projected-schedule', ACC-2026-0361) is its pregame page's projection too: the NFL fit
 * (NFL_PREGAME_PREDICTION), whose slope is set by the fewer of the two teams' valid_games, and none until both have 4.
 * It shows no projected score: the scoring-average total above was measured on college games only.
 */
import { calculatePredictedPointMargin, calculatePredictedWinProb, type SDVGame, type SDVTeamOpponentSplit } from '../resources/sdv';
import type { League } from './league';

/** A game still unplayed this long after its start is not "to play": the schedule table keeps cancelled games unfinished. */
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** The team-season page's route cache (astro.config.mjs '/year/[...slug]'), the most a projection may be cached for. */
export const SEASON_PAGE_TTL_S = 3 * 24 * 60 * 60;
/** A render whose season read failed or held no ratings yet (the preseason) is retried after an hour. */
export const PROJ_RETRY_TTL_S = 60 * 60;
/** A game is final in the schedule table a few hours after kickoff; a projected game's page is re-rendered by then. */
const AFTER_KICKOFF_MS = 4 * 60 * 60 * 1000;
const MIN_TTL_S = 15 * 60;

/**
 * How long a page showing these projected games may be cached: until a few hours after the next kickoff, so a played
 * game does not keep its projection for the route's 3 days. A kickoff already past (a game in progress or awaiting its
 * final) re-renders every 15 minutes.
 */
export function projectionTtl(remaining: readonly { start: string }[], now: number): number {
    const next = Math.min(...remaining.map((g) => Date.parse(g.start)).filter(Number.isFinite));
    if (!Number.isFinite(next)) return SEASON_PAGE_TTL_S;
    return Math.max(MIN_TTL_S, Math.min(SEASON_PAGE_TTL_S, Math.floor((next + AFTER_KICKOFF_MS - now) / 1000)));
}

export type Site = 'vs' | 'at' | 'neutral';
/** games: the NFL's valid_games, which set its projection's slope (undefined for college, which has no such term) */
export interface ProjRating { net: number; rank: number | null; games?: number | null }
export interface ScoringAvg { pf: number; pa: number; games: number }
interface Row { gameId: number; week: number; post: boolean; site: Site; oppId: number; opponent: string }
interface FinalRow extends Row { teamScore: number; oppScore: number; result: 'W' | 'L' | 'T' }
interface RemainingRow extends Row {
    start: string;
    /** the opponent's season-to-date rating; null: not rated (an FCS opponent), so no projection (the NFL: also none
     *  while either team has fewer than 4 games) */
    opp: ProjRating | null;
    /** the team's projected margin, points (positive: projected to win by) */
    margin: number | null;
    /** the team's win probability, 0-1 */
    p: number | null;
    /** null without both teams' scoring averages, or when the margin outruns the total */
    score: { team: number; opp: number } | null;
}
export interface ProjectedSchedule {
    finals: FinalRow[];
    remaining: RemainingRow[];
    wins: number; losses: number; ties: number;
    /** Σp over the remaining games with a projection */
    expectedWins: number;
    /** remaining games with a projection, and without one */
    projected: number; unprojected: number;
    /** neither final nor still to play (cancelled, or left unfinished in the table) */
    notPlayed: number;
}

/** team_summaries rows (season-wide) to team id -> Net Adj EPA/Play and its rank (and the NFL's valid_games, when read); a row without a rating is left out. */
export function ratingsByTeam(rows: readonly { team_id?: number | string; net_adj_epa?: number | null; net_adj_epa_rank?: number | null; valid_games?: number | null }[]): Map<string, ProjRating> {
    const m = new Map<string, ProjRating>();
    const disputed = new Set<string>();
    for (const r of rows) {
        if (r.team_id == null || r.net_adj_epa == null || !Number.isFinite(r.net_adj_epa)) continue;
        const id = String(r.team_id);
        if (disputed.has(id)) continue;
        const count = r.valid_games == null ? NaN : Number(r.valid_games);
        const games = Number.isSafeInteger(count) && count >= 0 ? count : null;
        const rating = { net: r.net_adj_epa, rank: r.net_adj_epa_rank ?? null, ...('valid_games' in r ? { games } : {}) };
        const prior = m.get(id);
        if (prior && (prior.net !== rating.net || prior.games !== rating.games || prior.rank !== rating.rank)) {
            disputed.add(id);
            m.delete(id);
        } else m.set(id, rating);
    }
    return m;
}

/** The season's team_opponent_splits to team id -> points for and against per game, over the games with both scores. */
type ScoringSplit = Pick<SDVTeamOpponentSplit, 'game_id' | 'team_id' | 'opponent_id' | 'points_for' | 'points_against'>;
export function scoringAverages(rows: readonly ScoringSplit[]): Map<string, ScoringAvg> {
    // A team can play the same opponent twice. Only repeated game IDs
    // indicate overlap, and conflicting copies cannot establish a score.
    const games = new Map<string, ScoringSplit | null>();
    for (const r of rows) {
        if (r.points_for == null || r.points_against == null || !Number.isSafeInteger(r.points_for)
            || !Number.isSafeInteger(r.points_against) || r.points_for < 0 || r.points_against < 0) continue;
        const key = r.team_id + ':' + r.game_id;
        const prior = games.get(key);
        if (prior === undefined) games.set(key, r);
        else if (prior && (prior.opponent_id !== r.opponent_id || prior.points_for !== r.points_for
            || prior.points_against !== r.points_against)) games.set(key, null);
    }
    const sums = new Map<string, ScoringAvg>();
    for (const r of games.values()) {
        if (r?.points_for == null || r.points_against == null) continue;
        const s = sums.get(String(r.team_id)) ?? { pf: 0, pa: 0, games: 0 };
        s.pf += r.points_for; s.pa += r.points_against; s.games++;
        sums.set(String(r.team_id), s);
    }
    return new Map([...sums].map(([k, s]) => [k, { pf: s.pf / s.games, pa: s.pa / s.games, games: s.games }]));
}

/** The team's projected score: the matchup's average total, split around its margin. */
export function projectedScore(margin: number, us: ScoringAvg | undefined, them: ScoringAvg | undefined): { team: number; opp: number } | null {
    if (!us || !them) return null;
    const total = (us.pf + them.pa) / 2 + (them.pf + us.pa) / 2;
    const team = (total + margin) / 2, opp = (total - margin) / 2;
    return opp < 0 || team < 0 ? null : { team, opp };
}

/**
 * The panel's rows, or null when the team has no rating this season (not FBS, or no summaries yet) or the table holds no
 * game of it. `now` is epoch ms. (A failed schedule read never gets here: routes/seasonTeam.ts drops the panel.)
 */
export function projectedSchedule(events: readonly SDVGame[], teamId: string, ratings: ReadonlyMap<string, ProjRating>, scoring: ReadonlyMap<string, ScoringAvg> | null, now: number, league: League = 'cfb'): ProjectedSchedule | null {
    const nfl = league === 'nfl';
    const us = ratings.get(teamId);
    if (!us || events.length === 0) return null;
    const out: ProjectedSchedule = { finals: [], remaining: [], wins: 0, losses: 0, ties: 0, expectedWins: 0, projected: 0, unprojected: 0, notPlayed: 0 };
    // Schedule reads can overlap. Count the same game once, but withhold
    // the season total if we cannot tell which version is correct.
    const unique = new Map<string, SDVGame>();
    const fields = ['season', 'week', 'season_type', 'start_date', 'neutral_site', 'completed', 'home_id', 'away_id', 'home_points', 'away_points'] as const;
    let season: number | undefined;
    for (const game of events) {
        if ((String(game.home_id) === teamId) === (String(game.away_id) === teamId)) continue;
        if (!Number.isFinite(Date.parse(game.start_date))) return null;
        if (season !== undefined && game.season !== season) return null;
        season = game.season;
        const key = String(game.game_id);
        const prior = unique.get(key);
        if (prior && fields.some(k => game[k] !== prior[k])) return null;
        unique.set(key, game);
    }
    if (!unique.size) return null;
    for (const g of [...unique.values()].sort((a, b) => Date.parse(a.start_date) - Date.parse(b.start_date))) {
        const home = String(g.home_id) === teamId;
        const neutral = g.neutral_site === true;
        const base: Row = {
            gameId: g.game_id, week: g.week, post: g.season_type === 'postseason', site: neutral ? 'neutral' : home ? 'vs' : 'at',
            oppId: home ? g.away_id : g.home_id, opponent: home ? g.away_team : g.home_team,
        };
        const start = Date.parse(g.start_date);
        // a final is one that had started by `now` too, so a past season can be replayed as of a date (the golden test)
        if (g.completed === true && start <= now) {
            if (g.home_points == null || g.away_points == null || !Number.isSafeInteger(g.home_points)
                || !Number.isSafeInteger(g.away_points) || g.home_points < 0 || g.away_points < 0) return null;
            const teamScore = home ? g.home_points : g.away_points, oppScore = home ? g.away_points : g.home_points;
            const result = teamScore > oppScore ? 'W' : teamScore < oppScore ? 'L' : 'T';
            if (result === 'W') out.wins++; else if (result === 'L') out.losses++; else out.ties++;
            out.finals.push({ ...base, teamScore, oppScore, result });
            continue;
        }
        if (!(start >= now - STALE_AFTER_MS)) { out.notPlayed++; continue; }
        const opp = ratings.get(String(base.oppId)) ?? null;
        // the pregame page's projection is home minus away; turned to the team's side
        // the NFL's slope follows the fewer games of the two (PreGamePage.astro nflGamesPlayed); a missing count is none
        const gamesPlayed = nfl && opp ? (us.games == null || opp.games == null ? null : Math.min(us.games, opp.games)) : undefined;
        const homeMargin = opp && (!nfl || gamesPlayed != null) ? calculatePredictedPointMargin(home ? opp.net : us.net, home ? us.net : opp.net, neutral, league, gamesPlayed) : null;
        const margin = homeMargin == null ? null : home ? homeMargin : -homeMargin;
        const p = margin == null ? null : calculatePredictedWinProb(margin, league);
        if (p == null) out.unprojected++; else { out.projected++; out.expectedWins += p; }
        out.remaining.push({ ...base, start: g.start_date, opp, margin, p, score: margin == null || !scoring || nfl ? null : projectedScore(margin, scoring.get(teamId), scoring.get(String(base.oppId))) });
    }
    return out;
}

const games = (n: number) => `${n} game${n === 1 ? '' : 's'}`;
export const recordOf = (s: Pick<ProjectedSchedule, 'wins' | 'losses' | 'ties'>) => `${s.wins}-${s.losses}${s.ties ? `-${s.ties}` : ''}`;

/** The Super Bowl is the second Sunday of February at the latest (the 14th, late evening Eastern). */
const nflSeasonOver = (season: number, now: number) => now >= Date.UTC(season + 1, 1, 16);

/**
 * The panel's lead sentence: the record, and with games to play, Σp and the projected season total. An NFL playoff game
 * enters the schedule table once its matchup is set, so until the season is over a team with nothing listed may still
 * have a game to come (a bye, or a winner awaiting its opponent): it has "no game scheduled", it has not "finished".
 */
export function scheduleSummary(team: string, s: ProjectedSchedule, league: League = 'cfb', at?: { season: number; now: number }): string {
    // the NFL's record is read as the regular season's, so one that counts playoff games says so
    const playoffs = league === 'nfl' && [...s.finals, ...s.remaining].some((r) => r.post) ? ', playoffs included' : '';
    if (s.remaining.length === 0) {
        return league === 'nfl' && at && !nflSeasonOver(at.season, at.now)
            ? `${team} is ${recordOf(s)}${playoffs}, with no game scheduled.`
            : `${team} finished ${recordOf(s)}${playoffs}.`;
    }
    const left = `${team} is ${recordOf(s)} with ${games(s.remaining.length)} to play.`;
    const one = s.unprojected === 1;
    // an NFL game goes unprojected while a side has no rating (or game count) yet or fewer than 4 rated games
    const unrated = !s.unprojected ? ''
        : league === 'nfl' ? ` ${games(s.unprojected)} ${one ? 'has' : 'have'} no projection, since a team in ${one ? 'it' : 'them'} has no rating yet or fewer than 4 rated games, and ${one ? 'is' : 'are'} not counted.`
        : ` ${games(s.unprojected)} against an unrated opponent ${one ? 'has' : 'have'} no projection and ${one ? 'is' : 'are'} not counted.`;
    if (!s.projected) return `${left}${unrated}`;
    // with an unrated game left, the total is said to leave it out: it is not a season projection then
    const total = `${(s.wins + s.expectedWins).toFixed(1)} wins${s.unprojected ? ` before the ${league === 'nfl' ? 'unprojected' : 'unrated'} ${one ? 'game' : 'games'}` : ''}`;
    return `${left} Expected wins in the ${games(s.projected)} with a projection: ${s.expectedWins.toFixed(2)}, the sum of the win probabilities, for a projected ${total}${playoffs}.${unrated}`;
}
