/**
 * The metric pages ('metric-pages', ACC-2026-0610): every stat of the season leaderboards at a lasting address of its own,
 *   /metrics                                 the list
 *   /metrics/<slug>                          what it is, this season's best, the best seasons and a link to every season
 *   /metrics/<slug>/<season>                 the season's board
 *   /metrics/<slug>/<season>/<conference>    one conference's (or NFL division's) part of it
 * and the /nfl twins. The catalog and the pure parts; routes/metricPages.ts reads. A slug is part of a public address:
 * add new ones, never rename one.
 */
import { LOW_ATTRIBUTION_SEASONS } from './targetEpaShade';
import { ALL_TIME_MIN_SAMPLE, METRIC_YEAR, SDV_PLAYER_METRIC_CATEGORIES, allTimeMetrics } from './constants';
import type { ConferenceOption } from './conferenceFilter';
import { LEAGUES, leaguePath } from './league';
import { generateColorRampValue, numberOrNull } from './misc';
import { formatPlayerMetric, percentileOf } from './players';
import { formatTeamStat, lowLeads, TEAM_LEADERS_MIN_PLAYS, type FootballLeague } from './teamLeaders';

export type MetricGroup = 'net' | 'offense' | 'defense' | 'passing' | 'rushing' | 'receiving';
export interface MetricPage {
    slug: string;
    group: MetricGroup;
    kind: 'team' | 'player';
    /** the season board it is on: /year/<season>/teams/<category> or /players/<category> */
    category: string;
    /** the producer's column */
    metric: string;
    /** the page's name for it, in full */
    name: string;
    /** the value column's short head, the boards' own spelling */
    short: string;
    /** what it measures, in plain words */
    about: string;
}

export const METRIC_GROUPS: { id: MetricGroup; title: string }[] = [
    { id: 'net', title: 'Teams: Net' }, { id: 'offense', title: 'Teams: Offense' }, { id: 'defense', title: 'Teams: Defense' },
    { id: 'passing', title: 'Players: Passing' }, { id: 'rushing', title: 'Players: Rushing' }, { id: 'receiving', title: 'Players: Receiving' },
];

const EPA = 'Expected points added (EPA) is how much a play changed the points a team can expect to score.';
const SUCCESS = 'A play is successful when it adds expected points.';
const DROPBACK = 'Dropbacks are pass attempts and sacks.';

const team = (group: MetricGroup, category: string) => (slug: string, metric: string, name: string, short: string, about: string): MetricPage =>
    ({ slug, group, kind: 'team', category, metric, name, short, about });
const net = team('net', 'differential');
const offense = team('offense', 'offensive');
const defense = team('defense', 'defensive');
const player = (category: 'passing' | 'rushing' | 'receiving') => (slug: string, metric: string, name: string, about: string): MetricPage =>
    ({ slug, group: category, kind: 'player', category, metric, name, short: SDV_PLAYER_METRIC_CATEGORIES[category][metric].title, about });
const passing = player('passing');
const rushing = player('rushing');
const receiving = player('receiving');

