/**
 * 'game-story' (on): the "How they won it" panel on the football and basketball game pages. The numbers are
 * sportsdataverse-py's game story (cfb_game_story / nfl_game_story / nba_game_story): sdv-db's nightly
 * `{league}.game_story_*` tables through the Data API (resources/gameStory.ts) where they hold the game, else the
 * processor's (python/game_story.py, passed through as `gameStory`); nothing is recomputed here. This module only
 * assembles the tables' rows and picks what the panel shows and labels it. Pure, so the page and the tests share it.
 */
import { pair, type EspnPlayerRow } from './officialBox';
import { numberOrNull } from './numberDisplay';
import { passingStatLine, receivingStatLine, rushingStatLine } from './players';

export interface StorySummary {
    game_id: number; home_team_id: number; away_team_id: number; home_score: number; away_score: number
    winner_team_id: number | null; loser_team_id: number | null; margin: number; decided: boolean
    periods_agree: boolean; n_periods: number | null; overtime: boolean
    /** the plays stop short of the final, so the story is told on the schedule's final (absent on older rows) */
    pbp_partial?: boolean
}
interface StoryEdge {
    edge: string; kind: 'accounting' | 'split'; unit: string
    winner_value: number | null; loser_value: number | null; points_worth: number | null; rank: number
}
interface StoryMoment {
    play_id: number | null; order: number; period: number; clock: string | null; team_id: number | null; text: string | null
    wpa: number; winner_wpa: number | null; home_score: number; away_score: number; rule: 'max_abs_wpa' | 'deciding_score'
}
interface StoryPeriod { game_id?: number; period: number; period_label: string; is_overtime: boolean; home_pts: number; away_pts: number; home_cum: number; away_cum: number }
interface StoryRun { team_id: number; points: number; start_period: number; end_period: number; home_score_after: number; away_score_after: number }
interface StoryPerformer { team_id: number; player_id: number | null; player_name: string | null; metric: string; value: number }
export interface GameStory {
    summary: StorySummary; edges: StoryEdge[]; moment: StoryMoment | null
    periods: StoryPeriod[]; runs: StoryRun[]; performers: StoryPerformer[]
}

/** Football's regulation periods: a story whose plays end before the fourth quarter short of the final is partial. */
const FOOTBALL_REGULATION = 4;

/** How many edges the panel lists. */
export const STORY_EDGES = 3;

const MARGIN_EDGES: Record<string, string> = { success: 'success_rate', turnovers: 'turnovers' };
/** The edges the Deserved Win % box's Margin table lists right above the panel: a margin with no value has no row there ('game-story-no-repeats', NM-0172). */
export const marginEdges = (margins: Record<string, unknown> | null | undefined): string[] =>
    Object.entries(MARGIN_EDGES).filter(([margin]) => margins?.[margin] != null).map(([, edge]) => edge);

/** Edge name -> its label, in the site's metric names where one exists (utils/misc SDV_BASE_METRIC_TITLES). */
const LABELS: Record<string, string> = {
    shooting: 'Shooting', turnovers: 'Turnovers', rebounding: 'Rebounding', free_throws: 'Free throws',
    three_pt_points: '3-point points', points_off_turnovers: 'Points off turnovers', fast_break_points: 'Fast-break points',
    points_in_paint: 'Points in the paint',
    passing: 'Passing', rushing: 'Rushing', special_teams: 'Special teams', other: 'Other plays',
    explosive_plays: 'Explosive plays', success_rate: 'Success Rate', red_zone: 'Red zone', late_downs: 'Late downs',
};

export const edgeLabel = (edge: string): string => LABELS[edge] ?? edge.replace(/_/g, ' ');

/** True for an edge whose sides' values are a rate (shown as a percentage), not points. */
export const isRateEdge = (edge: string): boolean => edge === 'success_rate';

/** The smallest swing (win probability, 0-1) the panel names as the biggest; below it no play decided anything. */
export const MOMENT_MIN_SWING = 0.03;
/** The longest moment text the panel prints, in characters. */
export const MOMENT_MAX_CHARS = 160;

/**
 * The moment's feed text, readable: without the feed's own clock stamp ("(13:01) ", which differs from the clock the
 * panel prints), formation tags ("Shotgun", "No Huddle"), kicking-unit credits ("Center-…, Holder-…", "(H: …, LS: …)"),
 * jersey numbers ("#25 ") and a trailing ", clock 05:17"; cut at a word under MOMENT_MAX_CHARS.
 */
