/**
 * Page-side step of /<league>/scatter: blazing-the-nets' readScatter over the Data API. One read, the
 * season's player rows; blazing's scatterPoints (copied) builds the points at the league-season's FGA bar with the
 * featured team flagged and each player's headshot for the Faces mode. Axes, marks, the filter and the
 * zoom are client state in ScatterExplorer.svelte.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, impactPossMin, rankMins } from '../../basketball/config';
import { defaultScatterConference, filterByConference, isNcaaDashboards, scatterConferenceOptions, type ConferenceOption } from '../../basketball/dashboards';
import { headshotsFromRows, playerSeasonsFromRows } from '../../nba/adapters';
import type { RankMins } from '../../nba/data/ranks';
import { scatterPoints, teamPoints, withImpact } from '../../nba/data/scatter';
import { IMPACT_METRICS, metricMedians, pointValue, TEAM_METRICS, type ScatterPoint } from '../../nba/scatterMetrics';
import type { Medians } from '../../nba/charts/scatterChart';
import { retrieveConferenceRows } from '../../resources/nbaShots';
import { retrieveCollegeSeasonImpact, retrieveSeasonImpact, retrieveSeasonTeamStrength } from '../../resources/scatterViews';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath, PRO_LEAGUES, teamLogoUrl, type BasketballLeague } from '../../utils/league';
import { uncacheable } from './cache';
import { readBasketballSeasonRows, readCoverageNote, resolveBasketballSeason } from './season';

export interface BasketballScatterParams {
    season: number;
    seasons: number[];
    current: number;
    q: string;
    points: ScatterPoint[];
    /** the league-season's bars (rankMins): the NBA's 100 FGA / 50 3PA, scaled by season length */
    min: RankMins;
    /** a college season's shot_coverage sentence (D24); absent for the NBA/WNBA */
    coverage?: string | null;
    /** college: the conference filter (D42) */
    conference?: { options: ConferenceOption[]; selected: string };
    /**
     * BB-G10, only with the league's view flag on (scatterViewFlag): the view (`?view=teams`, else players) and whether its read
     * failed. Players: `points` carry the impact values too (a failed read leaves the shooting points). Teams: `points` are the
     * season's teams (none when the read failed; college: the chosen conference's). `minOffPoss` (players, read): the impact
     * axes' possessions bar. `unrated` (players, read): no point has an impact value, so the page keeps the shooting axes
     * and says why (ImpactUnrated).
     */
    view?: { kind: ScatterView; failed: boolean; minOffPoss?: number; unrated?: ImpactUnrated; medians?: ScatterMedians };
}

/**
 * ACC-2026-0374 ('bball-scatter-conference-medians'): a college team view of one conference offers its crosshair at the
 * conference's own medians (the default, `national` false) or at every D-I team's (`?medians=di`, `values` set).
 */
export interface ScatterMedians { national: boolean; values?: Medians }
/** The URL value of the D-I medians. */
export const NATIONAL_MEDIANS = 'di';

export type ScatterView = 'players' | 'teams';
/**
 * Why a players view has nothing on its impact axes: `unpublished`, the producer has no row for the season yet;
 * `early`, some of the points shown have rows but none has reached the possessions bar (a full-season number) yet;
 * `unmatched`, the producer has rows but none of them is one of the points shown (a crosswalk that pairs nobody).
 */
export type ImpactUnrated = 'unpublished' | 'early' | 'unmatched';

/** The flag behind a league's scatter views: BB-G10's for the NBA/WNBA, ACC-2026-0366's for college. */
export function scatterViewFlag(league: BasketballLeague): 'bball-impact-scatter' | 'bball-college-impact-scatter' {
    return PRO_LEAGUES.includes(league) ? 'bball-impact-scatter' : 'bball-college-impact-scatter';
}

export type BasketballScatterPrep = { unavailable: true } | BasketballScatterParams;

