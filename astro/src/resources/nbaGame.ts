// One game, one shape, two sources. The adapters rename and group; the numbers are Python's
// (sportsdataverse.nba.nba_game_page), live through the processor or nightly through sdv-db.
import type { GameStory } from '../utils/gameStory';
import type { ESPNGameHeader } from './espn';
import type { GameSituationalRow } from './teamGrid';
import type { ProcessedGame } from './python';
import { regulationFor, type PeriodKind, type Regulation } from '../basketball/config';
import type { MappedStint } from './gameStints';
import type { WpLensRow } from '../utils/wpLenses';
import type { BasketballLeague } from '../utils/league';
import { wnbaEraTricode } from '../nba/data/wnbaTeams';

/** A count the source did not report stays null; the page renders a dash, never an invented 0. */
export interface NbaTeamBox {
    team_id: number | null; team_score: number | null; field_goals_made: number | null; field_goals_attempted: number | null
    three_point_field_goals_made: number | null; three_point_field_goals_attempted: number | null
    free_throws_made: number | null; free_throws_attempted: number | null
    offensive_rebounds: number | null; defensive_rebounds: number | null; total_rebounds: number | null
    assists: number | null; steals: number | null; blocks: number | null; turnovers: number | null; team_turnovers: number | null; total_turnovers: number | null; fouls: number | null
    fast_break_points: string | null; points_in_paint: string | null; largest_lead: string | null
}

/** A rate that cannot be computed (a zero denominator) stays null; the page renders a dash, never 0 or NaN. */
export interface NbaTeamRates {
    efg_pct: number | null; tov_pct: number | null; orb_pct: number | null; ft_rate: number | null
    possessions: number | null; off_rtg: number | null; def_rtg: number | null; pace: number | null
    total_turnovers: number | null; game_minutes: number | null
}

export interface NbaPlayerRow {
    athlete_id: number; name: string; short_name: string | null; headshot: string | null; position: string | null; jersey: string | null
    starter: boolean; did_not_play: boolean; reason: string | null; ejected: boolean
    minutes: number | null; points: number | null; rebounds: number | null; assists: number | null
    steals: number | null; blocks: number | null; turnovers: number | null
    fg: string; fg3: string; ft: string; plus_minus: string | null; ts_pct: number | null; usg_pct: number | null
    /** sdv-py's BB-D31 player splits, counted from the plays: the processor only (live or un-ingested), as NbaSide.splits */
    split?: NbaPlayerSplit
}

/** The BB-D31 player split columns BB-G34's views read. `est_possessions` is a minutes-share estimate, not an on-court count. */
export interface NbaPlayerSplit {
    est_possessions: number | null; fgm: number | null; assisted_share: number | null
    rim_fga: number | null; rim_fgm: number | null; rim_assisted_share: number | null
    fg3a: number | null; fg3m: number | null; fg3_assisted_share: number | null
    tov: number | null; live_tov: number | null
    pts_per100: number | null; ast_per100: number | null; reb_per100: number | null; tov_per100: number | null
}
const SPLIT_KEYS = ['est_possessions', 'fgm', 'assisted_share', 'rim_fga', 'rim_fgm', 'rim_assisted_share', 'fg3a', 'fg3m', 'fg3_assisted_share',
    'tov', 'live_tov', 'pts_per100', 'ast_per100', 'reb_per100', 'tov_per100'] as const satisfies readonly (keyof NbaPlayerSplit)[]

export interface NbaPlay {
    id: string; n: number; period: number; clock: string; secondsRemaining: number | null
    homeScore: number; awayScore: number; teamId: number | null; text: string; typeText: string | null
    scoringPlay: boolean; scoreValue: number; shootingPlay: boolean; athleteId: number | null
    /** the play's second athlete: on a made field goal, the assister (BB-G35's assist web); null when the feed sends none */
    athleteId2: number | null
    homeWinProb: number | null; wpDelta: number | null; wpRegime: 'reg' | 'ot'; xLegacy: number | null; yLegacy: number | null
    /** the game's opening play as played, whatever ESPN numbered it: its wpDelta is measured from the pregame prior (isSettle) */
    opening?: true
}