export const METRIC_PAGES: readonly MetricPage[] = [
    net('net-adjusted-epa', 'net_adj_epa', 'Net Adjusted EPA per Play', 'Adj EPA/Play', `An offense's EPA per play minus what its defense allows, both corrected for the opponents faced. ${EPA}`),
    net('net-epa-per-play', 'EPAplay_margin', 'Net EPA per Play', 'EPA/Play', `An offense's EPA per play minus what its defense allows. ${EPA}`),
    net('net-yards-per-play', 'yardsplay_margin', 'Net Yards per Play', 'Yards/Play', "The yards an offense gains per play minus the yards its defense allows per play."),
    net('net-success-rate', 'success_margin', 'Net Success Rate', 'SR%', `An offense's success rate minus the rate its defense allows, in percentage points. ${SUCCESS}`),

    offense('offense-adjusted-epa', 'adj_off_epa', 'Offensive Adjusted EPA per Play', 'Adj EPA/Play', `The EPA an offense gains per play, corrected for the defenses it faced. ${EPA}`),
    offense('offense-epa-per-play', 'EPAplay_off', 'Offensive EPA per Play', 'EPA/Play', `The EPA an offense gains per play. ${EPA}`),
    offense('offense-yards-per-play', 'yardsplay_off', 'Offensive Yards per Play', 'Yards/Play', 'The yards an offense gains per play.'),
    offense('offense-success-rate', 'success_off', 'Offensive Success Rate', 'SR%', `The share of an offense's plays that are successful. ${SUCCESS}`),
    offense('offense-epa-per-dropback', 'EPAplay_off_pass', 'Offensive EPA per Dropback', 'EPA/DB', `The EPA an offense gains each time it drops back to pass. ${DROPBACK} ${EPA}`),
    offense('offense-yards-per-dropback', 'yardsplay_off_pass', 'Offensive Yards per Dropback', 'Yards/DB', `The yards an offense gains each time it drops back to pass, sack yards taken off. ${DROPBACK}`),
    offense('offense-passing-success-rate', 'success_off_pass', 'Offensive Passing Success Rate', 'Pass SR%', `The share of an offense's dropbacks that are successful. ${SUCCESS} ${DROPBACK}`),
    offense('offense-epa-per-rush', 'EPAplay_off_rush', 'Offensive EPA per Rush', 'EPA/Rush', `The EPA an offense gains per rush. ${EPA}`),
    offense('offense-yards-per-rush', 'yardsplay_off_rush', 'Offensive Yards per Rush', 'Yards/Rush', 'The yards an offense gains per rush.'),
    offense('offense-rushing-success-rate', 'success_off_rush', 'Offensive Rushing Success Rate', 'Rush SR%', `The share of an offense's rushes that are successful. ${SUCCESS}`),
    offense('offense-havoc-allowed', 'havoc_off', 'Offensive Havoc Rate Allowed', 'Havoc %', "The share of an offense's plays the defense disrupted, such as a tackle for loss, a forced fumble, an interception or a pass broken up."),

    defense('defense-adjusted-epa', 'adj_def_epa', 'Defensive Adjusted EPA per Play', 'Adj EPA/Play', `The EPA a defense allows per play, corrected for the offenses it faced. ${EPA}`),
    defense('defense-epa-per-play', 'EPAplay_def', 'Defensive EPA per Play', 'EPA/Play', `The EPA a defense allows per play. ${EPA}`),
    defense('defense-yards-per-play', 'yardsplay_def', 'Defensive Yards per Play', 'Yards/Play', 'The yards a defense allows per play.'),
    defense('defense-success-rate', 'success_def', 'Defensive Success Rate', 'SR%', `The share of opponents' plays against a defense that are successful. ${SUCCESS}`),
    defense('defense-epa-per-dropback', 'EPAplay_def_pass', 'Defensive EPA per Dropback', 'EPA/DB', `The EPA a defense allows each time an opponent drops back to pass. ${DROPBACK} ${EPA}`),
    defense('defense-yards-per-dropback', 'yardsplay_def_pass', 'Defensive Yards per Dropback', 'Yards/DB', `The yards a defense allows each time an opponent drops back to pass, sack yards taken off. ${DROPBACK}`),
    defense('defense-passing-success-rate', 'success_def_pass', 'Defensive Passing Success Rate', 'Pass SR%', `The share of opponents' dropbacks against a defense that are successful. ${SUCCESS} ${DROPBACK}`),
    defense('defense-epa-per-rush', 'EPAplay_def_rush', 'Defensive EPA per Rush', 'EPA/Rush', `The EPA a defense allows per rush. ${EPA}`),
    defense('defense-yards-per-rush', 'yardsplay_def_rush', 'Defensive Yards per Rush', 'Yards/Rush', 'The yards a defense allows per rush.'),
    defense('defense-rushing-success-rate', 'success_def_rush', 'Defensive Rushing Success Rate', 'Rush SR%', `The share of opponents' rushes against a defense that are successful. ${SUCCESS}`),
    defense('defense-havoc-rate', 'havoc_def', 'Defensive Havoc Rate', 'Havoc %', 'The share of plays a defense disrupted, such as a tackle for loss, a forced fumble, an interception or a pass broken up.'),

    passing('passing-epa', 'TEPA', 'Passing EPA', `The total EPA on a passer's dropbacks. ${DROPBACK} ${EPA}`),
    passing('passing-epa-per-dropback', 'EPAplay', 'Passing EPA per Dropback', `The EPA a passer gains per dropback. ${DROPBACK} ${EPA}`),
    passing('passing-success-rate', 'success', 'Passing Success Rate', `The share of a passer's dropbacks that are successful. ${SUCCESS} ${DROPBACK}`),
    passing('sack-adjusted-passing-yards', 'sack_adj_yards', 'Sack-Adjusted Passing Yards', 'Passing yards with the yards lost to sacks taken off.'),
    passing('passing-yards-per-dropback', 'yardsdropback', 'Passing Yards per Dropback', `Passing yards per dropback, with the yards lost to sacks taken off. ${DROPBACK}`),
    passing('dropbacks', 'dropbacks', 'Dropbacks', DROPBACK),

    rushing('rushing-epa', 'TEPA', 'Rushing EPA', `The total EPA on a player's carries. ${EPA}`),
    rushing('rushing-epa-per-carry', 'EPAplay', 'Rushing EPA per Carry', `The EPA a player gains per carry. ${EPA}`),
    rushing('rushing-success-rate', 'success', 'Rushing Success Rate', `The share of a player's carries that are successful. ${SUCCESS}`),
    rushing('rushing-yards', 'yards', 'Rushing Yards', "The yards gained on a player's carries."),
    rushing('rushing-yards-per-carry', 'yardsplay', 'Rushing Yards per Carry', 'The yards a player gains per carry.'),
    rushing('carries', 'plays', 'Carries', 'The times a player ran the ball.'),

    receiving('receiving-epa', 'TEPA', 'Receiving EPA', `The total EPA on the passes thrown to a player. ${EPA}`),
    receiving('receiving-epa-per-target', 'EPAplay', 'Receiving EPA per Target', `The EPA gained per pass thrown to a player. ${EPA}`),
    receiving('receiving-success-rate', 'success', 'Receiving Success Rate', `The share of the passes thrown to a player that are successful. ${SUCCESS}`),
    receiving('receiving-yards', 'yards', 'Receiving Yards', "The yards gained on a player's catches."),
    receiving('receiving-yards-per-target', 'yardsplay', 'Receiving Yards per Target', 'The yards gained per pass thrown to a player.'),
    receiving('catches', 'comp', 'Catches', 'The passes a player caught.'),
    receiving('targets', 'targets', 'Targets', 'The passes thrown to a player, caught or not.'),
    receiving('catch-rate', 'catchpct', 'Catch Rate', 'The share of the passes thrown to a player that were caught.'),
];

