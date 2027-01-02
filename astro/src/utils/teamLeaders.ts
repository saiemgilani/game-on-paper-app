/**
 * The Team Leaders board ('team-leaders', ACC-2026-0450): /leaders/teams and the /nfl twin rank every stat the chart
 * builder plots over `team_summaries`, as the best team-seasons of all time, one season, or programs (franchises in the
 * NFL) averaged over their seasons. The pure parts; resources/teamLeaders.ts reads and routes/teamLeaders.ts prepares.
 */
import { resolveMetric } from '../resources/metricRegistry';
import { builderTeamAxis, builderUrl, isPlusBuilderMetric, isPlusTeamMetric, lowerIsBetter, metricRail, type RailFamily } from './chartBuilder';
import { isPlusPreset } from './chartPresets';
import { hasPlusView, isFeatureEnabled } from './features';
import { LEAGUES, leaguePath } from './league';
import { formatNumberForMetric, roundNumber } from './misc';

export type FootballLeague = 'cfb' | 'nfl';
export type TeamLeadersView = { kind: 'all-time' } | { kind: 'programs' } | { kind: 'season'; season: number };

export const TEAM_LEADERS_DEFAULT = 'net_adj_epa';
/** The all-time board's length, as the all-time player boards'. */
export const TEAM_LEADERS_LIMIT = 100;
/** A team-season under this many plays (early play-by-play gaps, short 2020 seasons) is left out of the pooled views: its rates are too noisy to compare. */
export const TEAM_LEADERS_MIN_PLAYS = 400;
/** A program is ranked once this many of its seasons count. */
export const PROGRAM_MIN_SEASONS = 3;

/** Beside the run-blocking stats on pass plays, which metricRail leaves out: the pass rate on pass plays (and rush on rush) is 100% for everyone,
 *  and the opportunity rate is the rush one under the same label. */
const NO_VALUE = /^(pass|rush)rate_(off|def)_\1$|^opportunity_rate_(off|def)$/;
export const TEAM_LEADER_METRICS: RailFamily[] = metricRail(undefined, true)
    .map((f) => ({ ...f, metrics: f.metrics.filter((m) => !NO_VALUE.test(m.key)) }));

const metrics = new Set(TEAM_LEADER_METRICS.flatMap(f => f.metrics.map(m => m.key)));

// A rank selects its underlying measure. The unsplit opportunity rate is the rushing column.
const canonicalMetric = (key: string) => key.replace(/_rank$/, '').replace(/^opportunity_rate_(off|def)$/, '$&_rush');

// Only offer axes the viewer can use with the focal metric. A free focal
// metric must still produce a free chart when a subscriber shares the link.
export function seasonChartCompanions([x, ...rest]: string[]): string[] {
    if (!builderTeamAxis(x, '')) return [];
    // Old saved boards can still sort by the opposite share. Plotting a
    // share against its exact complement would draw the same line every year.
    const opposite = x.replace(/^(rush|pass)(?=rate_(off|def)$)/, phase => phase === 'pass' ? 'rush' : 'pass');
    const axes = rest.filter(key => key !== x && key !== opposite && builderTeamAxis(key, '')
        && (isPlusBuilderMetric(x, true) || !(isPlusBuilderMetric(key, true) || isPlusPreset(x, key))));
    // A margin already includes the two unit values. Prefer a second
    // margin for the same split before offering its components.
    if (x.includes('_margin')) {
        // A reader may hide the first choice. Keep the remaining margins
        // ahead of either component without reordering the table itself.
        axes.sort((a, b) => Number(b.includes('_margin')) - Number(a.includes('_margin')));
    }
    // On share boards prefer a comparable game pace over season totals
    // when both efficiency measures are hidden. Explicit sorts still win.
    if (/^(pass|rush)rate_(off|def)$/.test(x)) {
        const pace = axes.findIndex(key => key.startsWith('playsgame_') && /_(pass|rush)$/.test(key));
        const volume = axes.findIndex(key => key.startsWith('plays_'));
        if (volume >= 0 && pace > volume) axes.splice(volume, 0, ...axes.splice(pace, 1));
    }
    // Compare per-game production with same-split pace before cumulative play volume.
    const perGame = /^(?:yardsgame|EPAgame|drivesgame)_(off|def)(?:_(?:pass|rush))?$/;
    if (perGame.test(x)) {
        const suffix = x.slice(x.indexOf('_'));
        const pace = axes.indexOf('playsgame' + suffix);
        const volume = axes.indexOf('plays' + suffix);
        if (volume >= 0 && pace > volume) axes.splice(volume, 0, ...axes.splice(pace, 1));
    }
    // When teams play the same number of games, a total and its per-game
    // version scale together. Keep both available for an explicit sort.
    const total = (key: string) => key.replace(/^(yards|plays|drives)game_/, '$1_').replace(/^EPAgame_/, 'TEPA_');
    const focal = total(x);
    const twin = axes.findIndex(key => total(key) === focal);
    if (twin >= 0) axes.push(...axes.splice(twin, 1));
    return axes;
}

