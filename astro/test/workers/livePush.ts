// The Worker test/livePush.test.ts runs: src/worker.ts's two lines for 'live-score-push' and nothing else of the site, with the flag
// from a variable, since it is off.
import { FLAGS } from '../../src/utils/features';
import { LiveGame, liveGameRequest, type LiveExports } from '../../src/resources/liveGame';

export { LiveGame };
export default {
    async fetch(request, env, ctx) {
        Object.assign(FLAGS, { 'live-score-push': env.PUSH });
        return (await liveGameRequest(request, env.LIVE_PUBLISH_TOKEN, ctx.exports as unknown as LiveExports)) ?? new Response('the site', { status: 404 });
    },
} satisfies ExportedHandler<{ PUSH: string, LIVE_PUBLISH_TOKEN?: string }>;