const BY_SLUG = new Map(METRIC_PAGES.map((p) => [p.slug, p]));
export const metricPage = (slug: string | undefined): MetricPage | undefined => BY_SLUG.get(slug ?? '');

export function metricPagePath(league: FootballLeague, slug?: string, season?: number, conference?: ConferenceOption | null): string {
    return leaguePath(league, ['/metrics', slug, season, conference?.slug].filter((x) => x !== undefined && x !== null).join('/'));
}

/**
 * The college seasons whose play-by-play names too few targets for a rate per target: the producer publishes none
 * (espn_cfb_receiving, 2026-12-25: catchpct, EPAplay, yardsplay and success are empty for every player in them).
 */
const CFB_NO_TARGET_RATES: readonly number[] = [2004, 2005, 2006, 2007, 2008, 2009, 2010, 2011, 2021, 2022, 2023, 2024];
const PER_TARGET: readonly string[] = ['EPAplay', 'success', 'yardsplay', 'catchpct'];
const lacksSeasons = (p: MetricPage, league: FootballLeague): boolean => league === 'cfb' && p.category === 'receiving' && PER_TARGET.includes(p.metric);

/** The seasons a metric has a page for, newest first: up to the newest one the metrics exist for. */
export const metricSeasons = (p: MetricPage, league: FootballLeague): number[] =>
    LEAGUES[league].seasons.filter((s) => s <= METRIC_YEAR && !(lacksSeasons(p, league) && CFB_NO_TARGET_RATES.includes(s))).toSorted((a, b) => b - a);

/** What a reader of a college target stat has to know: the seasons left out, or the ones whose counts run off. `season` null: every season. */
export function targetNote(p: MetricPage, league: FootballLeague, season: number | null): string | null {
    if (league !== 'cfb' || p.category !== 'receiving') return null;
    if (lacksSeasons(p, league)) return season === null ? 'No numbers for 2004 to 2011 or 2021 to 2024: the play-by-play names too few targets on incomplete passes.' : null;
    if (p.metric !== 'TEPA' && p.metric !== 'targets') return null;
    const off = p.metric === 'targets' ? 'targets run low' : 'receiving EPA runs high';
    if (season === null) return `In 2004, 2008 and 2021 to 2024 the play-by-play names no target on many incomplete passes, so ${off}.`;
    return LOW_ATTRIBUTION_SEASONS.cfb?.includes(season) ? `The ${season} play-by-play names no target on many incomplete passes, so ${off}.` : null;
}

/** Less is better: what a defense allows and the havoc an offense allows. A player's stats all lead high. */
export const lowIsBest = (p: MetricPage): boolean => p.kind === 'team' && lowLeads(p.metric);

