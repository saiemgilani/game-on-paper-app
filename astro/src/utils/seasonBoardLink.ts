import { metricTitle } from './chartBuilder';
import type { BoardFilter } from './conferenceFilter';
import { teamBoardColumns } from './constants';
import { parseTeamLeaders, teamLeadersPath, type FootballLeague } from './teamLeaders';

// Mirror columnPicker.inline.js for the season boards' unqualified headings.
// The receiving board names its columns by side, even for the same measure.
const columnKey = (label: string) => label.toLowerCase().replace(/%/g, ' pct ').replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export function seasonBoardLink(league: FootballLeague, season: number, category: string, metric: string, filter: BoardFilter) {
    // Dedicated boards have different cohorts and gates. Never silently substitute a default metric.
    if (!['offensive', 'defensive', 'differential'].includes(category)) return null;
    const source = teamBoardColumns(category, league);
    if (!source || !Object.hasOwn(source, metric)) return null;
    const parsed = parseTeamLeaders(new URLSearchParams({ season: String(season), sort: metric }), league);
    if (parsed.view.kind !== 'season' || parsed.metric !== metric) return null;
    const path = teamLeadersPath(league, metric, parsed.view);
    const group = filter.conference?.name ?? filter.tier;
    const columns = Object.entries(source).map(([key, label]) => [columnKey(label), columnKey(metricTitle(key, true))]);
    return { path: group ? path + '&conference=' + encodeURIComponent(group) : path, columns };
}
