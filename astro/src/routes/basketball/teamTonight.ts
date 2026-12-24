/**
 * Page-side step of /nba/teams/tonight ('bball-team-tonight', ACC-2026-0515). The ratings are 'bball-current-impact' numbers, which
 * Plus sells once 'gop-plus' launches: a viewer it is locked for gets the Plus card and no read.
 */
import type { AstroGlobal } from 'astro';
import { retrieveImpactUpdate } from '../../resources/currentImpact';
import { retrieveTonight } from '../../resources/teamTonight';
import { listedSeasons } from '../../basketball/config';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { teamsTonight, type TonightLine } from '../../utils/teamTonight';
import { setCache, uncacheable } from './cache';

export interface TeamTonightParams { season: number; asOf: string; /** the injury list's day */ listed: string; teams: TonightLine[] }
export type TeamTonightPrep = { notFound: true } | { locked: true } | { unavailable: true } | { noList: true } | TeamTonightParams;

export async function prepareTeamTonight(Astro: AstroGlobal): Promise<TeamTonightPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-team-tonight', Astro.locals) || !isFlagLive('bball-current-impact', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (!isFeatureEnabled('bball-current-impact', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!;
    try {
        const [update, reads] = await Promise.all([retrieveImpactUpdate('nba', season), retrieveTonight(season, new Date().toISOString())]);
        if (!update.asOf) throw new Error('no ratings yet');
        // out of season, or the injury file stopped: without a list there is no "tonight"
        if (!reads.listed) { uncacheable(Astro); return { noList: true }; }
        const teams = teamsTonight(update.now, reads.minutes, reads.injuries, reads.ids);
        if (!teams.length) throw new Error('no team has enough players with minutes');
        setCache(Astro, { maxAge: 60 * 60, swr: 60 * 60, tags: ['nba'] }); // the list changes through the day: no long stale hold
        return { season, asOf: update.asOf, listed: reads.listed, teams };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} teams tonight: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
