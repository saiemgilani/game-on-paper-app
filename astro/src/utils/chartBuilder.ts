/**
 * Chart Builder v2 ('chart-builder-v2'): the pure parts, tested without a
 * canvas. `components/charts/ChartBuilder.svelte` draws; this decides.
 */
import { ALL_TIME_MIN_SAMPLE, SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS } from './constants';
import { leaguePath, type League } from './league';
import { generateCategoryForMetric, generateSubCategoryForMetric, generateTeamMetricTitle, groupCount, metricHasBetterSide, modifyMetricForCategory, roundNumber, shouldInvertSortForMetric } from './misc';
import { isEspnAthleteId, isGsisId, PLAYER_CATEGORIES, playerPath, type PlayerCategory } from './players';
import { PREVIEW_PATH_PREFIX } from './preview';
import { METRICS, resolveMetric } from '../resources/metricRegistry';

export * from './chartLayout';

export type MarkMode = 'logos' | 'dots';

/** 'metric-registry' (F13): the bases an offense wants low, from the registry (adds start_position).
 *  turnovers is not registered, so it is carried over from misc.ts's list. */
export const REGISTRY_WANTS_LOW = [...Object.values(METRICS).filter((m) => m.polarity === 'lower').map((m) => m.key), 'turnovers'];

/**
 * Which registry label a title uses: `label` (the full name: chart title, table, tooltip, summary),
 * `short` (the builder's metric menus) or `axis` (the chart's axis titles).
 */
export type TitleVariant = 'label' | 'short' | 'axis';
const SIDE_WORD = { off: 'Off', def: 'Def', margin: 'Net' } as const;

/**
 * A column's title; with `registry` ('metric-registry') the registry's label first, else today's.
 * `variant` picks the registry's `short` or `axis` label instead; a column the registry does not
 * resolve, a suffixed one (_rank), an empty label, and the axis label of a pass / rush column (the
 * registry's axis text is the base metric's, with no phase in it) fall back to the full title.
 * Without `registry` every variant is today's title.
 */
export function metricTitle(metric: string, registry = false, variant: TitleVariant = 'label'): string {
    const title = generateTeamMetricTitle(metric, registry ? resolveMetric : undefined);
    if (!registry || variant === 'label') return title;
    const r = resolveMetric(metric);
    if (!r || r.suffix) return title;
    const text = variant === 'short' ? r.short : (r.phase ? '' : r.axis);
    if (!text) return title;
    return r.side ? `${SIDE_WORD[r.side]} ${text}` : text;
}

/**
 * The builder's one answer for "is lower better" on an axis: a metric's own side picks the category.
 * v2 never flips a style/volume column (no better side), so its High/Low captions read on the
 * unflipped scale; the public builder (v2 off) flips as before. `registry` ('metric-registry') takes the
 * lower-is-better list from the metric registry (start_position).
 */
export function lowerIsBetter(metric: string, v2: boolean, registry = false): boolean {
    return (!v2 || metricHasBetterSide(metric)) && shouldInvertSortForMetric(metric.includes('_def') ? 'defensive' : 'offensive', metric, registry ? REGISTRY_WANTS_LOW : undefined);
}

/** A menu entry: `title` is the menu text (the registry's short label when on), `label` the full title (the option's tooltip). */
export interface RailFamily { family: string; metrics: { key: string; title: string; label: string }[] }
const FAMILY_ORDER = ['Differential: Passing', 'Differential: Rushing', 'Differential: Other', 'Offensive: Passing',
    'Defensive: Passing', 'Offensive: Rushing', 'Defensive: Rushing', 'Offensive: Other', 'Defensive: Other'];
/** Run-blocking stats have no pass-play value: the tables carry these six columns empty (every CFB row, all but 5 of 893 NFL rows, 2026-12-22). */
const RUN_ONLY = /^(play_stuffed|line_yards|opportunity_rate)_(off|def)_pass$/;
const NOT_METRICS = ['fbs_class', 'valid_games', 'team_id', 'pos_team', 'division', 'conference', 'season'];

