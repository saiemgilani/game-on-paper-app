import { metricTitle } from './chartBuilder';
import type { BoardFilter } from './conferenceFilter';
import { leaguePath } from './league';
import { teamBoardColumns } from './constants';
import { parseTeamLeaders, teamLeadersPath, type FootballLeague } from './teamLeaders';

// Mirror columnPicker.inline.js for the season boards' unqualified headings.
// The receiving board names its columns by side, even for the same measure.
const columnKey = (label: string) => label.toLowerCase().replace(/%/g, ' pct ').replace(/\+/g, ' plus ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const categories = ['offensive', 'defensive', 'differential'];

export function originalSeasonBoard(league: FootballLeague, season: number, metric: string) {
    for (const category of categories) {
        const link = seasonBoardLink(league, season, category, metric, {});
        if (link) return {
            path: leaguePath(league, '/year/' + season + '/teams/' + category + '?sort=' + metric),
            columns: link.columns.map(([old, current]) => [current, old]),
        };
    }
    return null;
}

export function seasonBoardLink(league: FootballLeague, season: number, category: string, metric: string, filter: BoardFilter) {
    // Dedicated boards have different cohorts and gates. Never silently substitute a default metric.
    if (!categories.includes(category)) return null;
    const source = teamBoardColumns(category, league);
    if (!source || !Object.hasOwn(source, metric)) return null;
    const parsed = parseTeamLeaders(new URLSearchParams({ season: String(season), sort: metric }), league);
    if (parsed.view.kind !== 'season' || parsed.metric !== metric) return null;
    const path = teamLeadersPath(league, metric, parsed.view);
    const group = filter.conference?.name ?? filter.tier;
    const columns = Object.entries(source).map(([key, label]) => [columnKey(label), columnKey(metricTitle(key, true))]);
    return { path: group ? path + '&conference=' + encodeURIComponent(group) : path, columns };
}
