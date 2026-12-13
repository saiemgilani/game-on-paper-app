import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { retrieveGameSummary } from '../../resources/espn';
import { isFeatureEnabled } from '../../utils/features';
import { capRequest } from '../../utils/feedback';
import {
    followable, isGameId, isPushLeague, keysMatch, MAX_FOLLOWS, parseSubscription, pushEndpointAllowed, pushKeys,
    subscriptionId, uaKeyUsable, WATCH_PREFIX, watchKey, watchMeta, watchTtlS, type PushStatusHeader,
} from '../../utils/webPush';

export const prerender = false;

/** follows and unfollows per address per 10 minutes, counted in KV */
const PUSH_RATE = { windowS: 600, max: 30 };

/**
 * 'web-push' (utils/webPush.ts): follow or unfollow one football game's final for this browser's push subscription.
 * `{ action: 'follow' | 'unfollow', league, game, subscription }` from the game header's bell
 * (components/game/PushFollow.astro). 404 while the flags are off for this viewer; 503 while the VAPID pair is unset or
 * does not match. A follow is checked with ESPN: the game must exist in that league and not have finished, and its
 * kickoff is ESPN's.
 */
export const POST: APIRoute = async (context) => {
    const { request, locals } = context;
    if (!isFeatureEnabled('web-push', locals) || !isFeatureEnabled('pwa', locals)) return json({ error: 'not found' }, 404);
    const keys = pushKeys(getSecret('VAPID_PUBLIC_KEY'), getSecret('VAPID_PRIVATE_KEY'));
    if (!keys || !(await keysMatch(keys))) return json({ error: 'alerts are off' }, 503);
    // the bell's own page only: a follow is never made from another site
    if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'forbidden' }, 403);
    const kv = env.ESPN_API_CACHE;
    const now = Date.now();
    if (!(await withinRate(kv, request.headers.get('cf-connecting-ip') ?? 'unknown', now))) return json({ error: 'too many requests' }, 429);

    const capped = await capRequest(request, 4 * 1024).catch(() => undefined);
    if (capped === null) return json({ error: 'too large' }, 413);
    const body = await capped?.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || !isPushLeague(body.league) || !isGameId(body.game)) return json({ error: 'bad request' }, 400);

    if (body.action === 'unfollow') {
        const endpoint = (body.subscription as { endpoint?: unknown } | undefined)?.endpoint;
        if (typeof endpoint !== 'string' || !pushEndpointAllowed(endpoint)) return json({ error: 'bad request' }, 400);
        await kv.delete(watchKey(await subscriptionId(endpoint), body.league, body.game));
        return json({ ok: true }, 200);
    }
    if (body.action !== 'follow') return json({ error: 'bad request' }, 400);

    const sub = parseSubscription(body.subscription);
    if (!sub || !(await uaKeyUsable(sub.p256dh))) return json({ error: 'bad subscription' }, 400);
    const id = await subscriptionId(sub.endpoint);
    const key = watchKey(id, body.league, body.game);
    const held = await kv.list({ prefix: `${WATCH_PREFIX}${id}:`, limit: MAX_FOLLOWS + 1 });
    if (held.keys.length >= MAX_FOLLOWS && !held.keys.some((k) => k.name === key)) return json({ error: 'too many games' }, 429);
    const summary = await retrieveGameSummary(body.game, body.league) as { header?: PushStatusHeader } | null;
    const game = followable(summary?.header);
    if (!game) return json({ error: 'no game to follow' }, 404);
    const meta = watchMeta(sub, game.kickoff);
    if (!meta) return json({ error: 'too large' }, 413);
    await kv.put(key, '1', { metadata: meta, expirationTtl: watchTtlS(game.kickoff, now) });
    return json({ ok: true }, 200);
};

/** A per-address counter in KV (the address hashed); a counter KV cannot read or write lets the request through. */
async function withinRate(kv: typeof env.ESPN_API_CACHE, ip: string, now: number): Promise<boolean> {
    const window = Math.floor(now / 1000 / PUSH_RATE.windowS);
    const key = `push:rate:${(await subscriptionId(`rate:${ip}`)).slice(0, 16)}:${window}`;
    try {
        const used = Number(await kv.get(key)) || 0;
        if (used >= PUSH_RATE.max) return false;
        await kv.put(key, String(used + 1), { expirationTtl: PUSH_RATE.windowS * 2 });
    } catch { /* fail open: the per-subscription cap still bounds what one browser holds */ }
    return true;
}

function json(obj: unknown, status: number) {
    return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