/** Every plottable team column once, grouped as the builder's selects group them today; with `registry` each is titled by its short label. */
export function metricRail(columns: string[] = SDV_TEAM_SUMMARY_AVAILABLE_COLUMNS, registry = false): RailFamily[] {
    const byFamily = new Map<string, RailFamily>();
    for (const m of columns) {
        if (NOT_METRICS.includes(m) || m.endsWith('_rank') || RUN_ONLY.test(m)) continue;
        if ((m.includes('passrate') && m.includes('_rush')) || (m.includes('rushrate') && m.includes('_pass'))) continue;
        const family = `${generateCategoryForMetric(m)}: ${generateSubCategoryForMetric(m)}`;
        if (!byFamily.has(family)) byFamily.set(family, { family, metrics: [] });
        byFamily.get(family)!.metrics.push({ key: m, title: metricTitle(m, registry, 'short'), label: metricTitle(m, registry) });
    }
    return FAMILY_ORDER.filter((f) => byFamily.has(f)).map((f) => byFamily.get(f)!);
}

let builderTeamMetrics: Set<string> | undefined;

/**
 * A team-mode ?x=/?y= the builder plots: one its dropdowns offer (metricRail), else the fallback axis. The value goes
 * straight into the Data API select, so without this any team_summaries column could be plotted, the Plus boards'
 * derived columns included (luck, expected turnovers, points per drive), past the Plus gate (utils/plus.ts
 * isPlusBuilderChart gates only the dropdown's Plus stats), and each made-up column would mint its own cache key.
 */
export function builderTeamAxis(metric: string | null, fallback: string): string {
    builderTeamMetrics ??= new Set(metricRail().flatMap((f) => f.metrics.map((m) => m.key)));
    return metric && builderTeamMetrics.has(metric) ? metric : fallback;
}

/**
 * The builder's Plus stats (owner 2026-12-06), as their base columns: early-down EPA, non-explosive EPA/play, line
 * yards, opportunity rate, available-yards % and havoc. Each counts with its offense / defense / margin side and its
 * pass / rush split, and its `_rank` column. The middleware gates a builder URL that plots one (utils/plus.ts isPlusBuilderChart).
 */
const PLUS_BUILDER_BASES = ['early_down_EPA', 'nonExplosiveEpaPerPlay', 'line_yards', 'opportunity_rate', 'available_yards_pct', 'havoc'];
/** Plus in the builder only (ACC-2026-0712): EPA per drive, EPA per game and the red zone. Team Leaders keeps them free. */
const BUILDER_ONLY_BASES = ['EPAdrive', 'EPAgame', 'red_zone_success'];
/** The same, by full name: a side's own start position stays free, and the strength faced carries its side in front. */
const BUILDER_ONLY_KEYS = ['start_position_margin', 'off_strength_faced', 'def_strength_faced'];

const unranked = (key: string) => key.replace(/_rank$/, '');
const baseColumn = (key: string) => unranked(key).replace(/_(pass|rush)$/, '').replace(/_(off|def|margin)$/, '');

/** `shared`: the viewer has the Team Leaders preview, whose two free Havoc rates the builder then plots free too. */
export function isPlusBuilderMetric(key: string, shared = false): boolean {
    return BUILDER_ONLY_KEYS.includes(unranked(key)) || BUILDER_ONLY_BASES.includes(baseColumn(key))
        || (shared ? isPlusTeamMetric(key) : PLUS_BUILDER_BASES.includes(baseColumn(key)));
}

// The Team Leaders preview shares the standard boards' two overall Havoc
// rates. Splits and margins still follow their base column, including ranks.
export function isPlusTeamMetric(key: string): boolean {
    return !/^havoc_(off|def)(_rank)?$/.test(key) && PLUS_BUILDER_BASES.includes(baseColumn(key));
}

