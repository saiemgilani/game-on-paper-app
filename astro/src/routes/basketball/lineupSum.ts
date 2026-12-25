/** The ratings behind the Players column ('bball-lineup-sum', ACC-2026-0462) on the lineup finder, the team page's Lineups tab and the league's Lineups board. */
import type { AstroGlobal } from 'astro';
import { currentImpactFlag, hasCurrentImpact, retrieveLatestImpact } from '../../resources/currentImpact';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { fiveRatings, hasLineupSum, type FiveRatings } from '../../utils/lineupSum';

/** undefined: not shown here (flag, league, season, or a viewer the Plus rating is locked for); null: the read failed, so the page is shown without it and not kept. */
export async function readLineupSum(Astro: AstroGlobal, league: BasketballLeague, season: number): Promise<FiveRatings | null | undefined> {
    if (!hasLineupSum(league) || !hasCurrentImpact(league, season) || !isFeatureEnabled('bball-lineup-sum', Astro.locals) || !isFeatureEnabled(currentImpactFlag(league), Astro.locals)) return undefined;
    try {
        const latest = await retrieveLatestImpact(league, season);
        return latest ? fiveRatings(latest.asOf, latest.rows, league) : undefined;
    } catch (e) {
        console.error(`ERROR while loading the ${league} ${season} ratings for the lineups: ${e}`);
        return null;
    }
}