/** The NFL's Catch % has no all-time board (utils/constants.ts allTimeMetrics), so its page has no best seasons either. */
export const hasAllTime = (p: MetricPage, league: FootballLeague): boolean => p.kind === 'team' || Object.hasOwn(allTimeMetrics(p.category, league), p.metric);

export const PLAYER_NAME_FIELD: Record<string, string> = { passing: 'passer_player_name', rushing: 'rusher_player_name', receiving: 'receiver_player_name' };

export type MetricRow = Record<string, any> & { season: number; team_id: number | string; pos_team: string };

export const metricText = (p: MetricPage, value: unknown): string => (p.kind === 'team' ? formatTeamStat(p.metric, value) : formatPlayerMetric(p.category, p.metric, value, '—', true));

/** The rows that carry the stat, best first. The reads are ordered already; a tie keeps the producer's order. */
export function metricRows(p: MetricPage, rows: readonly MetricRow[]): MetricRow[] {
    const sign = lowIsBest(p) ? 1 : -1;
    return rows.filter((r) => numberOrNull(r[p.metric]) !== null).toSorted((a, b) => sign * (Number(a[p.metric]) - Number(b[p.metric])));
}

/** The count beside a player's stat, what it is a rate or a total of; null on its own page and for a team. */
export function sampleColumn(p: MetricPage): { title: string; text: (row: MetricRow) => string } | null {
    const floor = p.kind === 'player' ? ALL_TIME_MIN_SAMPLE[p.category] : undefined;
    if (!floor || floor.column === p.metric) return null;
    return { title: SDV_PLAYER_METRIC_CATEGORIES[p.category][floor.column].title, text: (row) => formatPlayerMetric(p.category, floor.column, row[floor.column], '—', true) };
}

/** What a season needs to be listed among the best of all time: the floors of the two all-time reads. */
export function allTimeFloor(p: MetricPage): string | null {
    if (p.kind === 'team') return `at least ${TEAM_LEADERS_MIN_PLAYS} plays`;
    const floor = ALL_TIME_MIN_SAMPLE[p.category];
    return floor && SDV_PLAYER_METRIC_CATEGORIES[p.category][p.metric].rate ? `at least ${floor.min} ${floor.label}` : null;
}

/** The boards' green to purple shade: a player's published percentile, a team's rank among the season's `teams`. */
export function metricShade(p: MetricPage, row: MetricRow, teams: number): string | null {
    if (p.kind === 'player') return generateColorRampValue(percentileOf(row, p.metric), 100);
    const rank = numberOrNull(row[`${p.metric}_rank`]);
    return rank === null || teams < 2 ? null : generateColorRampValue(rank, teams, true);
}

/** The season's plain team average of a team stat, over every team, or null. */
export function metricAverage(p: MetricPage, rows: readonly MetricRow[]): number | null {
    if (p.kind !== 'team') return null;
    const values = rows.map((r) => numberOrNull(r[p.metric])).filter((v): v is number => v !== null);
    return values.length > 1 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

const SPORT: Record<FootballLeague, string> = { cfb: 'College Football', nfl: 'NFL' };
/** A name inside a sentence: its first word lowercased, unless it is an abbreviation. */
const inSentence = (name: string): string => name.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
const who = (p: MetricPage) => (p.kind === 'team' ? 'teams' : 'players');

/** The titles and descriptions, each one its page's own. */
export const metricIndexCopy = (league: FootballLeague) => ({
    h1: `${SPORT[league]} Metrics`,
    title: `${SPORT[league]} Advanced Metrics, Explained and Ranked | Game on Paper`,
    description: `Every ${league === 'nfl' ? 'NFL' : 'college football'} team and player metric on Game on Paper: what it means, who leads it, and every season's ranking.`,
});
export const metricHubCopy = (p: MetricPage, league: FootballLeague) => ({
    h1: p.name,
    title: `${p.name}: ${SPORT[league]} Leaders by Season | Game on Paper`,
    description: `What ${inSentence(p.name)} means, which ${league === 'nfl' ? 'NFL' : 'college football'} ${who(p)} lead it and every season's ranking.`,
});
export function metricBoardCopy(p: MetricPage, league: FootballLeague, season: number, conference: ConferenceOption | null) {
    const where = conference ? `${conference.name} ` : '';
    const h1 = `${season} ${where}${p.name}`;
    return {
        h1,
        title: `${h1}: ${SPORT[league]} ${p.kind === 'team' ? 'Team' : 'Player'} Rankings | Game on Paper`,
        description: `${conference ? conference.name : league === 'nfl' ? 'NFL' : 'FBS'} ${who(p)} ranked by ${season} ${inSentence(p.name)}. ${p.about.split(/(?<=\.) /)[0]}`,
    };
}