export function chartFilterCaption(league: League, group: string, conference: string, playerFilters = ''): string {
    const college = league === 'cfb' ? `FBS groups - ${group}, Conferences - ${conference}` : '';
    const filters = [college, playerFilters].filter(Boolean).join(', ');
    return filters ? `Filters: ${filters}` : '';
}

export function chartTitle(x: string, y: string, season: string | number, filtered: boolean, registry = false): string {
    return `${metricTitle(y, registry)} vs ${metricTitle(x, registry)} (${season})${filtered ? ' (Filtered)' : ''}`;
}

/** Two different keys for the Random button; `rand` is injectable so tests are deterministic. */
export function randomAxes(keys: string[], rand: () => number = Math.random): [string, string] {
    const i = Math.floor(rand() * keys.length);
    let j = Math.floor(rand() * (keys.length - 1));
    if (j >= i) j += 1;
    return [keys[i], keys[j]];
}

/** Quadrant captions. Axes are flipped so better is up and right; an axis with no better side reads High/Low. */
export function quadrantLabels(xTitle: string, yTitle: string, xRanked = true, yRanked = true) {
    const [up, down] = yRanked ? ['Better', 'Worse'] : ['High', 'Low'];
    const [right, left] = xRanked ? ['Better', 'Worse'] : ['High', 'Low'];
    return {
        topRight: `${up} ${yTitle} / ${right} ${xTitle}`, topLeft: `${up} ${yTitle} / ${left} ${xTitle}`,
        bottomRight: `${down} ${yTitle} / ${right} ${xTitle}`, bottomLeft: `${down} ${yTitle} / ${left} ${xTitle}`,
    };
}

/** The text a screen reader gets for the canvas: team count, both medians, and what the corners mean. */
export function chartSummary(teams: number, x: { title: string; median: string }, y: { title: string; median: string }, q: ReturnType<typeof quadrantLabels>, noun = 'teams'): string {
    return `${teams} ${noun}. Median ${x.title}: ${x.median}. Median ${y.title}: ${y.median}. `
        + `Top right: ${q.topRight}. Bottom left: ${q.bottomLeft}.`;
}

/** The one-line empty state when the loaded season has no values to plot, or null when there is something to draw. */
export function emptyChartMessage(points: { x: unknown; y: unknown }[], x: string, y: string, season: string | number, registry = false,
    title: (m: string) => string = (m) => metricTitle(m, registry)): string | null {
    const has = (k: 'x' | 'y') => points.some((p) => Number.isFinite(p[k]));
    const missing = [!has('x') && x, !has('y') && y].filter((m): m is string => !!m);
    if (points.length > 0 && missing.length === 0) return null;
    const metrics = missing.length === 1 ? title(missing[0]) : `${title(x)} vs ${title(y)}`;
    return `No data for ${metrics} in ${season}.`;
}

export function builderUrl(league: League, s: { season: string | number; x: string; y: string; hl?: string; mode?: MarkMode }): string {
    const q = new URLSearchParams({ season: String(s.season), x: s.x, y: s.y });
    if (s.hl?.trim()) q.set('hl', s.hl.trim());
    if (s.mode === 'dots') q.set('mode', 'dots');
    return leaguePath(league, `/charts/builder?${q}`);
}

/**
 * 'leaderboards-v2' Chart This on a team board: the sorted metric's offense and defense (x and y) for the offensive,
 * defensive and net boards (EPA/play's pair from EPAplay_def, EPAplay_margin or EPAplay_off; Adj EPA/play's from
 * net_adj_epa), when the builder plots both; null for any other board.
 */
export function boardChartAxes(category: string, metric: string, league: League): [string, string] | null {
    if (!['offensive', 'defensive', 'differential'].includes(category)) return null;
    const x = modifyMetricForCategory('offensive', metric, league);
    const y = modifyMetricForCategory('defensive', metric, league);
    return builderTeamAxis(x, '') === x && builderTeamAxis(y, '') === y ? [x, y] : null;
}