export interface NbaSide {
    team: { id: string; abbreviation: string; displayName: string; location: string; name: string; color?: string | null; alternateColor?: string | null; logo?: string | null }
    score: number | null; winner: boolean; records: string | null; linescores: (number | null)[]
    box: NbaTeamBox | null; rates: NbaTeamRates | null; players: NbaPlayerRow[]
    /** sdv-py's BB-D31 team splits, counted from the plays: the processor only (live or un-ingested), absent otherwise and in a payload cached before them */
    splits?: NbaTeamSplits
    /** sdv-py's BB-D40 expected points (team_game_expected): the processor's (live or un-ingested) or a Data API final's
     *  {lg}.game_team_expected row (routes/basketball/game.ts); absent before the tip, in an older payload and for a season
     *  not built. Its expected columns are null when the processor could not read the league's shot cells. */
    expected?: NbaTeamExpected
    /** a Data API final with no splits (BB-G33 review Q23): sdv-db's situational_team_games rows of the side, every family
     *  (routes/basketball/game.ts); absent otherwise and when the producer has no row */
    situational?: GameSituationalRow[]
}

/** The BB-D31 team split columns the page reads: BB-G32's counted possessions and BB-G33's possession factors. */
export const TEAM_SPLIT_KEYS = [
    'points', 'possessions', 'ppp', 'avg_possession_seconds',
    'transition_poss', 'transition_pts', 'transition_ppp', 'half_court_poss', 'half_court_pts', 'half_court_ppp',
    'second_chance_poss', 'second_chance_pts', 'second_chance_ppp', 'first_chance_poss', 'first_chance_pts', 'first_chance_ppp',
    'tov', 'live_tov', 'dead_tov', 'tov_pct', 'pts_off_live_tov', 'pts_off_dead_tov',
    'fga', 'fgm', 'rim_fga', 'rim_fgm', 'mid_fga', 'mid_fgm', 'fg2_unlocated_fga', 'fg2_unlocated_fgm',
    'fg3_fga', 'fg3_fgm', 'corner3_fga', 'corner3_fgm', 'above_break3_fga', 'above_break3_fgm', 'fg3_unlocated_fga', 'fg3_unlocated_fgm',
    'layup_dunk_fga', 'layup_dunk_fgm', 'rim_rate', 'fg3a_rate', 'avg_fg2_distance', 'assisted_fgm', 'assisted_share',
    'bench_points', 'largest_lead', 'max_run',
] as const;
/** One side's BB-D31 team split row; a rate with a zero denominator (and every column before the tip) is null. */
export type NbaTeamSplits = Record<(typeof TEAM_SPLIT_KEYS)[number], number | null>;

/** BB-D40's situations and zones (sdv-py nba_game_expected SITUATIONS / ZONES). */
export const EXPECTED_SITUATIONS = ['fast_break', 'second_chance', 'off_turnover', 'paint'] as const;
export const EXPECTED_ZONES = ['rim', 'short_mid', 'midrange', 'corner3', 'above_break3'] as const;
type Cols<P extends string, M extends string> = `${P}_${M}`;
/** The BB-D40 team_game_expected columns the page reads (BB-G33's expected points). */
export const TEAM_EXPECTED_KEYS = [
    'possessions', 'points', 'fga', 'fgm', 'xfg_pts', 'poe', 'ts_pct', 'xts_pct', 'drtg', 'xdrtg', 'unlocated_fga', 'unlocated_fgm',
    ...EXPECTED_SITUATIONS.flatMap((s) => (['poss', 'rate', 'pts', 'ppp', 'poe'] as const).map((m) => `${s}_${m}` as Cols<typeof s, typeof m>)),
    ...EXPECTED_ZONES.flatMap((z) => (['fga', 'fgm', 'efg_pct', 'xppp', 'poe'] as const).map((m) => `${z}_${m}` as Cols<typeof z, typeof m>)),
] as const;
/** One side's BB-D40 row; every expected column (x*, *_poe, *_xppp) is null without the league's shot cells. */
export type NbaTeamExpected = Record<(typeof TEAM_EXPECTED_KEYS)[number], number | null>;
type BasketballRow = Record<string, unknown>;

