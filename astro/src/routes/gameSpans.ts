import type { APIRoute } from 'astro';
import { isFeatureEnabled } from '../utils/features';
import { gameSource } from '../utils/sourceOverride';
import { isSettledFinal, retrieveProcessedGameAsPage } from './game';
import { withoutUsageSections } from '../utils/usage';
import { laterSpans } from '../utils/leanGameHtml';
import type { League } from '../utils/league';

const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);

/**
 * 'lean-game-html': /game/<id>/spans.json (and /nfl/game/<id>/spans.json), the Team Stats spans a settled final's page
 * left out of the island's props (utils/leanGameHtml.ts), as the page would have sent them: the game route's own
 * processor read (retrieveProcessedGameAsPage: the kept settled copy, the game's pinned source) and the same
 * withoutUsageSections. 404 with the flag off, so nothing changes for anyone else, and for a game that is not a settled
 * final (the page keeps those spans inline). Never stored: the island keeps what it loaded for the page view, and a
 * later view asks again, so a changed source pin never pairs one source's spans with another's Game box.
 */
export function gameSpansRoute(league: League): APIRoute {
    return async ({ params, locals }) => {
        const noStore = { 'Cache-Control': 'no-store' };
        if (!isFeatureEnabled('lean-game-html', locals) || !isGameId(params.id)) return new Response('Not found', { status: 404, headers: noStore });
        let game;
        try {
            const sourceSwitch = isFeatureEnabled('source-switch', locals);
            game = await retrieveProcessedGameAsPage(params.id, league, await gameSource(league, params.id, sourceSwitch, null), sourceSwitch);
        } catch (e) {
            console.error(`game spans ${league}/${params.id}: ${e}`);
            return new Response('Unavailable', { status: 503, headers: noStore });
        }
        if (!game || !isSettledFinal(game.header?.competitions?.[0] ?? {})) return new Response('Not found', { status: 404, headers: noStore });
        return new Response(JSON.stringify(laterSpans(withoutUsageSections(game.advBoxScoreSpans))), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', ...noStore },
        });
    };
}