export function momentText(text: string | null | undefined): string {
    let t = (text ?? '')
        .replace(/^\(\d{1,2}:\d{2}\)\s*/, '')
        .replace(/\((?:No Huddle,?\s*)?Shotgun\)\s*/gi, '')
        .replace(/\b(?:No Huddle-)?Shotgun\s+/gi, '')
        .replace(/\(?No Huddle\)?[-,]?\s*/gi, '')
        .replace(/\s*\(H: [^)]*\)/g, '')
        .replace(/,?\s*Center-[^,]*(?:,?\s*Holder-[^,]*)?$/, '')
        .replace(/,?\s*clock \d{1,2}:\d{2}\s*$/i, '')
        .replace(/,?\s*End Of Play\s*$/i, '')
        .replace(/#\d{1,2}\s+/g, '')
        .replace(/TOUCHDOWN\.(?=\S)/g, 'TOUCHDOWN. ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    if (t.length > MOMENT_MAX_CHARS) {
        const at = t.lastIndexOf(' ', MOMENT_MAX_CHARS - 1);
        t = `${t.slice(0, at > 0 ? at : MOMENT_MAX_CHARS - 1).replace(/[,;:]$/, '')}…`;
    }
    return t;
}

/**
 * Who the moment swung the game toward and by how many points of win probability, or null when its swing is under
 * MOMENT_MIN_SWING (or unknown). `winner_wpa` is the winner's view; a tie reads `wpa`, the home side's.
 */
export function momentSwing(view: StoryView): { teamId: number; points: number } | null {
    const m = view.moment;
    if (!m) return null;
    const swing = view.decided ? m.winner_wpa : m.wpa;
    if (!finite(swing) || Math.abs(swing) < MOMENT_MIN_SWING) return null;
    const [up, down] = view.decided ? [view.winnerId, view.loserId] : [view.homeId, view.awayId];
    const teamId = swing > 0 ? up : down;
    return teamId == null ? null : { teamId: Number(teamId), points: Math.round(Math.abs(swing) * 100) };
}