/** Chart This on a player board: the sorted metric against the category's other headline axis, when the builder plots it. */
export function playerBoardChartAxes(category: string, metric: string): [string, string] | null {
    if (!(PLAYER_CATEGORIES as readonly string[]).includes(category)) return null;
    const c = category as PlayerCategory;
    if (!Object.hasOwn(PLAYER_AXES[c], metric)) return null;
    const [dx, dy] = PLAYER_DEFAULT_AXES[c];
    return [metric, metric === dy ? dx : dy];
}

/**
 * Keep a builder navigation on the uncacheable /preview surface when it started there (as Footer.astro does
 * for links): a public URL can serve its cached copy, which has no v2 props.
 */
export function keepPreviewSurface(target: string, pathname: string): string {
    const onPreview = pathname === PREVIEW_PATH_PREFIX || pathname.startsWith(`${PREVIEW_PATH_PREFIX}/`);
    return onPreview ? `${PREVIEW_PATH_PREFIX}${target}` : target;
}

// ---- Player mode ('chart-builder-players', roadmap S4.2) ----

/** [multiplier, power10, fixed], as SDV_PLAYER_METRIC_FORMATTING_VALUES writes a format. */
type Fmt = [number, number, number];
const INT: Fmt = [1, 2, 0];
const NUM: Fmt = [1, 2, 2];
const ONE: Fmt = [1, 2, 1];
const PCT: Fmt = [100, 2, 1];
/**
 * A plottable player column. `counting`: a season total with no `_rank` column, so it is never shaded and
 * its axis reads High/Low. `lower`: rank 1 is the lowest value (the producer ranks INTs, sacks, fumbles and
 * stuff rate that way), so the axis flips to keep better up and right.
 */
export interface PlayerAxis { title: string; fmt: Fmt; pct?: true; counting?: true; lower?: true }

/**
 * Every column a category's chart can plot: the season boards' metrics (same titles) and the other ranked
 * columns both leagues' tables carry (checked against the live cfb 2026 and nfl 2025 tables).
 */
export const PLAYER_AXES: Record<PlayerCategory, Record<string, PlayerAxis>> = {
    passing: {
        dropbacks: { title: 'Dropbacks', fmt: INT, counting: true },
        // the attempts Comp % divides by; the college table's own `att` leaves interceptions out
        comppct_n: { title: 'Attempts', fmt: INT, counting: true },
        TEPA: { title: 'EPA', fmt: NUM },
        EPAplay: { title: 'EPA/DB', fmt: NUM },
        EPAgame: { title: 'EPA/Game', fmt: NUM },
        success: { title: 'Pass SR%', fmt: PCT, pct: true },
        comppct: { title: 'Comp %', fmt: PCT, pct: true },
        yards: { title: 'Pass Yds', fmt: INT },
        sack_adj_yards: { title: 'Sack-Adj Yds', fmt: INT },
        yardsdropback: { title: 'Yards/DB', fmt: NUM },
        yardsgame: { title: 'Yards/Game', fmt: ONE },
        passing_td: { title: 'Pass TD', fmt: INT },
        pass_int: { title: 'INT', fmt: INT, lower: true },
        sacked: { title: 'Sacks', fmt: INT, lower: true },
        boom_rate: { title: 'Boom %', fmt: PCT, pct: true },
    },
    rushing: {
        plays: { title: 'Carries', fmt: INT, counting: true },
        TEPA: { title: 'EPA', fmt: NUM },
        EPAplay: { title: 'EPA/Rush', fmt: NUM },
        EPAgame: { title: 'EPA/Game', fmt: NUM },
        success: { title: 'Rush SR%', fmt: PCT, pct: true },
        yards: { title: 'Yards', fmt: INT },
        yardsplay: { title: 'Yards/Rush', fmt: NUM },
        yardsgame: { title: 'Yards/Game', fmt: ONE },
        rushing_td: { title: 'Rush TD', fmt: INT },
        fumbles: { title: 'Fumbles', fmt: INT, lower: true },
        boom_rate: { title: 'Boom %', fmt: PCT, pct: true },
        stuff_rate: { title: 'Stuff %', fmt: PCT, pct: true, lower: true },
    },
    receiving: {
        targets: { title: 'Targets', fmt: INT, counting: true },
        comp: { title: 'Catches', fmt: INT, counting: true },
        TEPA: { title: 'EPA', fmt: NUM },
        EPAplay: { title: 'EPA/Tgt', fmt: NUM },
        EPAgame: { title: 'EPA/Game', fmt: NUM },
        success: { title: 'Rec SR%', fmt: PCT, pct: true },
        catchpct: { title: 'Catch %', fmt: PCT, pct: true },
        yards: { title: 'Yards', fmt: INT },
        yardsplay: { title: 'Yards/Tgt', fmt: NUM },
        yardsgame: { title: 'Yards/Game', fmt: ONE },
        passing_td: { title: 'Rec TD', fmt: INT },
        fumbles: { title: 'Fumbles', fmt: INT, lower: true },
        boom_rate: { title: 'Boom %', fmt: PCT, pct: true },
    },
};

