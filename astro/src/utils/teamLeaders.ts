/**
 * The Team Leaders board ('team-leaders', ACC-2026-0450): /leaders/teams and the /nfl twin rank every stat the chart
 * builder plots over `team_summaries`, as the best team-seasons of all time, one season, or programs (franchises in the
 * NFL) averaged over their seasons. The pure parts; resources/teamLeaders.ts reads and routes/teamLeaders.ts prepares.
 */
import { resolveMetric } from '../resources/metricRegistry';
import { lowerIsBetter, metricRail, type RailFamily } from './chartBuilder';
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
/** Shown beside whichever stat is sorted. */
export const TEAM_LEADERS_COMPANIONS = ['net_adj_epa', 'adj_off_epa', 'adj_def_epa', 'EPAplay_off', 'EPAplay_def'];

/** Run-blocking stats have no pass-play value: the tables carry these columns empty (every CFB row, all but 5 of 893 NFL rows, 2026-12-22).
 *  The pass rate on pass plays (and rush on rush) is 100% for everyone,
 *  and the opportunity rate is the rush one under the same label. */
const NO_VALUE = /^(play_stuffed|line_yards|opportunity_rate)_(off|def)_pass$|^(pass|rush)rate_(off|def)_\3$|^opportunity_rate_(off|def)$/;
export const TEAM_LEADER_METRICS: RailFamily[] = metricRail(undefined, true)
    .map((f) => ({ ...f, metrics: f.metrics.filter((m) => !NO_VALUE.test(m.key)) }));

/** A season's running total rather than a rate: it grows with the games played. Turnovers are per game. */
export const isTotal = (metric: string): boolean => /^(TEPA|yards|plays|drives|total_(available|gained)_yards)_/.test(metric);

/** Stats a program's average counts season by season: totals, and per-game figures (`turnovers` too). The rest are per play, so weighted by plays. */
export const isPerSeason = (metric: string): boolean => isTotal(metric) || /game_|^turnover/.test(metric);

/** The menu of a view. Over many seasons the lowest total belongs to the shortest season (2020's, and the one being played), so those stats are ranked within one season only. */
export const teamLeaderMetrics = (view: TeamLeadersView): RailFamily[] => (view.kind === 'season' ? TEAM_LEADER_METRICS
    : TEAM_LEADER_METRICS.map((f) => ({ ...f, metrics: f.metrics.filter((m) => !(isTotal(m.key) && lowLeads(m.key))) })));

export interface TeamLeaderRow {
    season: number
    team_id: number | string
    pos_team: string
    conference: string | null
    [stat: string]: string | number | null
}

export interface ProgramRow { team_id: number | string; pos_team: string; conference: string | null; seasons: number; first: number; last: number; value: number }

/** The stat and view a URL asks for. The stat reaches the Data API's select, so one the menu does not list falls back; so does a season the site has no pages for. */
export function parseTeamLeaders(params: URLSearchParams, league: FootballLeague): { metric: string; view: TeamLeadersView } {
    const raw = params.get('season') ?? '';
    const season = /^\d{4}$/.test(raw) ? Number(raw) : null;
    const view: TeamLeadersView = params.get('view') === 'programs' ? { kind: 'programs' }
        : season !== null && LEAGUES[league].seasons.includes(season) ? { kind: 'season', season } : { kind: 'all-time' };
    const sort = params.get('sort');
    return { metric: sort && teamLeaderMetrics(view).some((f) => f.metrics.some((m) => m.key === sort)) ? sort : TEAM_LEADERS_DEFAULT, view };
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
