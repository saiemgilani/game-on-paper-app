/** The chart builder's ready-made charts and its sentence ('chart-presets'): pure, rendered by components/charts/ChartPresets.astro. */
import { builderUrl, metricTitle } from './chartBuilder';
import type { League } from './league';
import { metricHasBetterSide } from './misc';

export interface ChartPreset { label: string; x: string; y: string; /** the pair is a Plus chart; each stat alone stays free */ plus?: true }
/** Free stats only, so nothing but `plus` puts a ready-made chart behind the gate (utils/plus.ts isPlusBuilderChart). */
export const CHART_PRESETS: readonly ChartPreset[] = [
    { label: 'Best teams', x: 'adj_off_epa', y: 'adj_def_epa' },
    { label: 'Passing offense', x: 'success_off_pass', y: 'EPAplay_off_pass' },
    { label: 'Rushing offense', x: 'success_off_rush', y: 'EPAplay_off_rush' },
    { label: 'Pass defense', x: 'success_def_pass', y: 'EPAplay_def_pass' },
    { label: 'Rush defense', x: 'success_def_rush', y: 'EPAplay_def_rush' },
    { label: 'Passing and running offense', x: 'EPAplay_off_pass', y: 'EPAplay_off_rush' },
    { label: 'Pass and run defense', x: 'EPAplay_def_pass', y: 'EPAplay_def_rush' },
    { label: 'Steady or explosive offense', x: 'success_off', y: 'explosive_off' },
    { label: 'Pass rate and results', x: 'passrate_off', y: 'EPAplay_off_pass' },
    { label: 'Pace and efficiency', x: 'playsgame_off', y: 'EPAplay_off', plus: true },
    { label: 'Third downs', x: 'third_down_distance_off', y: 'third_down_success_off' },
    { label: 'Late downs, both sides', x: 'late_down_success_off', y: 'late_down_success_def' },
    { label: 'Moving the ball and finishing', x: 'yardsdrive_off', y: 'pts_per_opp_off', plus: true },
    { label: 'Field position', x: 'start_position_off', y: 'start_position_def' },
];

/** Whether two axes, either way round, are a ready-made chart that Plus holds. */
export const isPlusPreset = (x: string | null | undefined, y: string | null | undefined): boolean =>
    CHART_PRESETS.some((p) => p.plus && ((p.x === x && p.y === y) || (p.x === y && p.y === x)));

export const presetUrl = (league: League, season: string | number, p: ChartPreset): string => builderUrl(league, { season, x: p.x, y: p.y });

/** What the loaded team chart plots. The builder flips an axis whose better side is low, so better is always right and up.
 *  No count of teams: the builder's own filters change it without the server. */
export function chartSentence(league: League, season: string | number, x: string, y: string, points: readonly { x: unknown; y: unknown }[], registry = false): string | null {
    if (!points.some((p) => Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
    const reads = (m: string, to: string) => `${metricTitle(m, registry)} ${metricHasBetterSide(m) ? 'gets better' : 'goes up'} ${to}`;
    return `Each logo is an ${league === 'nfl' ? 'NFL' : 'FBS'} team in ${season}. ${reads(x, 'to the right')}, and ${reads(y, 'toward the top')}.`;
}