// Columns from both providers are untrusted. Keep numeric jersey numbers
// printable and preserve missing values instead of emitting "[object Object]".
function text(value: unknown): string | null {
    if (typeof value === 'string') return value
    return typeof value === 'number' && Number.isFinite(value) ? String(value) : null
}

/** A team_game_expected row (the processor payload's or the Data API's) as the page reads it. */
export function teamExpected(r: BasketballRow): NbaTeamExpected {
    return Object.fromEntries(TEAM_EXPECTED_KEYS.map((k) => [k, num(r[k])])) as NbaTeamExpected
}

/** Which feed produced a `?source=` response: the football payload's block, emitted by the same app.py helper. */
export type SourceProvenance = NonNullable<ProcessedGame['provenance']>

export interface NbaGame {
    id: string
    /** the render path (the Data API or the processor); noLineText keys its wording on it */
    source: 'processor' | 'data_api'
    /** the feed the processor read, present only on an admin's `?source=` render ('source-switch'); absent on every public payload */
    provenance?: SourceProvenance
    status: { name: string; completed: boolean; period: number | null; displayClock: string | null; detail: string | null }
    date: string
    venue: string | null
    periods: number
    /** the season's END year (ESPN header season.year / schedule season); picks the court and the regulation fallback */
    season: number | null
    /** regulation periods (4 quarters, 2 halves), from the game's own data, else its league's season rule */
    regulation: number
    periodKind: PeriodKind
    /** `homeTeamSpread` is a real line only when `gameSpreadAvailable`; otherwise it is null (older sdv-py pins: a 2.5 placeholder) and the UI hides it. */
    /** null when the source has no win-probability rows to take a prior from; nothing is invented. */
    prior: { homeWinProb: number; source: PriorSource; homeTeamSpread: number | null; gameSpreadAvailable: boolean } | null
    home: NbaSide
    away: NbaSide
    plays: NbaPlay[]
    hasOvertime: boolean
    /** sdv-py's game_excitement (BB-D28) on the game's WP series: the processor's, or sdv-db's `{lg}.game_excitement` row; absent without either */
    excitement?: NbaExcitement
    /** 'game-story': sdv-py's game story of a final, from the processor only (python/game_story.py); absent otherwise */
    story?: GameStory
    /** BB-G45 ('bball-wp-lenses'): a Data API final's play_wp variants (routes/basketball/game.ts); absent otherwise */
    wpLenses?: WpLensRow[]
    /** BB-G62 ('bball-two-for-one'): the ids of a pro final's plays that began a 2-for-1 (utils/twoForOne.ts); absent otherwise */
    twoForOnePlays?: ReadonlySet<string>
    /** ACC-2026-0293 ('bball-live-lineups'): a live college game's stints so far, from the processor only; absent otherwise */
    liveStints?: LiveStint[]
}

/** A stint of a live game: the shift chart's row (no possessions while it is played), and whether the player is in it now. */
export interface LiveStint extends MappedStint { onFloor: boolean }

/** How exciting the game was, with no direction: python/nba_game.py passes sdv-py's `game_excitement` through as is. */
export interface NbaExcitement {
    /** null with no plays */
    gei: number | null
    leadChanges: number
    /** the biggest single WP swing, in percentage points */
    maxSwingPts: number | null
    /** the last play was taken to the result (a final) */
    completed: boolean
}

/** What /nba/<id>/process returns (python/nba_game.py build_payload). */
export interface NbaProcessorPayload {
    gameId: number
    source: 'processor'
    /** only when the request carried `?source=` (python/app.py `_provenance`) */
    provenance?: SourceProvenance
    header: ESPNGameHeader
    venue?: string | null
    teamInfo: Record<'home' | 'away', BasketballRow & { id: number | string }>
    status: { name: string; completed: boolean; period: number | null; display_clock: string | null; detail: string | null }
    prior: { home_win_prob: number; source: PriorSource; home_team_spread: number | null; game_spread_available: boolean }
    periods: number
    regulation_periods?: number | null
    teams: Record<'home' | 'away', { team_id: number; box: BasketballRow | null; rates: BasketballRow | null; linescores: (number | null)[] }>
    players: Record<'home' | 'away', BasketballRow[]>
    plays: BasketballRow[]
    /** BB-G29; absent from a payload cached before it */
    excitement?: { gei: number | null; lead_changes: number; max_swing_pts: number | null; completed: boolean }
    /** python/game_story.py: a final's game story, or null */
    gameStory?: GameStory | null
    /** BB-D31's game splits (python/nba_game.py); absent from a payload cached before them. The team rows feed BB-G32, the player rows BB-G34. */
    splits?: Record<'home' | 'away', { team: BasketballRow | null; players: BasketballRow[] }>
    /** ACC-2026-0293: a live college game's stints a side, from ESPN's substitutions (python/nba_game.py); absent on every other payload */
    liveStints?: Record<'home' | 'away', BasketballRow[]>
    /** BB-D40's team_game_expected rows (python/nba_game.py); absent from a payload cached before them. */
    expected?: Record<'home' | 'away', BasketballRow | null>
}