export const PLAYER_CATEGORY_TITLES: Record<PlayerCategory, string> = { passing: 'Passing', rushing: 'Rushing', receiving: 'Receiving' };
/** What a category's point is called in counts and summaries. */
export const PLAYER_NOUN: Record<PlayerCategory, string> = { passing: 'passers', rushing: 'rushers', receiving: 'receivers' };
/** A new player chart's axes: the boards' headline pair. */
export const PLAYER_DEFAULT_AXES: Record<PlayerCategory, [string, string]> = {
    passing: ['EPAplay', 'success'], rushing: ['EPAplay', 'success'], receiving: ['EPAplay', 'success'],
};
/** The volume column the minimum filters on, and its label: the all-time boards' sample columns. */
export const PLAYER_VOLUME: Record<PlayerCategory, { column: string; label: string }> = {
    passing: ALL_TIME_MIN_SAMPLE.passing, rushing: ALL_TIME_MIN_SAMPLE.rushing, receiving: ALL_TIME_MIN_SAMPLE.receiving,
};
/** The position filter's order; `other` is the producer's bucket for everyone else. */
const POSITION_ORDER = ['QB', 'RB', 'WR', 'TE', 'other'] as const;

/** `category` from the URL, or passing. */
export function playerCategory(value: string | null | undefined): PlayerCategory {
    return (PLAYER_CATEGORIES as readonly string[]).includes(value ?? '') ? value as PlayerCategory : 'passing';
}

/** An axis from the URL when the category can plot it, else the category's default (a column never reaches the API unchecked). */
export function playerAxes(category: PlayerCategory, x: string | null, y: string | null): [string, string] {
    const ok = (m: string | null): m is string => !!m && Object.hasOwn(PLAYER_AXES[category], m);
    const [dx, dy] = PLAYER_DEFAULT_AXES[category];
    // links from before Attempts moved to `comppct_n`
    if (category === 'passing') [x, y] = [x, y].map((m) => (m === 'att' ? 'comppct_n' : m));
    return [ok(x) ? x : dx, ok(y) ? y : dy];
}

export function playerMetricTitle(category: PlayerCategory, metric: string): string {
    return PLAYER_AXES[category][metric]?.title ?? metric;
}

/**
 * A player value as the season boards write it (roundNumber with the column's format; `%` on a rate). `group`
 * ('football-count-grouping', a prop the page reads per request): a whole count (no decimals, no %) grouped by
 * thousands, as `formatPlayerMetric` groups the boards' counts.
 */