export function seasonLeaderChart(league: FootballLeague, season: number, columns: string[]) {
    const [y] = seasonChartCompanions(columns);
    return y ? builderUrl(league, { season, x: columns[0], y }) : null;
}

export function advancedTeamMetrics(locals: App.Locals): boolean {
    return !isFeatureEnabled('gop-plus', locals) || hasPlusView(locals);
}

// Select only registered measures. A second column never changes which teams qualify,
// the season rank, or the top 100. Filter paid columns before the API read as well as rendering.
export function teamLeaderColumns(metric: string, advanced: boolean, localSort: string | null = null): string[] {
    metric = canonicalMetric(metric);
    if (!metrics.has(metric) || (!advanced && isPlusTeamMetric(metric))) metric = TEAM_LEADERS_DEFAULT;
    const [, base, side, split = ''] = metric.match(/^(.*)_(off|def|margin)(_rush|_pass)?$/) ?? [];
    const group = (keys: string) => keys.split(' ').map(key => key + '_' + side + split);
    let others: string[];
    let limit = metric === 'EPAplay_off' ? 8 : 7;
    if (metric === 'net_adj_epa') {
        others = ['adj_off_epa', 'adj_def_epa', 'EPAplay_off', 'EPAplay_def', 'plays_off', 'plays_def'];
    } else if (metric.startsWith('adj_') || metric.endsWith('_strength_faced')) {
        // The opponent context for a team's offense is the defenses it faced (and vice versa).
        const unit = metric === 'adj_off_epa' || metric === 'def_strength_faced' ? 'off' : 'def';
        others = ['adj_' + unit + '_epa', 'EPAplay_' + unit, unit === 'off' ? 'def_strength_faced' : 'off_strength_faced',
            'net_adj_epa', 'success_' + unit, 'explosive_' + unit, 'plays_' + unit];
    } else if (!side) {
        others = ['net_adj_epa', 'adj_off_epa', 'adj_def_epa', 'off_strength_faced', 'def_strength_faced', 'EPAplay_off', 'EPAplay_def'];
    } else if ((base === 'passrate' || base === 'rushrate') && side !== 'margin') {
        // Play selection vs results on those plays. The opposite rate is exactly 1 minus this one.
        const phase = base === 'passrate' ? '_pass' : '_rush';
        others = [...group('EPAplay success plays').map(key => key + phase), ...group('plays EPAplay success'),
            'playsgame_' + side + phase];
        limit++;
        // Shared and saved boards can still sort on a former companion. Only
        // include that registered column on request, under the same tier filter.
        if (localSort && group('playsgame passrate rushrate yardsplay yards').includes(localSort) && localSort !== metric) {
            others.push(localSort);
            limit++;
        }
    } else if (side === 'margin') {
        const root = base === 'turnover' ? 'turnovers' : base;
        others = [root + '_off' + split, root + '_def' + split, 'EPAplay_margin' + split,
            'success_margin' + split, 'net_adj_epa', 'plays_off' + split, 'plays_def' + split];
        // Rate boards otherwise have only one other margin. Offer a same-split
        // fallback when that one is hidden, and always keep both play counts.
        if (base === 'EPAplay' || base === 'success') others.push('yardsplay_margin' + split);
        limit++;
    } else {
        let keys = 'EPAplay success explosive yardsplay plays early_down_EPA nonExplosiveEpaPerPlay';
        if (metric === 'EPAplay_off') keys = 'success havoc plays early_down_EPA nonExplosiveEpaPerPlay available_yards_pct';
        else if (metric === 'EPAplay_def') keys = 'success havoc explosive plays';
        else if (/stuffed|opportunity|line_yards/.test(base)) keys = 'play_stuffed success EPAplay explosive plays line_yards opportunity_rate';
        else if (/^(third_down|late_down|red_zone)/.test(base)) keys = 'third_down_success third_down_distance late_down_success red_zone_success success EPAplay plays';
        else if (/^(drives|drivesgame)$/.test(base)) keys = 'drives drivesgame EPAdrive yardsdrive playsdrive plays playsgame';
        else if (/^(total_available_yards|total_gained_yards|available_yards_pct)$/.test(base))
            keys = 'total_gained_yards total_available_yards available_yards_pct drives yardsdrive EPAdrive start_position';
        else if (/drive|start_position|pts_per/.test(base)) keys = 'EPAdrive yardsdrive playsdrive drives pts_per_opp start_position available_yards_pct';
        else if (/turnover|havoc/.test(base)) keys = 'havoc turnovers play_stuffed EPAplay success explosive plays';
        else if (/^(TEPA|EPAgame)$/.test(base)) keys = 'TEPA EPAgame EPAplay plays playsgame success explosive';
        else if (/^(yards|yardsgame)$/.test(base)) keys = 'yards yardsgame yardsplay plays playsgame EPAplay success';
        else if (/rate|game|^plays$/.test(base)) keys = 'plays playsgame passrate EPAplay yardsplay success yards';
        others = group(keys);
        if (base === 'EPAdrive') {
            // A per-drive value can be compared with possessions per game
            // without giving longer schedules more weight.
            others.push(...group('drivesgame'));
            limit++;
        }
        if (others.filter(k => metrics.has(k)).length < 4) others.push(...group('EPAplay success yardsplay explosive plays'), 'net_adj_epa');
        // Pair raw and adjusted EPA on both unit boards. Keep every existing subscriber comparison.
        if (metric === 'EPAplay_def' || metric === 'EPAplay_off') others.unshift('adj_' + side + '_epa');
        // A split count reflects both tempo and play selection. Compare it to
        // its share of all plays, not the constant rate within that split.
        if ((base === 'plays' || base === 'playsgame') && split) {
            // If share is hidden, compare volume with the same unit's total
            // on the same basis. Keep existing sort companions available.
            others.unshift(split.slice(1) + 'rate_' + side, base + '_' + side);
            limit++;
        }
    }
    return [...new Set([metric, ...others])].filter(k => metrics.has(k) && (advanced || !isPlusTeamMetric(k))).slice(0, limit);
}

