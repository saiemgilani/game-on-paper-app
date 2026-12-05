import type { APIRoute } from 'astro';
import { isFeatureEnabled } from '../utils/features';
import { gameSource } from '../utils/sourceOverride';
import { retrieveProcessedGameAsPage } from './game';
import { withoutUsageSections } from '../utils/usage';
import { laterSpans } from '../utils/leanGameHtml';
import type { League } from '../utils/league';

const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);

/**
 * 'lean-game-html': /game/<id>/spans.json (and /nfl/game/<id>/spans.json), the Team Stats spans a settled final's page
 * left out of the island's props (utils/leanGameHtml.ts), as the page would have sent them: the game route's own
 * processor read (retrieveProcessedGameAsPage: the kept settled copy, the game's pinned source) and the same
 * withoutUsageSections. 404 with the flag off, so nothing changes for anyone else. Never edge-cached. While the flag is
 * 'preview' the middleware's preview guard (withPreviewCacheGuard) sends it no-store, like the page that asked for it;
 * once 'on', the header below lets the browser keep a settled final's spans (they never change) for a day.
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
        if (!game) return new Response('Not found', { status: 404, headers: noStore });
        return new Response(JSON.stringify(laterSpans(withoutUsageSections(game.advBoxScoreSpans))), {
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, max-age=86400' },
        });
    };
}