/**
 * sdv-py's prior source: a real line ('spread'), or for a game with none our own pregame rating of the two teams ('rated', NBA
 * and WNBA, `rated_priors.wp_prior_home_prob`), a neutral site ('neutral', prior 0.5) or the league's home-court edge ('hfa').
 */
export type PriorSource = 'spread' | 'rated' | 'hfa' | 'neutral';
export function priorSource(v: unknown): PriorSource {
    return v === 'spread' || v === 'rated' || v === 'neutral' ? v : 'hfa';
}

/** The seven Data API reads for one game (resources/nbaGames.ts), and the game_excitement read 'bball-gei' adds apart. */
export interface DataApiGameRows {
    schedule: BasketballRow[]; pbp: BasketballRow[]; team_box: BasketballRow[]; player_box: BasketballRow[]
    play_wp: BasketballRow[]; game_team_rates: BasketballRow[]; game_player_rates: BasketballRow[]
    /** retrieveGameExcitement's zero or one row, only where 'bball-gei' is on (routes/basketball/game.ts, shareCard.ts) */
    game_excitement?: BasketballRow[]
}

/** A Data API boolean: the warehouse can hand one back as the string 'True'/'true', which `=== true` would read as false. */
export const isTrue = (v: unknown): boolean => v === true || v === 'True' || v === 'true';
function num(value: unknown): number | null {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
}

/** The regulation an ingested game was played to: the schedule's format_regulation_periods, else the season rule. */
export function scheduleRegulation(row: BasketballRow | undefined, league: BasketballLeague): Regulation {
    return regulationFor(league, num(row?.season), row?.format_regulation_periods)
}

/** The periods an ingested final must have plays in: its regulation, or more when the schedule says it went to overtime. */
export function requiredPeriods(row: BasketballRow | undefined, regulation: number): number {
    return Math.max(regulation, Number(row?.status_period ?? regulation) || regulation)
}
const pair = (m: unknown, a: unknown): string => (num(m) == null || num(a) == null ? '–' : `${num(m)}-${num(a)}`) // a missing count is a dash, never 0-0

/**
 * The schedule's list columns reach the Data API as Python reprs (single quotes, newline separators, no commas),
 * not JSON, so JSON.parse throws. Take every displayValue in order (a period without a number is null, so the
 * periods after it do not shift); real JSON matches the same pattern.
 */
