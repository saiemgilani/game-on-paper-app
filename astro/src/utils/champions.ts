/**
 * Champions history (S13, behind 'champions'): each season's title game and its winner, read from the
 * Data API's schedule tables (resources/champions.ts) and picked here. Kept free of the Data API client
 * so the middleware can import the path gate.
 *
 * College football, from the schedule's postseason rows (`cfb.schedule`, season_type_id 3):
 * - 2014 on: the row the producer tags `playoff_competition = 'cfp'`, `playoff_round = 'championship'`.
 * - 2004-2013 (the BCS): the `playoff_*` columns are CFP-only, so the title game is the row whose ESPN
 *   note names it ("FEDEX BCS NATIONAL CHAMPIONSHIP GAME", 2006 and 2008-2013). The note does not name it
 *   in three seasons, read off the live table 2026-12-15: 2004 and 2005 were hosted by a bowl in the BCS
 *   rotation and the note names only the bowl ("ORANGE BOWL", "The Rose Bowl Game presented by Citi"),
 *   and 2007's game has no note at all. Those three are pinned by game id (BCS_TITLE_GAME_PINS).
 * NFL: the Super Bowl as nflverse's schedule marks it (`nfl.schedule`, game_type 'SB'), joined through its
 * `espn` event id to the ESPN-keyed postseason row (`nfl.espn_schedule`), which carries the ESPN team ids
 * the site's team pages use. ESPN's NFL schedule has no note column.
 *
 * Nothing is guessed: a season with no title-game row, two of them, one not yet final, a tie, or (NFL) a
 * Super Bowl with no ESPN row or a different score there, yields no row.
 */

export const CHAMPIONS_FLAG = 'champions';
export type ChampionsLeague = 'cfb' | 'nfl';

/** What the Seasons menu, the breadcrumb and the title call the page. The NFL's is "Super Bowls": every row is one (owner 2026-12-23, ACC-2026-0456). */
export const championsLabel = (league: string): string => (league === 'nfl' ? 'Super Bowls' : 'Champions');

/** The first season of the College Football Playoff; before it, the BCS. */
export const CFP_FIRST_SEASON = 2014;

/** The `cfb.schedule` columns the page reads (postseason rows, season_type_id 3). */
export const CFB_COLUMNS = 'game_id,season,completed,home_id,home_team,home_abbreviation,home_points,'
    + 'away_id,away_team,away_abbreviation,away_points,notes,playoff_competition,playoff_round';
/** The `nfl.schedule` (nflverse) columns: its Super Bowl rows. */
export const NFL_SUPER_BOWL_COLUMNS = 'season,game_id,game_type,espn,home_team,away_team,home_score,away_score';
/** The `nfl.espn_schedule` columns (postseason rows, season_type_id 3). */
export const NFL_POSTSEASON_COLUMNS = 'game_id,season,completed,home_id,home_team,home_abbreviation,home_points,'
    + 'away_id,away_team,away_abbreviation,away_points,nflverse_game_id';

/** A postseason row of `cfb.schedule` or `nfl.espn_schedule`, as the page selects it. */
export interface PostseasonRow {
    game_id: number | string;
    season: number;
    completed: boolean | null;
    home_id: number | string | null;
    home_team: string | null;
    home_abbreviation: string | null;
    home_points: number | null;
    away_id: number | string | null;
    away_team: string | null;
    away_abbreviation: string | null;
    away_points: number | null;
    /** college only: ESPN's game note (the bowl's name) */
    notes?: string | null;
    /** college only, CFP seasons: 'cfp' */
    playoff_competition?: string | null;
    /** college only, CFP seasons: 'first_round' | 'quarterfinal' | 'semifinal' | 'championship' */
    playoff_round?: string | null;
    /** NFL only: the nflverse game id, e.g. 2024_22_KC_PHI */
    nflverse_game_id?: string | null;
}

/** A `nfl.schedule` (nflverse) row. */
export interface SuperBowlRow {
    season: number;
    /** the nflverse game id */
    game_id: string;
    game_type: string;
    /** the ESPN event id */
    espn: string | number | null;
    home_team: string | null;
    away_team: string | null;
    home_score: number | null;
    away_score: number | null;
}

export interface TitleTeam {
    id: string;
    name: string;
    abbr: string;
    score: number;
}

export interface TitleGame {
    season: number;
    gameId: string;
    /** the game's name, e.g. 'CFP National Championship', 'Orange Bowl', 'Super Bowl' */
    game: string;
    winner: TitleTeam;
    loser: TitleTeam;
    /** a fact the row needs beside the result */
    note?: string;
}

/**
 * The BCS title games whose ESPN note does not name them (checked against the live `cfb.schedule` 2026-12-15, and the
 * BCS's own list of title games): a pinned season takes its pinned game only.
 */
export const BCS_TITLE_GAME_PINS: Readonly<Record<number, { gameId: string; game: string; note?: string }>> = {
    // note "ORANGE BOWL": USC 55, Oklahoma 19 (January 4, 2005). The BCS vacated USC's title in June 2011; the AP's stands.
    2004: { gameId: '250040030', game: 'Orange Bowl', note: 'BCS title vacated in 2011 (the AP title stands)' },
    // note "The Rose Bowl Game presented by Citi": Texas 41, USC 38 (January 4, 2006)
    2005: { gameId: '260040030', game: 'Rose Bowl' },
    // no note: LSU 38, Ohio State 24 in New Orleans (January 7, 2008)
    2007: { gameId: '280070194', game: 'BCS National Championship' },
};

const BCS_NOTE = /\bBCS NATIONAL CHAMPIONSHIP\b/i;