export function formatPlayerAxis(category: PlayerCategory, metric: string, value: unknown, group = false): string {
    const v = typeof value === 'number' ? value : value === null || value === undefined || value === '' ? NaN : Number(value);
    if (!Number.isFinite(v)) return '—';
    const a = PLAYER_AXES[category][metric];
    const [m, p, f] = a?.fmt ?? NUM;
    const text = roundNumber(v * m, p, f);
    return a?.pct ? `${text}%` : `${f === 0 ? groupCount(text, group) : text}`;
}

/** The player menus: one family, the category's columns in board order. */
export function playerRail(category: PlayerCategory): RailFamily[] {
    return [{ family: PLAYER_CATEGORY_TITLES[category], metrics: Object.entries(PLAYER_AXES[category]).map(([key, a]) => ({ key, title: a.title, label: a.title })) }];
}

/** Position values the URL may carry: one of POSITION_ORDER, or all. */
export function playerPosition(value: string | null | undefined): string {
    return (POSITION_ORDER as readonly string[]).includes(value ?? '') ? value as string : 'all';
}

/** A minimum from the URL: a whole number >= 0 (anything else is no minimum). */
export function playerMinimum(value: string | null | undefined): number {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? Math.min(n, 10000) : 0;
}

export interface PlayerChartPoint { pos?: string | null; vol?: number | null }
/** The players a position and a volume minimum keep (a null volume never clears a minimum above 0). */
export function filterPlayers<T extends PlayerChartPoint>(points: readonly T[], pos: string, min: number): T[] {
    return points.filter((p) => (pos === 'all' || p.pos === pos) && (min <= 0 || (p.vol ?? 0) >= min));
}

/**
 * The filters a Plot keeps: within the loaded category both carry over; into another category neither does,
 * since a minimum counts the old category's volume and a position may have nobody there (WR passers).
 */
export function carriedFilters(next: PlayerCategory, loaded: PlayerCategory | undefined, pos: string, min: number): { pos: string; min: number } {
    return next === loaded ? { pos, min } : { pos: 'all', min: 0 };
}

/** A table/chart sort on one axis that puts players with no value last whichever way it runs (never read as 0). */
export function compareAxis(a: unknown, b: unknown, ascending: boolean): number {
    const fa = typeof a === 'number' && Number.isFinite(a);
    const fb = typeof b === 'number' && Number.isFinite(b);
    if (!fa || !fb) return Number(!fa) - Number(!fb);
    return ascending ? (a as number) - (b as number) : (b as number) - (a as number);
}

/** The position filter's options: the groups the season's rows carry, in POSITION_ORDER. */
export function positionsPresent(points: readonly PlayerChartPoint[]): string[] {
    const present = new Set(points.map((p) => p.pos));
    return POSITION_ORDER.filter((p) => present.has(p));
}

export interface PlayerUrlState {
    season: string | number; category: PlayerCategory; x: string; y: string;
    pos?: string; min?: number; mode?: MarkMode; hl?: string;
}
/** The player chart's shareable URL. Marks default to dots in player mode, so only `mode=logos` is written. */
export function playerBuilderUrl(league: League, s: PlayerUrlState): string {
    const q = new URLSearchParams({ entity: 'player', category: s.category, season: String(s.season), x: s.x, y: s.y });
    if (s.pos && s.pos !== 'all') q.set('pos', s.pos);
    if (s.min && s.min > 0) q.set('min', String(s.min));
    if (s.mode === 'logos') q.set('mode', 'logos');
    if (s.hl?.trim()) q.set('hl', s.hl.trim());
    return leaguePath(league, `/charts/builder?${q}`);
}

/** The href a point's name gets: the player page when 'player-pages' admits the viewer and the id is one it keys on. */
export function playerChartHref(league: League, id: unknown, season: string | number, links: boolean): string | null {
    const key = id === null || id === undefined ? '' : String(id);
    if (!links || !(isEspnAthleteId(key) || (league === 'nfl' && isGsisId(key)))) return null;
    return playerPath(league, key, Number(season));
}