/** A season's running total rather than a rate: it grows with the games played. Turnovers are per game. */
export const isTotal = (metric: string): boolean => /^(TEPA|yards|plays|drives|total_(available|gained)_yards)_/.test(metric);

/** Stats a program's average counts season by season: totals, and per-game figures (`turnovers` too). The rest are per play, so weighted by plays. */
export const isPerSeason = (metric: string): boolean => isTotal(metric) || /game_|^turnover/.test(metric);

// Over many seasons the lowest total belongs to the shortest season. Keep those stats within a single year.
function available(key: string, view: TeamLeadersView, advanced: boolean): boolean {
    return metrics.has(key) && (advanced || !isPlusTeamMetric(key)) && (view.kind === 'season' || !isTotal(key) || !lowLeads(key));
}

export function teamLeaderMetrics(view: TeamLeadersView, advanced = true): RailFamily[] {
    return TEAM_LEADER_METRICS.map(f => ({ ...f, metrics: f.metrics.filter(m => available(m.key, view, advanced)) }))
        .filter(f => f.metrics.length > 0);
}

export interface TeamLeaderRow {
    season: number
    team_id: number | string
    pos_team: string
    conference: string | null
    [stat: string]: string | number | null
}

export interface ProgramRow { team_id: number | string; pos_team: string; conference: string | null; seasons: number; first: number; last: number; value: number }