export async function prepareBasketballScatter(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballScatterPrep> {
    Astro.locals.league = league;
    const cfg = BASKETBALL[league];
    const ft = cfg.featuredTeam;
    const resolved = resolveBasketballSeason(Astro, league);
    const coverageP = readCoverageNote(league, resolved.season);
    const confP = isNcaaDashboards(league) ? retrieveConferenceRows(resolved.season, league) : undefined;
    confP?.catch(() => {});
    const pro = PRO_LEAGUES.includes(league);
    const kind: ScatterView | undefined = isFeatureEnabled(scatterViewFlag(league), Astro.locals)
        ? (Astro.url.searchParams.get('view') === 'teams' ? 'teams' : 'players') : undefined;
    // Q30: the impact axes' own bar, offensive possessions (the shooting axes keep the FGA bar)
    const minOffPoss = impactPossMin(league, resolved.season);
    const viewP = kind === 'players' ? (pro ? retrieveSeasonImpact(league, resolved.season) : retrieveCollegeSeasonImpact(league, resolved.season))
        : kind === 'teams' ? retrieveSeasonTeamStrength(league, resolved.season) : undefined;
    viewP?.catch(() => {});
    const rows = await readBasketballSeasonRows(Astro, league, resolved.season, leaguePath(league, '/scatter'));
    if (rows === null) return { unavailable: true };
    const min = rankMins(league, resolved.season);
    // D42/D46 (R2): the college scatter shows one conference (computed default) or All D-I; only the chosen rows become points
    let conference: { options: ConferenceOption[]; selected: string } | undefined;
    let shown = rows;
    // college: the season's conference rows, which the team view filters by too
    let confTeams: Parameters<typeof filterByConference>[1] | undefined;
    if (confP) {
        try {
            const c = await confP;
            const options = scatterConferenceOptions(c.teams, c.groups, resolved.season, league);
            const asked = Astro.url.searchParams.get('conference');
            const selected = asked === 'all' || options.some((o) => o.slug === asked) ? asked! : defaultScatterConference(rows, c.teams, resolved.season, league);
            conference = { options, selected };
            confTeams = c.teams;
            shown = filterByConference(rows, c.teams, selected);
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} conferences for the ${resolved.season} scatter: ${e}, ${e?.stack}`);
            uncacheable(Astro); // decorative: All D-I, no selector
        }
    }
    let points = scatterPoints(playerSeasonsFromRows(shown), headshotsFromRows(shown), ft?.statsTeamId ?? null, { colorOf: (id) => cfg.teams.inSeason(id, resolved.season)?.color, min });
    let view: BasketballScatterParams['view'];
    if (kind && viewP) {
        try {
            const viewRows = await viewP;
            if (kind === 'players') {
                points = withImpact(points, viewRows, minOffPoss);
                // nothing to plot on the impact axes: the shooting axes, and the page says which case it is, judged on the
                // points shown (a chosen conference can be all under the bar while another conference is not)
                const rated = points.some((p) => IMPACT_METRICS.some((m) => pointValue(p, m) !== null));
                const matched = new Set(viewRows.filter((r) => r.player_id != null).map((r) => Number(r.player_id)));
                const unrated: ImpactUnrated | undefined = rated ? undefined : viewRows.length === 0 ? 'unpublished'
                    : points.some((p) => matched.has(p.person_id)) ? 'early' : 'unmatched';
                view = unrated ? { kind, failed: false, minOffPoss, unrated } : { kind, failed: false, minOffPoss };
            } else {
                const all = teamPoints(viewRows, (id) => cfg.teams.inSeason(id, resolved.season), ft?.statsTeamId ?? null, (t) => teamLogoUrl(league, t.espn_id, false, resolved.season));
                // college: the conference picked above (a failed conference read leaves All D-I)
                points = conference && confTeams ? filterByConference(all, confTeams, conference.selected) : all;
                view = { kind, failed: false };
                // ACC-2026-0374: one conference's plot can keep every D-I team's medians (each metric over the teams that have it)
                if (conference && confTeams && conference.selected !== 'all' && isFeatureEnabled('bball-scatter-conference-medians', Astro.locals)) {
                    const national = Astro.url.searchParams.get('medians') === NATIONAL_MEDIANS;
                    view.medians = national ? { national, values: metricMedians(all, TEAM_METRICS) } : { national };
                }
            }
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} ${resolved.season} scatter's ${kind} view: ${e}, ${e?.stack}`);
            uncacheable(Astro); // players keep the shooting axes; teams say the numbers are unavailable
            if (kind === 'teams') points = [];
            view = { kind, failed: true };
        }
    }
    const coverage = await coverageP;
    if (coverage === undefined) uncacheable(Astro);
    return { ...resolved, points, min, ...(isNcaaDashboards(league) ? { coverage: coverage ?? null } : {}), ...(conference ? { conference } : {}), ...(view ? { view } : {}) };
}