export function parseLinescores(raw: unknown): (number | null)[] {
    if (Array.isArray(raw)) return raw.map((l) => num(l?.displayValue ?? l?.value))
    return [...String(raw ?? '').matchAll(/displayValue['"]?\s*:\s*(?:'([^']*)'|"([^"]*)"|([^,}\s]+))/g)].map((m) => num(m[1] ?? m[2] ?? m[3]))
}

/** The overall record ("41-41") out of the schedule's records column (repr or JSON): the `total` entry, else the first. */
export function parseRecord(raw: unknown): string | null {
    if (Array.isArray(raw)) return (raw.find((r) => r?.type === 'total') ?? raw[0])?.summary ?? null
    const blocks = String(raw ?? '').match(/\{[^{}]*\}/g) ?? []
    const block = blocks.find((b) => /type['"]?\s*:\s*['"]total['"]/.test(b)) ?? blocks[0]
    return block?.match(/summary['"]?\s*:\s*['"]([^'"]+)['"]/)?.[1] ?? null
}

/**
 * `turnovers` is the players' turnovers. The NBA/WNBA box already says so (total = players + team); a college box counts
 * the team's inside `turnovers` (total = turnovers, e.g. 13 with 3 team: players 10), so the team box's "(player + team)"
 * read 13 (13 + 3) (self-review on #343). Data-driven: an NBA box with team turnovers never has total == turnovers.
 *
 * ESPN's 2009-2012 WBB box files the team's whole count under team_turnovers with turnovers and total_turnovers both 0
 * (sdv-py mbb_team_ratings._turnovers; the 2011 final: 0 / 18 / 0, rates 18). That is the total, with no player/team split.
 */
function turnoverSplit(turnovers: number | null, team: number | null, total: number | null): Pick<NbaTeamBox, 'turnovers' | 'team_turnovers' | 'total_turnovers'> {
    if (turnovers === 0 && total === 0 && team != null && team > 0) return { turnovers: null, team_turnovers: null, total_turnovers: team }
    const players = turnovers != null && team != null && team > 0 && total === turnovers ? turnovers - team : turnovers
    return { turnovers: players, team_turnovers: team, total_turnovers: total }
}

function teamBox(r: BasketballRow | null | undefined): NbaTeamBox | null {
    if (!r) return null
    const n = (k: string) => num(r[k])
    return {
        team_id: n('team_id'), team_score: n('team_score'), field_goals_made: n('field_goals_made'), field_goals_attempted: n('field_goals_attempted'),
        three_point_field_goals_made: n('three_point_field_goals_made'), three_point_field_goals_attempted: n('three_point_field_goals_attempted'),
        free_throws_made: n('free_throws_made'), free_throws_attempted: n('free_throws_attempted'), offensive_rebounds: n('offensive_rebounds'),
        defensive_rebounds: n('defensive_rebounds'), total_rebounds: n('total_rebounds'), assists: n('assists'), steals: n('steals'), blocks: n('blocks'),
        ...turnoverSplit(n('turnovers'), n('team_turnovers'), n('total_turnovers')), fouls: n('fouls'),
        fast_break_points: text(r.fast_break_points), points_in_paint: text(r.points_in_paint), largest_lead: text(r.largest_lead),
    }
}

function teamRates(r: BasketballRow | null | undefined): NbaTeamRates | null {
    if (!r) return null
    return {
        efg_pct: num(r.efg_pct), tov_pct: num(r.tov_pct), orb_pct: num(r.orb_pct), ft_rate: num(r.ft_rate), possessions: num(r.possessions),
        off_rtg: num(r.off_rtg), def_rtg: num(r.def_rtg), pace: num(r.pace), total_turnovers: num(r.total_turnovers), game_minutes: num(r.game_minutes),
    }
}

function teamSplits(r: BasketballRow): NbaTeamSplits {
    return Object.fromEntries(TEAM_SPLIT_KEYS.map((k) => [k, num(r[k])])) as NbaTeamSplits
}

function playerRow(r: BasketballRow): NbaPlayerRow {
    return {
        athlete_id: num(r.athlete_id) ?? 0, name: text(r.athlete_display_name) ?? '', short_name: text(r.athlete_short_name), headshot: text(r.athlete_headshot_href),
        position: text(r.athlete_position_abbreviation), jersey: text(r.athlete_jersey), starter: isTrue(r.starter), did_not_play: isTrue(r.did_not_play),
        reason: isTrue(r.did_not_play) ? text(r.reason) : null, ejected: isTrue(r.ejected), minutes: num(r.minutes), points: num(r.points), rebounds: num(r.rebounds),
        assists: num(r.assists), steals: num(r.steals), blocks: num(r.blocks), turnovers: num(r.turnovers),
        fg: pair(r.field_goals_made, r.field_goals_attempted), fg3: pair(r.three_point_field_goals_made, r.three_point_field_goals_attempted), ft: pair(r.free_throws_made, r.free_throws_attempted),
        plus_minus: text(r.plus_minus), ts_pct: num(r.ts_pct), usg_pct: num(r.usg_pct),
    }
}

/** `wp` carries the win-probability columns: the same row for the processor, the `play_wp` row for the Data API. */
function play(r: BasketballRow, i: number, wp: BasketballRow | undefined = r): NbaPlay {
    return {
        id: String(r.id), n: num(r.game_play_number) ?? 0, period: num(r.period_number) ?? 0, clock: text(r.clock_display_value) ?? '',
        secondsRemaining: num(r.start_game_seconds_remaining), homeScore: num(r.home_score) ?? 0, awayScore: num(r.away_score) ?? 0, teamId: num(r.team_id),
        text: text(r.text) ?? '', typeText: text(r.type_text), scoringPlay: isTrue(r.scoring_play), scoreValue: num(r.score_value) ?? 0, shootingPlay: isTrue(r.shooting_play),
        athleteId: num(r.athlete_id_1), athleteId2: num(r.athlete_id_2), homeWinProb: num(wp?.home_win_prob), wpDelta: num(wp?.wp_delta), wpRegime: wp?.wp_regime === 'ot' ? 'ot' : 'reg',
        xLegacy: num(wp?.x_legacy), yLegacy: num(wp?.y_legacy), ...(i === 0 ? { opening: true as const } : {}),
    }
}

/** ESPN's abbreviation, except a WNBA franchise's tricode of that season where it differs (DET for id 3 in 2005, not ESPN's TUL). */
const eraAbbreviation = (league: BasketballLeague, id: unknown, season: number | null, abbr: string): string =>
    (league === 'wnba' ? wnbaEraTricode(Number(id), season) : undefined) ?? abbr

/**
 * R-W16: "not recorded" read from the data, not from a season constant. Early college boxes (ESPN's 2008 WBB box, D12) send 0
 * for counts nobody kept. A final in which every player who has a minutes value shows 0 recorded no minutes; a team whose box
 * says 0 turnovers while sdv-py nulled its rates' total_turnovers (the D12 signal) recorded no turnovers. Those become null, so
 * the page shows a dash. No NBA, WNBA or MBB fixture matches either signature (test/wbb/game.render.test.ts pins the 2008 game).
 */
function blankUnrecorded(g: NbaGame): NbaGame {
    if (!g.status.completed) return g // a live game at the tip really has 0 minutes and 0 turnovers
    const mins = [g.home, g.away].flatMap((s) => s.players.map((p) => p.minutes)).filter((m) => m != null)
    const noMinutes = mins.length > 0 && mins.every((m) => m === 0)
    for (const s of [g.home, g.away]) {
        const noTurnovers = s.box?.total_turnovers === 0 && s.rates?.total_turnovers == null
        if (noTurnovers) s.box = { ...s.box!, turnovers: null, team_turnovers: null, total_turnovers: null }
        if (noMinutes || noTurnovers) s.players = s.players.map((p) => ({ ...p, minutes: noMinutes ? null : p.minutes, turnovers: noTurnovers ? null : p.turnovers }))
    }
    return g
}

/** One of the processor's stint rows; ESPN's own ids, so no crosswalk. */
function liveStint(r: BasketballRow, side: 'home' | 'away'): LiveStint {
    const espn = String(num(r.athlete_id));
    return {
        player_id: espn, espn, side, period: num(r.period) ?? 1, clock_in: num(r.clock_in) ?? 0, clock_out: num(r.clock_out) ?? 0, seconds: num(r.seconds),
        poss: null, opp_poss: null, pts: num(r.pts), opp_pts: num(r.opp_pts), plus_minus: num(r.plus_minus), onFloor: r.on_floor === true,
    };
}

export function fromProcessor(j: NbaProcessorPayload, league: BasketballLeague): NbaGame {
    const comp = j.header.competitions[0]
    const season = j.header?.season?.year ?? null
    const side = (ha: 'home' | 'away'): NbaSide => {
        const c = comp.competitors.find((x) => x.homeAway === ha)!
        const t = j.teams[ha]
        const ti = j.teamInfo[ha]
        const record = c.record?.find((x) => x.type === 'total') ?? c.record?.[0]
        const splitBy = new Map((j.splits?.[ha]?.players ?? []).map((r) => [num(r.athlete_id), Object.fromEntries(SPLIT_KEYS.map((k) => [k, num(r[k])])) as unknown as NbaPlayerSplit]))
        const withSplit = (p: NbaPlayerRow): NbaPlayerRow => { const s = splitBy.get(p.athlete_id); return s ? { ...p, split: s } : p }
        return {
            team: { id: String(ti.id), abbreviation: eraAbbreviation(league, ti.id, season, text(ti.abbreviation) ?? ''), displayName: text(ti.displayName) ?? '', location: text(ti.location) ?? '', name: text(ti.name) ?? '', color: text(ti.color), alternateColor: text(ti.alternateColor), logo: Array.isArray(ti.logos) ? text(ti.logos[0]?.href) : null },
            score: num(c.score), winner: c.winner === true, records: record?.summary ?? null,
            linescores: t.linescores, box: teamBox(t.box), rates: teamRates(t.rates), players: j.players[ha].map((r) => withSplit(playerRow(r))),
            ...(j.splits?.[ha]?.team ? { splits: teamSplits(j.splits[ha].team!) } : {}),
            ...(j.expected?.[ha] ? { expected: teamExpected(j.expected[ha]!) } : {}),
        }
    }
    const reg = regulationFor(league, season, j.regulation_periods)
    return blankUnrecorded({
        id: String(j.gameId), source: 'processor', ...(j.provenance ? { provenance: j.provenance } : {}),
        status: { name: j.status.name, completed: j.status.completed, period: j.status.period, displayClock: j.status.display_clock, detail: j.status.detail },
        date: comp.date, venue: j.venue ?? null, periods: j.periods, season, regulation: reg.periods, periodKind: reg.kind,
        prior: { homeWinProb: j.prior.home_win_prob, source: priorSource(j.prior.source), homeTeamSpread: j.prior.home_team_spread, gameSpreadAvailable: j.prior.game_spread_available },
        home: side('home'), away: side('away'), plays: j.plays.map((r, i) => play(r, i)), hasOvertime: j.periods > reg.periods,
        ...(j.gameStory ? { story: j.gameStory } : {}),
        ...(j.liveStints ? { liveStints: (['away', 'home'] as const).flatMap((ha) => (j.liveStints![ha] ?? []).map((r) => liveStint(r, ha))) } : {}),
        ...(j.excitement ? { excitement: { gei: num(j.excitement.gei), leadChanges: j.excitement.lead_changes, maxSwingPts: num(j.excitement.max_swing_pts), completed: j.excitement.completed === true } } : {}),
    })
}

/**
 * sdv-db's `{lg}.game_excitement` row (sdv-py season_game_excitement, the function the processor's game_excitement feeds)
 * in the processor's shape. No row, or one without its lead changes, is no excitement: nothing is invented.
 */
function excitementRow(r: BasketballRow | undefined): NbaExcitement | null {
    const leadChanges = num(r?.lead_changes)
    return r && leadChanges != null ? { gei: num(r.gei), leadChanges, maxSwingPts: num(r.max_swing_pts), completed: isTrue(r.completed) } : null
}

/** Excitement the WP line and the share card draw a GEI from (NbaWinProbability, cardGei): taken to the result, with an index. */
export const drawsGei = (ex: NbaExcitement | undefined): boolean => ex?.completed === true && ex.gei != null

/**
 * One game's plays in the order they were played: by `order_index` (sdv-py's repaired order, the one the pbp's scores fit) when
 * every play has a distinct one, else by ESPN's `game_play_number`, as before. sdv-py `espn_order_repairs._sort_in_play_order`.
 */
export function inPlayOrder<T extends BasketballRow>(rows: readonly T[]): T[] {
    const at = rows.map((r) => num(r.order_index))
    const repaired = !at.includes(null) && new Set(at).size === rows.length
    const key = repaired ? 'order_index' : 'game_play_number'
    return [...rows].sort((a, b) => (num(a[key]) ?? 0) - (num(b[key]) ?? 0))
}

export function fromDataApi(rows: DataApiGameRows, league: BasketballLeague): NbaGame {
    const s = rows.schedule[0]
    const excitement = excitementRow(rows.game_excitement?.[0])
    const wpByN = new Map(rows.play_wp.map((w) => [num(w.game_play_number), w]))
    const plays = inPlayOrder(rows.pbp).map((r, i) => play(r, i, wpByN.get(num(r.game_play_number))))
    const reg = scheduleRegulation(s, league)
    const periods = Math.max(reg.periods, ...plays.map((p) => p.period))
    const wp0 = rows.play_wp[0]
    const p0 = rows.pbp[0]
    const side = (ha: 'home' | 'away'): NbaSide => {
        const tid = num(s[`${ha}_id`])
        const prates = new Map(rows.game_player_rates.filter((p) => num(p.team_id) === tid).map((p) => [num(p.athlete_id), p]))
        return {
            team: { id: String(tid), abbreviation: eraAbbreviation(league, tid, num(s.season), text(s[`${ha}_abbreviation`]) ?? ''), displayName: text(s[`${ha}_display_name`]) ?? '', location: text(s[`${ha}_location`]) ?? '', name: text(s[`${ha}_name`]) ?? '', color: text(s[`${ha}_color`]), alternateColor: text(s[`${ha}_alternate_color`]), logo: text(s[`${ha}_logo`]) },
            score: num(s[`${ha}_score`]), winner: isTrue(s[`${ha}_winner`]), records: parseRecord(s[`${ha}_records`]),
            linescores: parseLinescores(s[`${ha}_linescores`]),
            box: teamBox(rows.team_box.find((b) => num(b.team_id) === tid)), rates: teamRates(rows.game_team_rates.find((b) => num(b.team_id) === tid)),
            players: rows.player_box.filter((p) => num(p.team_id) === tid).map((p) => playerRow({ ...p, ...(prates.get(num(p.athlete_id)) ?? {}) })),
        }
    }
    return blankUnrecorded({
        id: String(s.id), source: 'data_api',
        status: { name: text(s.status_type_name) ?? '', completed: isTrue(s.status_type_completed), period: num(s.status_period), displayClock: text(s.status_display_clock), detail: text(s.status_type_detail) },
        date: text(s.date) ?? '', venue: text(s.venue_full_name), periods, season: num(s.season), regulation: reg.periods, periodKind: reg.kind,
        prior: num(wp0?.pregame_home_prob) == null ? null : { homeWinProb: num(wp0.pregame_home_prob)!, source: priorSource(wp0.prior_source), homeTeamSpread: num(p0?.home_team_spread), gameSpreadAvailable: isTrue(p0?.game_spread_available) },
        home: side('home'), away: side('away'), plays, hasOvertime: periods > reg.periods,
        ...(excitement ? { excitement } : {}),
    })
}

/** ESPN logs late free throws after the feed is "done", so the pbp can end a point or two short of the final. */
const SCORE_TOLERANCE = 3;

/** The clause an ingested game fails, or null. Guards against hoopR's known ESPN pathologies. */
export function sanityGate(rows: DataApiGameRows, league: BasketballLeague): string | null {
    const s = rows.schedule[0];
    if (!s) return 'schedule: no row';
    const periods = requiredPeriods(s, scheduleRegulation(s, league).periods);
    const last = inPlayOrder(rows.pbp).at(-1);
    if (!last) return 'pbp: no plays';
    const seen = new Set(rows.pbp.map((p) => Number(p.period_number)));
    for (let q = 1; q <= periods; q++) if (!seen.has(q)) return `pbp: no plays in period ${q}`;
    if (!(Number(last.period_number) >= periods)) return `pbp: last play is in period ${last.period_number} of ${periods}`;
    const off = (a: unknown, b: unknown) => !(Math.abs(Number(a) - Number(b)) <= SCORE_TOLERANCE); // NaN fails
    if (off(last.home_score, s.home_score) || off(last.away_score, s.away_score)) return 'pbp: last play is far from the final score';
    if (rows.team_box.length !== 2) return `team_box: ${rows.team_box.length} rows`;
    for (const tid of [s.home_id, s.away_id]) if (rows.player_box.filter((p) => Number(p.team_id) === Number(tid)).length < 5) return `player_box: fewer than five rows for team ${tid}`;
    if (rows.play_wp.length !== rows.pbp.length) return `play_wp: ${rows.play_wp.length} rows for ${rows.pbp.length} plays`;
    if (rows.game_team_rates.length !== 2) return `game_team_rates: ${rows.game_team_rates.length} rows`;
    if (rows.game_player_rates.length !== rows.player_box.length) return `game_player_rates: ${rows.game_player_rates.length} rows for ${rows.player_box.length} player_box rows`;
    return null;
}