/** The row's title-game name when it is its season's college title game, else null. */
export function cfbTitleGameName(r: PostseasonRow): string | null {
    if (r.season >= CFP_FIRST_SEASON) {
        return r.playoff_competition === 'cfp' && r.playoff_round === 'championship' ? 'CFP National Championship' : null;
    }
    const pin = BCS_TITLE_GAME_PINS[r.season];
    if (pin) return String(r.game_id) === pin.gameId ? pin.game : null;
    return BCS_NOTE.test(r.notes ?? '') ? 'BCS National Championship' : null;
}

const team = (r: PostseasonRow, side: 'home' | 'away'): TitleTeam => (side === 'home'
    ? { id: String(r.home_id), name: r.home_team ?? '', abbr: r.home_abbreviation ?? r.home_team ?? '', score: r.home_points as number }
    : { id: String(r.away_id), name: r.away_team ?? '', abbr: r.away_abbreviation ?? r.away_team ?? '', score: r.away_points as number });

/** The final with a winner, as a TitleGame; null when it is not final, a score is missing, or it was a tie. */
function decided(r: PostseasonRow, game: string, note?: string): TitleGame | null {
    if (r.completed !== true || r.home_points == null || r.away_points == null || r.home_id == null || r.away_id == null) return null;
    if (r.home_points === r.away_points) return null;
    // ids are ESPN's numbers; anything else never reaches a link or DarkModeLogos' CSS
    if (![r.game_id, r.home_id, r.away_id].every((id) => /^\d+$/.test(String(id)))) return null;
    const [winner, loser] = r.home_points > r.away_points ? [team(r, 'home'), team(r, 'away')] : [team(r, 'away'), team(r, 'home')];
    return { season: r.season, gameId: String(r.game_id), game, winner, loser, ...(note ? { note } : {}) };
}

/** One row per season with exactly one decided title game, newest first. */
function perSeason(candidates: { row: PostseasonRow; game: string; note?: string }[]): TitleGame[] {
    const bySeason = new Map<number, { row: PostseasonRow; game: string; note?: string }[]>();
    for (const c of candidates) bySeason.set(c.row.season, [...(bySeason.get(c.row.season) ?? []), c]);
    const out: TitleGame[] = [];
    for (const [, list] of bySeason) {
        if (list.length !== 1) continue; // two title games in one season is a data problem, not a pick
        const g = decided(list[0].row, list[0].game, list[0].note);
        if (g) out.push(g);
    }
    return out.sort((a, b) => b.season - a.season);
}

/** College football's title games from the schedule's postseason rows. */
export function cfbTitleGames(rows: PostseasonRow[]): TitleGame[] {
    const candidates: { row: PostseasonRow; game: string; note?: string }[] = [];
    for (const row of rows) {
        const game = cfbTitleGameName(row);
        if (game) candidates.push({ row, game, note: BCS_TITLE_GAME_PINS[row.season]?.note });
    }
    return perSeason(candidates);
}

/**
 * The NFL's Super Bowls: each nflverse 'SB' row joined to its ESPN postseason row by ESPN event id. The ESPN row must
 * carry the nflverse row's season, game id and score (the pair of scores: the two sources may disagree on which side
 * of a neutral-site game is home), so a mismatched join yields no row rather than another game. An ESPN id listed
 * twice is no join at all.
 */
export function nflTitleGames(postseason: PostseasonRow[], superBowls: SuperBowlRow[]): TitleGame[] {
    const byEspnId = new Map<string, PostseasonRow | null>();
    for (const r of postseason) {
        const id = String(r.game_id);
        byEspnId.set(id, byEspnId.has(id) ? null : r);
    }
    const scores = (a: number | null, b: number | null) => [a, b].sort((x, y) => (x ?? -1) - (y ?? -1)).join('-');
    const candidates: { row: PostseasonRow; game: string }[] = [];
    for (const sb of superBowls) {
        if (sb.game_type !== 'SB' || sb.espn == null) continue;
        const row = byEspnId.get(String(sb.espn));
        if (!row || row.season !== sb.season || row.nflverse_game_id !== sb.game_id) continue;
        if (sb.home_score == null || sb.away_score == null) continue;
        if (scores(row.home_points, row.away_points) !== scores(sb.home_score, sb.away_score)) continue;
        candidates.push({ row, game: 'Super Bowl' });
    }
    return perSeason(candidates);
}

/**
 * The month (0-based, UTC) by whose first day each league's final has been played: the CFP's in January (the latest
 * so far January 20), the Super Bowl in February (the latest so far February 13).
 */
const FINAL_PLAYED_BY_MONTH: Record<ChampionsLeague, number> = { cfb: 1, nfl: 2 };

/** The newest season whose title game has been played by `now`: from February 1 (CFB) or March 1 (NFL), last year's. */
export function newestPlayedSeason(league: ChampionsLeague, now: number): number {
    const d = new Date(now);
    return d.getUTCMonth() >= FINAL_PLAYED_BY_MONTH[league] ? d.getUTCFullYear() - 1 : d.getUTCFullYear() - 2;
}

/**
 * The seasons from `first` through the newest one played (newestPlayedSeason, or the newest row if later) that have no
 * row: each is a title game the data should hold (every season has one) but that no rule could pick. The season still
 * being played is never in it.
 */
export function missingSeasons(league: ChampionsLeague, games: TitleGame[], first: number, now: number = Date.now()): number[] {
    const shown = new Set(games.map((g) => g.season));
    const newest = Math.max(newestPlayedSeason(league, now), ...shown);
    const out: number[] = [];
    for (let s = first; s <= newest; s++) if (!shown.has(s)) out.push(s);
    return out;
}

export function isChampionsPath(pathname: string): boolean {
    return /^(\/nfl)?\/history\/champions\/?$/.test(pathname);
}
