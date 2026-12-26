/**
 * Page-side step of /<mbb|wbb>/players/rating, behind 'bball-blended-rating' (ACC-2026-0497): one blended rating a player, from the saved copy
 * in static/<league>-blended-rating.json (python/tools/build_blended_rating.py). No table serves it, so there is no read that can fail.
 * ?season=&team=&class=&sort=, best first. A rank is among the season's rated players, whatever is filtered.
 */
import type { AstroGlobal } from 'astro';
import { basketball } from '../../basketball/config';
import { withParams } from '../../nba/links';
import { parseClass, type PlayerClass } from '../../utils/classFilter';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath } from '../../utils/league';
import { cleanName } from '../../utils/misc';
import { seasonCache, setCache, uncacheable } from './cache';

export const RATING_SORTS = ['rating', 'offense', 'defense'] as const;
export type RatingSort = (typeof RATING_SORTS)[number];
/** a board shows this many players; a team's always fits */
export const RATING_ROWS = 100;

export type RatingLeague = 'mbb' | 'wbb';

export interface RatedPlayer {
    /** ESPN athlete id; null when the season's roster has none */
    id: number | null;
    name: string;
    team: number;
    class: PlayerClass | null;
    minutes: number;
    offense: number;
    defense: number;
    rating: number;
    /** 1 + the season's rated players above this one on each measure */
    ranks: Record<RatingSort, number>;
}
export interface BlendedRatingParams {
    league: RatingLeague;
    season: number;
    seasons: number[];
    /** the last day whose games count, YYYY-MM-DD */
    through: string;
    sort: RatingSort;
    playerClass?: PlayerClass;
    team?: number;
    /** the season's teams with a rated player, by name */
    teams: { id: number; name: string }[];
    /** the players the filters leave, best first, at most RATING_ROWS */
    rows: RatedPlayer[];
    /** how many the filters leave */
    matched: number;
    /** the season's rated players */
    rated: number;
}

type Row = [number | null, string, number, PlayerClass | null, number, number, number, number];
interface Saved { columns: string[]; seasons: Record<string, { through: string; rows: Row[] }> }

/** Each measure's rank: 1 + the players above, so equal values share one. */
export function rankPlayers(rows: readonly Row[]): RatedPlayer[] {
    const players = rows.map(([id, name, team, cls, minutes, offense, defense, rating]) => ({ id, name, team, class: cls, minutes, offense, defense, rating, ranks: { rating: 0, offense: 0, defense: 0 } }));
    for (const key of RATING_SORTS) {
        let rank = 0;
        [...players].sort((a, b) => b[key] - a[key]).forEach((p, i, all) => { p.ranks[key] = rank = i > 0 && all[i - 1][key] === p[key] ? rank : i + 1; });
    }
    return players;
}

type SavedSeason = { through: string; players: RatedPlayer[]; season: number };
// each file is 0.2 MB, so it loads with the first request for its page and not with every page
const FILES: Record<RatingLeague, () => Promise<{ default: unknown }>> = {
    mbb: () => import('../../static/mbb-blended-rating.json'),
    wbb: () => import('../../static/wbb-blended-rating.json'),
};
const saved: Partial<Record<RatingLeague, Promise<SavedSeason[]>>> = {};
const load = (league: RatingLeague) => (saved[league] ??= FILES[league]().then(({ default: file }) =>
    Object.entries((file as Saved).seasons).map(([season, s]) => ({ season: Number(season), through: s.through, players: rankPlayers(s.rows) })).sort((a, b) => a.season - b.season)));

export const ratingHref = (league: RatingLeague, params: Record<string, string>, current: number) =>
    withParams(leaguePath(league, '/players/rating'), params, { season: String(current), team: '', class: '', sort: 'rating' });

export async function prepareBlendedRating(Astro: AstroGlobal, league: RatingLeague): Promise<{ notFound: true } | BlendedRatingParams> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-blended-rating', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const all = await load(league);
    const q = Astro.url.searchParams;
    const { season, through, players } = all.find((s) => String(s.season) === q.get('season')) ?? all[all.length - 1];
    const sort = RATING_SORTS.find((s) => s === q.get('sort')) ?? 'rating';
    const playerClass = parseClass(q);
    const known = basketball(league).teams;
    const teams = [...new Set(players.map((p) => p.team))]
        .flatMap((id) => { const t = known.inSeason(id, season) ?? known.byEspnId(id); return t ? [{ id, name: cleanName(t) }] : []; })
        .sort((a, b) => a.name.localeCompare(b.name));
    const team = teams.find((t) => String(t.id) === q.get('team'))?.id;
    const kept = players.filter((p) => (team === undefined || p.team === team) && (!playerClass || p.class === playerClass)).sort((a, b) => b[sort] - a[sort]);
    setCache(Astro, seasonCache(league));
    return { league, season, seasons: all.map((s) => s.season), through, sort, playerClass, team, teams, rows: kept.slice(0, RATING_ROWS), matched: kept.length, rated: players.length };
}
