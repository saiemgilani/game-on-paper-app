/**
 * Page-side step of /nba/lineups/build ('bball-lineup-builder', ACC-2026-0513 and 0514): ?ids= (up to five player ids) and ?team= (whose
 * players the add box and the fifth-man list offer) over the season's latest daily ratings (utils/lineupBuilder.ts). The ratings
 * are 'bball-current-impact' numbers, which Plus sells once 'gop-plus' launches: a viewer it is locked for gets the Plus card and no read.
 */
import type { AstroGlobal } from 'astro';
import { retrieveImpactUpdate } from '../../resources/currentImpact';
import { retrieveSeasonStyles } from '../../resources/playStyles';
import { retrieveRows } from '../../resources/sdv';
import { bestFifths, builderPool, buildLineup, FIVE, lineupId, parseLineupIds, type BuiltLineup, type PoolPlayer } from '../../utils/lineupBuilder';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { listedSeasons } from '../../basketball/config';
import { playerCache, setCache, uncacheable } from './cache';

const TTL = 6 * 60 * 60;

/** The five's own season together, when it has one (sdv-db lineup_seasons). */
export interface PlayedTogether { minutes: number; poss: number; off_rtg: number | null; def_rtg: number | null; net_rtg: number | null }

export interface LineupBuilderParams {
    season: number;
    asOf: string;
    ids: number[];
    team: string | null;
    teams: string[];
    /** the add box's players: the chosen team's, by name */
    roster: PoolPlayer[];
    lineup: BuiltLineup;
    /** with four picked: the best fifths from the chosen team, or from anyone */
    fifths: PoolPlayer[];
    /** a full five: its season together, or null when it has not played (or the read failed) */
    together: PlayedTogether | null;
}

export type LineupBuilderPrep = { notFound: true } | { locked: true } | { unavailable: true } | LineupBuilderParams;

export async function prepareLineupBuilder(Astro: AstroGlobal): Promise<LineupBuilderPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-lineup-builder', Astro.locals) || !isFlagLive('bball-current-impact', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a made-up five is a query, not a page: none is indexed
    Astro.response.headers.set('X-Robots-Tag', 'noindex');
    if (!isFeatureEnabled('bball-current-impact', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!;
    const asked = parseLineupIds(Astro.url.searchParams.get('ids'));
    let pool: PoolPlayer[], asOf: string;
    try {
        // roles only color the notes: without them the five still adds up
        const [update, styles] = await Promise.all([retrieveImpactUpdate('nba', season), retrieveSeasonStyles(season).catch(() => [])]);
        if (!update.asOf) throw new Error('no ratings yet');
        [pool, asOf] = [builderPool(update, styles), update.asOf];
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} ratings for the lineup builder: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    // an id with no rating this season is dropped, so the page never shows a five of four
    const ids = asked.filter((id) => pool.some((p) => p.id === id));
    const teams = [...new Set(pool.map((p) => p.team).filter(Boolean))].sort();
    const t = Astro.url.searchParams.get('team');
    const team = t && teams.includes(t) ? t : null;
    let together: PlayedTogether | null = null;
    let whole = true;
    if (ids.length === FIVE) {
        try {
            together = (await retrieveRows<PlayedTogether>('nba', 'lineup_seasons', { season: String(season), n_players: String(FIVE), lineup_id: lineupId(ids),
                select: 'minutes,poss,off_rtg,def_rtg,net_rtg', order: '-poss', limit: '1' }, TTL, true))[0] ?? null;
        } catch (e) {
            console.error(`ERROR while loading the nba ${season} lineup ${lineupId(ids)}: ${e}`);
            whole = false;
        }
    }
    if (whole) setCache(Astro, playerCache('nba'));
    else uncacheable(Astro);
    return {
        season, asOf, ids, team, teams, together, lineup: buildLineup(pool, ids),
        roster: team === null ? [] : pool.filter((p) => p.team === team && !ids.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name)),
        fifths: ids.length === FIVE - 1 ? bestFifths(pool, ids, team) : [],
    };
}