/** The stat and view a URL asks for. The stat reaches the Data API's select, so one the menu does not list falls back; so does a season the site has no pages for. */
export function parseTeamLeaders(params: URLSearchParams, league: FootballLeague, advanced = true): { metric: string; view: TeamLeadersView } {
    const raw = params.get('season') ?? '';
    const season = /^\d{4}$/.test(raw) ? Number(raw) : null;
    const view: TeamLeadersView = params.get('view') === 'programs' ? { kind: 'programs' }
        : season !== null && LEAGUES[league].seasons.includes(season) ? { kind: 'season', season } : { kind: 'all-time' };
    const sort = canonicalMetric(params.get('sort') ?? '');
    return { metric: available(sort, view, advanced) ? sort : TEAM_LEADERS_DEFAULT, view };
}

export function teamLeadersPath(league: FootballLeague, metric: string, view: TeamLeadersView): string {
    const q = new URLSearchParams();
    if (view.kind === 'programs') q.set('view', 'programs');
    if (view.kind === 'season') q.set('season', String(view.season));
    if (metric !== TEAM_LEADERS_DEFAULT) q.set('sort', metric);
    const search = q.toString();
    return leaguePath(league, `/leaders/teams${search ? `?${search}` : ''}`);
}

export const lowLeads = (metric: string): boolean => lowerIsBetter(metric, true, true);

/** The plays a stat is over: its side's (a net stat's offense), and its pass or rush plays when it is split. */
export function playsColumn(metric: string): string {
    const side = /(^|_)def(_|$)/.test(metric) ? 'def' : 'off';
    return `plays_${side}${metric.match(/_(pass|rush)$/)?.[0] ?? ''}`;
}
/** The side's whole-game plays, which TEAM_LEADERS_MIN_PLAYS is counted on. */
export const floorColumn = (metric: string): string => playsColumn(metric).replace(/_(pass|rush)$/, '');

export function formatTeamStat(metric: string, value: unknown): string {
    if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '-';
    const v = Number(value);
    switch (resolveMetric(metric)?.format) {
        case 'pct1': return `${roundNumber(v * 100, 1, 1)}%`;
        case 'int': return Math.round(v).toLocaleString('en-US');
        case 'num1': return roundNumber(v, 1, 1);
        case 'num2': return roundNumber(v, 2, 2);
        default: return formatNumberForMetric(metric, v);
    }
}

/**
 * Each program's average season, weighted by the plays behind the stat unless isPerSeason, best first. Keyed on the team id, so a school that
 * changed its name is one program; it is listed under its latest counted season's name and conference.
 */
export function rankPrograms(rows: TeamLeaderRow[], metric: string): ProgramRow[] {
    const plays = playsColumn(metric);
    const programs = new Map<string, ProgramRow & { weight: number; sum: number }>();
    for (const r of rows) {
        const [value, weight] = [r[metric], isPerSeason(metric) ? 1 : r[plays]].map((x) => (x === null || x === undefined ? NaN : Number(x)));
        if (!Number.isFinite(value) || !(weight > 0)) continue;
        const key = String(r.team_id);
        const p = programs.get(key) ?? { team_id: r.team_id, pos_team: r.pos_team, conference: r.conference, seasons: 0, first: r.season, last: r.season, value: 0, weight: 0, sum: 0 };
        if (r.season >= p.last) Object.assign(p, { last: r.season, pos_team: r.pos_team, conference: r.conference });
        p.first = Math.min(p.first, r.season);
        p.seasons += 1;
        p.weight += weight;
        p.sum += value * weight;
        programs.set(key, p);
    }
    const sign = lowLeads(metric) ? 1 : -1;
    return [...programs.values()].filter((p) => p.seasons >= PROGRAM_MIN_SEASONS)
        .map(({ weight, sum, ...p }) => ({ ...p, value: sum / weight }))
        .sort((a, b) => sign * (a.value - b.value));
}
