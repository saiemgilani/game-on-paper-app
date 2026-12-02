/**
 * TFD-4, the conference hub ('cfb-conference-hub', /conference/<slug>?season=&vs=): one conference's season at a
 * glance (its averages and its rank among the season's Power or Group conferences, the conference ladder's numbers),
 * every season it played, its member schools, its best defenses and a side-by-side with a second conference. Built
 * on the ladder's one team_summaries read (utils/conferenceLadder.ts); every team value and national rank is the
 * producer's.
 */
import { conferenceSlug, tierLabel } from './conferenceFilter';
import { CONFERENCE_LINES, conferenceLine, ladder, LADDER_METRIC_KEYS, type ConferenceSeason, type LadderMetric, type LadderPoint, type LadderTeamRow } from './conferenceLadder';

/** The hub's path: /conference/<slug>. */
export function isConferenceHubPath(path: string): boolean {
    return /^\/conference(\/[^/]*)?\/?$/.test(path);
}

/** A slug back to its conference, or undefined: only the ladder's conferences have a hub. */
export function conferenceFromSlug(slug: string | undefined): string | undefined {
    return CONFERENCE_LINES.find((c) => conferenceSlug(c) === (slug ?? '').toLowerCase());
}

export const hubPath = (conference: string) => `/conference/${conferenceSlug(conference)}`;

/** One season of one conference: its averages and, per metric, its rank among the season's conferences of its tier. */
export interface HubSeason extends ConferenceSeason {
    tierName: string
    ranks: Record<LadderMetric, LadderPoint | null>
}

export function hubSeasons(stats: readonly ConferenceSeason[], conference: string): HubSeason[] {
    const mine = stats.filter((s) => s.conference === conference);
    const boards = new Map<string, ReturnType<typeof ladder>>();
    const board = (metric: LadderMetric, tier: ConferenceSeason['tier']) => {
        const key = `${metric}|${tier}`;
        if (!boards.has(key)) boards.set(key, ladder(stats, metric, tier));
        return boards.get(key)!;
    };
    return mine.map((s) => {
        const ranks = {} as Record<LadderMetric, LadderPoint | null>;
        for (const m of LADDER_METRIC_KEYS) {
            const b = board(m, s.tier);
            ranks[m] = b.lines.find((l) => l.conference === conference)?.points[b.seasons.indexOf(s.season)] ?? null;
        }
        return { ...s, tierName: tierLabel(s.tier, s.season), ranks };
    }).sort((a, b) => b.season - a.season);
}

/** The conference's FBS teams in `season`, best Net Adj EPA/Play first (a team without one last). */
export function members(rows: readonly LadderTeamRow[], conference: string, season: number): LadderTeamRow[] {
    const value = (r: LadderTeamRow) => (typeof r.net_adj_epa === 'number' ? r.net_adj_epa : -Infinity);
    return rows.filter((r) => Number(r.season) === season && conferenceLine(r.conference ?? '') === conference)
        .toSorted((a, b) => value(b) - value(a));
}

/** The `n` best defenses among `teams` (lowest Def Adj EPA/Play), a team without one left out. */
export function topDefenses(teams: readonly LadderTeamRow[], n = 5): LadderTeamRow[] {
    return teams.filter((r) => typeof r.adj_def_epa === 'number').toSorted((a, b) => a.adj_def_epa! - b.adj_def_epa!).slice(0, n);
}

/** FBS teams in `season`: the scale a national rank is shaded on. */
export const fbsTeams = (rows: readonly LadderTeamRow[], season: number) => rows.filter((r) => Number(r.season) === season).length;

export type HubRequest =
    | { notFound: true }
    | { redirect: string }
    | { conference: string; season: number; vs: string | null; seasons: number[] };

/**
 * The hub's URL contract, for `season` and `vs` only (the cache key keeps only listed parameters, in name order:
 * utils/cacheKey.ts; an admin's `flags` / `view` pass through untouched). An unknown slug is the 404. `season` is a
 * season the conference played (default: its latest), `vs` another conference that played that season (empty: none).
 * A season it did not play, a `vs` that cannot be compared, a repeated or non-canonical value, or a slug in the wrong
 * case redirects to the canonical URL, keeping what was valid (as /predictions does: one spelling per page). The
 * page sends it as a 302: whether a season exists depends on the data, and a 301 would outlive the next season.
 */
export function parseHubRequest(slug: string | undefined, params: URLSearchParams, stats: readonly ConferenceSeason[]): HubRequest {
    const conference = conferenceFromSlug(slug);
    if (!conference) return { notFound: true };
    const seasons = stats.filter((s) => s.conference === conference).map((s) => s.season).sort((a, b) => b - a);
    if (seasons.length === 0) return { notFound: true };
    const asked = params.getAll('season');
    const season = asked.length === 0 ? seasons[0] : Number(asked[0]);
    const seasonOk = asked.length === 0 || (asked.length === 1 && String(season) === asked[0] && seasons.includes(season));
    const vsAsked = params.getAll('vs').filter((v) => v !== '');
    const vs = vsAsked.length === 1 ? conferenceFromSlug(vsAsked[0]) : undefined;
    const comparable = vs !== undefined && vs !== conference && stats.some((s) => s.conference === vs && s.season === season);
    const vsOk = vsAsked.length === 0 || (comparable && conferenceSlug(vs!) === vsAsked[0]);
    if (!seasonOk || !vsOk || slug !== conferenceSlug(conference)) {
        const q = new URLSearchParams();
        if (seasonOk && asked.length === 1) q.set('season', asked[0]);
        if (seasonOk && comparable) q.set('vs', conferenceSlug(vs!));
        return { redirect: q.size ? `${hubPath(conference)}?${q}` : hubPath(conference) };
    }
    return { conference, season, vs: vs ?? null, seasons };
}
