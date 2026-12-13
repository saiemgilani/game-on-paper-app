import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { isFeatureEnabled } from '../../utils/features';
import { capRequest } from '../../utils/feedback';
import {
    isGameId, isPushLeague, MAX_FOLLOWS, parseKickoff, parseSubscription, pushEndpointAllowed, pushKeys, subscriptionId,
    WATCH_PREFIX, watchKey, watchMeta, watchTtlS,
} from '../../utils/webPush';

export const prerender = false;

// Per-isolate bucket: 30 follows or unfollows per 10 minutes per address. Imperfect on Workers (memory is per
// isolate), like /api/client-log's; the per-subscription cap (MAX_FOLLOWS) is the hard bound.
const buckets = new Map<string, { n: number; t0: number }>();
const WINDOW_MS = 10 * 60_000;
const PER_WINDOW = 30;

/**
 * 'web-push' (utils/webPush.ts): follow or unfollow one football game's final for this browser's push subscription.
 * `{ action: 'follow' | 'unfollow', league, game, kickoff?, subscription }` from the game header's bell
 * (components/game/PushFollow.astro). A 404 while the flag is off for this viewer, a 503 while the VAPID pair is unset.
 */
export const POST: APIRoute = async (context) => {
    const { request, locals } = context;
    if (!isFeatureEnabled('web-push', locals) || !isFeatureEnabled('pwa', locals)) return json({ error: 'not found' }, 404);
    if (!pushKeys(getSecret('VAPID_PUBLIC_KEY'), getSecret('VAPID_PRIVATE_KEY'))) return json({ error: 'alerts are off' }, 503);
    // the bell's own page only: a follow is never made from another site
    if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'forbidden' }, 403);

    const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
    const now = Date.now();
    if (buckets.size > 10000) buckets.clear();
    const b = buckets.get(ip) ?? { n: 0, t0: now };
    if (now - b.t0 > WINDOW_MS) { b.n = 0; b.t0 = now; }
    b.n++;
    buckets.set(ip, b);
    if (b.n > PER_WINDOW) return json({ error: 'too many requests' }, 429);

    const capped = await capRequest(request, 4 * 1024).catch(() => undefined);
    if (capped === null) return json({ error: 'too large' }, 413);
    const body = await capped?.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || !isPushLeague(body.league) || !isGameId(body.game)) return json({ error: 'bad request' }, 400);
    const kv = env.ESPN_API_CACHE;

    if (body.action === 'unfollow') {
        const endpoint = (body.subscription as { endpoint?: unknown } | undefined)?.endpoint;
        if (typeof endpoint !== 'string' || !pushEndpointAllowed(endpoint)) return json({ error: 'bad request' }, 400);
        await kv.delete(watchKey(await subscriptionId(endpoint), body.league, body.game));
        return json({ ok: true }, 200);
    }
    if (body.action !== 'follow') return json({ error: 'bad request' }, 400);

    const sub = parseSubscription(body.subscription);
    if (!sub) return json({ error: 'bad subscription' }, 400);
    const kickoff = parseKickoff(body.kickoff, now);
    const meta = watchMeta(sub, kickoff);
    if (!meta) return json({ error: 'too large' }, 413);
    const id = await subscriptionId(sub.endpoint);
    const key = watchKey(id, body.league, body.game);
    const held = await kv.list({ prefix: `${WATCH_PREFIX}${id}:`, limit: MAX_FOLLOWS + 1 });
    if (held.keys.length >= MAX_FOLLOWS && !held.keys.some((k) => k.name === key)) return json({ error: 'too many games' }, 429);
    await kv.put(key, '1', { metadata: meta, expirationTtl: watchTtlS(kickoff, now) });
    return json({ ok: true }, 200);
};

function json(obj: unknown, status: number) {
    return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
