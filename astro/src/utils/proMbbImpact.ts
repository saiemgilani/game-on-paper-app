/**
 * Game on Paper Pro, college transfer impact ('pro-mbb', ACC-2026-0461): the shapes of gop-pro's `pro/mbb/impact/` files
 * (docs/contract.md "Transfer impact"), men and women, and what the two pages make of them. Paid only (owner,
 * 2026-12-24): no number from these files goes on a free page, in a teaser or in this repository.
 */
import { extent } from 'd3-array';
import { scaleLinear } from 'd3-scale';
import { sortNullsLast } from './pro';
import { mbbSeasonLabel } from './proMbb';

export const IMPACT_LEAGUES = { mens: "Men's", womens: "Women's" } as const;
export type ImpactLeague = keyof typeof IMPACT_LEAGUES;

/** The forecast against assuming every team returns to the average, on seasons it had not seen. */
export interface ImpactAccuracy {
    first: number; last: number; seasons: number; seasons_better: number; teams: number
    mae: number; mae_mean_reversion: number; pct_better: number; p: number; r: number
    verdict: 'firm' | 'suggestive' | 'none'
}
export interface ImpactTeam {
    team_id: string; team: string; conference: string | null
    transfers_in: number; transfers_out: number
    talent_in: number; talent_out: number; net_talent: number
    prior_em: number | null; pred_change: number | null
    /** null while the season is being played */
    actual_change: number | null
}
export interface ImpactMove {
    team_id: string; direction: 'in' | 'out'; player_id: string; player: string
    other_team_id: string | null; other_team: string | null
    prior_season: number; prior_min: number | null; prior_bpm: number | null; talent: number
}
interface ImpactMeta { schema: number; league: ImpactLeague; season: number; status: 'final' | 'in_progress'; rendered: string }
export interface ImpactSeason extends ImpactMeta { accuracy: ImpactAccuracy | null; limits: string[]; teams: ImpactTeam[] }
export interface ImpactMoves extends ImpactMeta { moves: ImpactMove[] }
export interface ImpactIndex {
    schema: number; rendered: string; model: string
    leagues: Record<ImpactLeague, { accuracy: ImpactAccuracy | null; seasons: { season: number; status: ImpactMeta['status']; teams: number }[] }>
}

export const IMPACT_SORTS = ['team', 'transfers_in', 'transfers_out', 'net_talent', 'pred_change', 'actual_change'] as const;
export type ImpactSort = typeof IMPACT_SORTS[number];

/** The query string both pages read. A season the league has no file for, or none, is its newest finished one. */
export function parseImpact(q: URLSearchParams, index: ImpactIndex | null): { league: ImpactLeague; season: number | null } {
    const league: ImpactLeague = q.get('league') === 'womens' ? 'womens' : 'mens';
    const seasons = [...(index?.leagues[league]?.seasons ?? [])].sort((a, b) => b.season - a.season);
    const asked = seasons.find((s) => String(s.season) === q.get('season'));
    return { league, season: (asked ?? seasons.find((s) => s.status === 'final') ?? seasons[0])?.season ?? null };
}

export const impactHref = (league: ImpactLeague, season: number | null, extra: Record<string, string> = {}, team = ''): string =>
    `/pro/mbb/impact${team && `/${team}`}?${new URLSearchParams({ league, ...(season === null ? {} : { season: String(season) }), ...extra })}`;

export function impactRows(teams: ImpactTeam[], { q = '', conference = '', sort = 'net_talent' as ImpactSort } = {}): ImpactTeam[] {
    const needle = q.toLowerCase();
    const rows = teams.filter((t) => t.team.toLowerCase().includes(needle) && (!conference || t.conference === conference));
    return sortNullsLast(rows, (t) => t[sort], sort === 'team');
}

/** How far to trust the forecast, in words. The verdict is gop-pro's, from the seasons' own spread; the page never upgrades it. */
export function impactTrust(a: ImpactAccuracy | null): string | null {
    if (!a) return null;
    const span = `Tested on ${a.seasons} seasons it had not seen (${mbbSeasonLabel(a.first)} to ${mbbSeasonLabel(a.last)})`;
    if (a.verdict === 'none') return `${span}, the forecast did no better than assuming every team returns to the average.`;
    const gain = `the forecast missed by ${a.mae} points on average, ${a.pct_better}% better than assuming every team returns to the average (${a.mae_mean_reversion}), and it was better in ${a.seasons_better} of them.`;
    return `${span}, ${gain}${a.verdict === 'suggestive' ? ' That gain is only suggestive: with this few seasons, it could still be luck.' : ''}`;
}

export const IMPACT_VIEWS = { count: 'Transfers taken', talent: 'Net transfer talent' } as const;
export type ImpactView = keyof typeof IMPACT_VIEWS;

/** The chart's geometry: transfers taken or net talent across, the change in rating up. Teams with no change yet are left out. */
export function impactPlot(teams: ImpactTeam[], view: ImpactView, width = 540, height = 350) {
    const box = { left: 40, right: width - 8, top: 12, bottom: height - 40 };
    const value = (t: ImpactTeam) => (view === 'count' ? t.transfers_in : t.net_talent);
    const rows = teams.filter((t): t is ImpactTeam & { actual_change: number } => t.actual_change !== null);
    if (rows.length < 2) return null;
    const x = scaleLinear().domain(extent(rows, value) as [number, number]).nice().range([box.left, box.right]);
    const y = scaleLinear().domain(extent([0, ...rows.map((t) => t.actual_change)]) as [number, number]).nice().range([box.bottom, box.top]);
    return {
        width, height, box, x, y, xTicks: x.ticks(8), yTicks: y.ticks(7),
        dots: rows.map((team) => ({ team, cx: x(value(team)), cy: y(team.actual_change) })),
    };
}