export interface StoryView {
    decided: boolean
    winnerId: number | null
    loserId: number | null
    homeId: number
    awayId: number
    margin: number
    homeScore: number
    awayScore: number
    edges: StoryEdge[]
    moment: StoryMoment | null
    periods: StoryPeriod[]
    /** each side's largest run, the winner's first (home first on a tie) */
    runs: StoryRun[]
    /** each side's top performer, the winner's first (home first on a tie) */
    performers: StoryPerformer[]
    /** football edges are expected points; basketball's are points */
    unitLabel: string
    /**
     * The story is told on a play-by-play that stops short of the final (the old feed's partial college games): the
     * final is the schedule's, and the edges, moment, runs and performers cover only the plays there are. Read from
     * `pbp_partial`, or, on football rows without it (sdv-db stores the column before the Data API's snapshot serves
     * it), from plays that end before the fourth quarter (`n_periods` < 4) short of the final (`periods_agree` false):
     * sportsdataverse-py tells such a game only as a partial one, and dropped it before it had the flag.
     */
    partial: boolean
    /** the label of the last period the plays reach (`Q3`), for the partial note */
    lastPeriodLabel: string | null
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The page's own result, from its header: the story is checked against it before it is shown. */
export interface StoryHeader { homeId: number | string; awayId: number | string; homeScore: number | string; awayScore: number | string }

/**
 * True when the story is about the header's teams and ends on the header's score. The football processor's story takes
 * its final score from the last running score in the plays (so its `periods_agree` cannot catch a play feed that missed
 * a score or a stat correction); basketball's takes the team box's, the header's own, so there the check guards the
 * teams and a stale sdv-db row. A story that disagrees with the header would name the wrong winner beside the right
 * score, on a page cached for a year.
 */
export const storyMatchesHeader = (s: StorySummary, h: StoryHeader): boolean =>
    [[s.home_team_id, h.homeId], [s.away_team_id, h.awayId], [s.home_score, h.homeScore], [s.away_score, h.awayScore]]
        .every(([a, b]) => String(a ?? '') !== '' && String(b ?? '') !== '' && Number(a) === Number(b));

interface MomentPlay {
    game_id: number | string; id: number | string; game_play_number: number; pos_team: number; wpa: number | null
}

/** CFB stories and the page's plays may come from different model revisions.
 * Compare the named play, without reimplementing the producer's eligibility
 * rules. Long ESPN identifiers can round in JSON, so always require order too. */
export function cfbStoryForPlays(story: GameStory | null, plays: readonly MomentPlay[]): GameStory | null {
    const moment = story?.moment;
    if (!story || !moment || moment.rule !== 'max_abs_wpa' || !plays.length) return story;
    const matching = plays.filter(p => p.game_play_number === moment.order);
    if (matching.length !== 1) return null;
    const play = matching[0], summary = story.summary;
    if (String(play.game_id) !== String(summary.game_id) || !finite(play.wpa) || !finite(moment.wpa)) return null;
    if (moment.play_id != null && String(play.id) !== String(moment.play_id)) {
        // When either side was parsed as an unsafe integer, use the common
        // representation only in conjunction with the unique play order.
        if ((typeof play.id === 'string' && typeof moment.play_id === 'string') ||
            Number.isSafeInteger(Number(moment.play_id)) || Number(play.id) !== Number(moment.play_id)) return null;
    }
    const home = Number(play.pos_team) === Number(summary.home_team_id);
    if (!home && Number(play.pos_team) !== Number(summary.away_team_id)) return null;
    const homeWpa = home ? play.wpa : -play.wpa;
    if (Math.abs(homeWpa - moment.wpa) > 1e-6) return null;
    // The panel displays the winner's perspective on decided games.
    if (summary.decided && moment.winner_wpa != null) {
        const winnerWpa = Number(summary.winner_team_id) === Number(summary.home_team_id) ? homeWpa : -homeWpa;
        if (!finite(moment.winner_wpa) || Math.abs(winnerWpa - moment.winner_wpa) > 1e-6) return null;
    }
    return story;
}

/** A basketball game's header (resources/nbaGame's sides), for the route's choice of story and the page's check. */
export const basketballStoryHeader = (g: { home: { team: { id: number | string }; score: number | null }; away: { team: { id: number | string }; score: number | null } }): StoryHeader =>
    ({ homeId: g.home.team.id, awayId: g.away.team.id, homeScore: g.home.score ?? '', awayScore: g.away.score ?? '' });

// The summary and periods are separate warehouse reads. During a rebuild
// they can describe different cuts. Let the caller try the processor if
// the advertised stopping point cannot be reconciled to the actual plays.
export function coherentPartial(s: StorySummary, periods: StoryPeriod[]): boolean {
    if (!periods.length || periods.length !== s.n_periods || periods.length >= FOOTBALL_REGULATION
        || s.overtime || s.periods_agree) return false;
    let home = 0, away = 0;
    for (const [i, row] of periods.entries()) {
        // Older processor payloads may omit the ID. Never combine quarters
        // from different games even when all of the scores happen to fit.
        if (Object.hasOwn(row, 'game_id') && row.game_id !== s.game_id) return false;
        if (row.period !== i + 1 || row.is_overtime || row.period_label !== 'Q' + row.period
            || !Number.isSafeInteger(row.home_pts) || !Number.isSafeInteger(row.away_pts)) return false;
        // A quarter can carry a correction (-3 in game 282852229).
        home += row.home_pts;
        away += row.away_pts;
        if (home < 0 || away < 0 || row.home_cum !== home || row.away_cum !== away) return false;
    }
    return home <= s.home_score && away <= s.away_score && (home < s.home_score || away < s.away_score);
}

/**
 * What the panel shows, or null when there is nothing to show: no story, a story with no priced edge, or (given the
 * page's `header`) a story whose teams or final score differ from it. `epa` labels the unit for football. `repeats` are
 * edges the page already lists elsewhere: the next largest take their places, unless the story has no other edge.
 */
export function storyView(story: GameStory | null | undefined, epa: boolean, header?: StoryHeader | null, repeats: readonly string[] = []): StoryView | null {
    if (!story?.summary) return null;
    const s = story.summary;
    if (header && !storyMatchesHeader(s, header)) {
        // logged, so a build that disagrees with the header across the board shows up rather than the panel just vanishing
        console.warn(`game story ${s.game_id ?? '?'} disagrees with the page's header (${s.away_team_id} ${s.away_score} at ${s.home_team_id} ${s.home_score}; header ${header.awayId} ${header.awayScore} at ${header.homeId} ${header.homeScore}): not shown`);
        return null;
    }
    const partial = s.pbp_partial === true
        || (s.pbp_partial == null && epa && s.periods_agree === false && finite(s.n_periods) && s.n_periods < FOOTBALL_REGULATION);
    if (epa && partial && !coherentPartial(s, story.periods ?? [])) return null;
    const priced = [...(story.edges ?? [])].filter((e) => finite(e.points_worth)).sort((a, b) => a.rank - b.rank);
    if (!priced.length) return null;
    const fresh = priced.filter((e) => !repeats.includes(e.edge));
    const edges = (fresh.length ? fresh : priced).slice(0, STORY_EDGES);
    const first = s.decided && s.winner_team_id != null ? s.winner_team_id : s.home_team_id;
    const order = <T extends { team_id: number }>(rows: T[]) => [...rows].sort((a, b) => Number(Number(b.team_id) === Number(first)) - Number(Number(a.team_id) === Number(first)));
    return {
        decided: s.decided,
        winnerId: s.decided ? s.winner_team_id : null,
        loserId: s.decided ? s.loser_team_id : null,
        homeId: s.home_team_id,
        awayId: s.away_team_id,
        margin: s.margin,
        homeScore: s.home_score,
        awayScore: s.away_score,
        edges,
        moment: story.moment ?? null,
        periods: story.periods ?? [],
        runs: order(story.runs ?? []),
        performers: order(story.performers ?? []),
        unitLabel: epa ? 'EPA' : 'Pts',
        partial,
        lastPeriodLabel: [...(story.periods ?? [])].sort((a, b) => b.period - a.period)[0]?.period_label ?? null,
    };
}

/** The six sdv-db tables' rows for one game (`{league}.game_story_<frame>`), as the Data API returns them. */
export interface GameStoryRows {
    summary: Record<string, any>[]; edges: Record<string, any>[]; moment: Record<string, any>[]
    periods: Record<string, any>[]; runs: Record<string, any>[]; performers: Record<string, any>[]
}

/** The tables' names, frame -> table. */
export const STORY_TABLES = {
    summary: 'game_story_summary', edges: 'game_story_edges', moment: 'game_story_moment',
    periods: 'game_story_periods', runs: 'game_story_runs', performers: 'game_story_performers',
} as const satisfies Record<keyof GameStoryRows, string>;

/** The warehouse can hand a boolean back as the string 'True'/'true'. */
const bool = (v: unknown): boolean => v === true || v === 'True' || v === 'true';
const byNum = (k: string) => (a: Record<string, any>, b: Record<string, any>) => Number(a[k]) - Number(b[k]);

/**
 * One game's story from the tables' rows, in the shape the processor passes (python/game_story.py `_payload`):
 * edges by rank, periods in order, the summary and moment as objects. Null without a summary row (the game is not
 * in the tables yet), so the caller falls back to the processor's story.
 */
export function storyFromRows(rows: GameStoryRows): GameStory | null {
    const s = rows.summary[0];
    if (!s || rows.summary.length !== 1) return null;
    if (s.pbp_partial != null && ![true, false, 'true', 'false', 'True', 'False'].includes(s.pbp_partial)) return null;
    const summary = {
        ...s, decided: bool(s.decided), periods_agree: bool(s.periods_agree), overtime: bool(s.overtime),
        // a row built before sportsdataverse-py had the column (or one the API does not serve yet) has no key
        ...(s.pbp_partial == null ? {} : { pbp_partial: bool(s.pbp_partial) }),
    } as StorySummary;
    // Separate table reads can straddle a rebuild. A stale moment, player or
    // edge belonging to another game must never accompany this final.
    for (const frame of [rows.edges, rows.moment, rows.periods, rows.runs, rows.performers]) {
        if (frame.some(row => Object.hasOwn(row, 'game_id') && String(row.game_id) !== String(s.game_id))) return null;
    }
    const periods = [...rows.periods].sort(byNum('period')).map((p) => ({ ...p, is_overtime: bool(p.is_overtime) }) as StoryPeriod);
    return {
        summary,
        edges: [...rows.edges].sort(byNum('rank')) as StoryEdge[],
        moment: (rows.moment[0] as StoryMoment | undefined) ?? null,
        periods,
        runs: rows.runs as StoryRun[],
        performers: rows.performers as StoryPerformer[],
    };
}

/** Whole stories are unaffected by the partial play-by-play rollout. */
export function visibleStory(view: StoryView | null, allowPartial: boolean): StoryView | null {
    return view?.partial && !allowPartial ? null : view;
}

/** Yards that put a passer's passing first, and that earn a player's other categories a place on the line. */
export const BOX_LINE_YARDS = 50;

interface BoxPart { kind: 'passing' | 'rushing' | 'receiving'; yards: number; tds: number; text: string }

/**
 * 'game-story-box-line': a top performer's line in ESPN's box score ("15/17, 212 yds, 1 TD, 0 INT; 10 car, 74 yds,
 * 2 TD"), or null when the box has none to print. Passing leads from BOX_LINE_YARDS passing yards, else the category
 * with the most yards does; another category follows only with a touchdown or BOX_LINE_YARDS. The player is matched on
 * the ESPN id alone (every stored performer has one): by name, Dante Moore's line took a teammate's catches, Dakorien
 * Moore's. A passing row without its yards or attempts prints nothing: the rest would read as the whole day.
 */
export function performerBoxLine(p: { team_id: number; player_id: number | null }, espn: EspnPlayerRow[] | null | undefined): string | null {
    if (p.player_id == null) return null;
    const row = (category: BoxPart['kind']) => (espn ?? []).find((r) =>
        r?.category === category && String(r.team_id) === String(p.team_id) && String(r.athlete_id) === String(p.player_id));
    const parts: BoxPart[] = [];
    const pass = row('passing');
    if (pass) {
        const [comp, att] = pair(pass['completions/passingAttempts']);
        const yards = numberOrNull(pass.passingYards);
        if (yards === null || att === null) return null;
        const tds = numberOrNull(pass.passingTouchdowns) ?? 0;
        if (att > 0) parts.push({ kind: 'passing', yards, tds, text: passingStatLine({ comp, att, yards, tds, ints: pass.interceptions }) });
    }
    const rush = row('rushing');
    const rushYards = numberOrNull(rush?.rushingYards);
    if (rush && rushYards !== null && (numberOrNull(rush.rushingAttempts) ?? 0) > 0) {
        const tds = numberOrNull(rush.rushingTouchdowns) ?? 0;
        parts.push({ kind: 'rushing', yards: rushYards, tds, text: rushingStatLine({ carries: rush.rushingAttempts, yards: rushYards, tds }) });
    }
    const rec = row('receiving');
    const recYards = numberOrNull(rec?.receivingYards);
    if (rec && recYards !== null && (numberOrNull(rec.receptions) ?? 0) > 0) {
        const tds = numberOrNull(rec.receivingTouchdowns) ?? 0;
        // no targets: ESPN's college box has none, and the line reads the same in both leagues
        parts.push({ kind: 'receiving', yards: recYards, tds, text: receivingStatLine({ receptions: rec.receptions, yards: recYards, tds }) });
    }
    if (!parts.length) return null;
    const byYards = [...parts].sort((a, b) => b.yards - a.yards || b.tds - a.tds);
    const lead = byYards.find((x) => x.kind === 'passing' && x.yards >= BOX_LINE_YARDS) ?? byYards[0];
    return [lead, ...byYards.filter((x) => x !== lead && (x.tds > 0 || x.yards >= BOX_LINE_YARDS))].map((x) => x.text).join('; ');
}

/**
 * Team id -> its top performer's performerBoxLine, for the teams that have one. Football's whole stories only: a
 * partial story's EPA covers the plays recorded, so ESPN's full-game line would not describe it.
 */
export function storyBoxLines(view: StoryView, espn: EspnPlayerRow[] | null | undefined): Record<string, string> {
    const lines: Record<string, string> = {};
    if (view.partial || view.unitLabel !== 'EPA') return lines;
    for (const p of view.performers) {
        const line = performerBoxLine(p, espn);
        if (line) lines[String(p.team_id)] ??= line;
    }
    return lines;
}
