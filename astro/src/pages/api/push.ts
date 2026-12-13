import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { retrieveGameSummary } from '../../resources/espn';
import { isFeatureEnabled } from '../../utils/features';
import { capRequest, ipRateKey } from '../../utils/feedback';
import {
    followable, isGameId, isPushLeague, FOLLOW_LEAD_MS, keysMatchCached, MAX_FOLLOWS, parseSubscription, pushEndpointAllowed, pushKeys,
    subscriptionId, uaKeyUsable, WATCH_PREFIX, watchKey, watchMeta, watchTtlS, type PushLeague, type PushStatusHeader,
} from '../../utils/webPush';

export const prerender = false;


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
    if (!keys || !(await keysMatchCached(keys))) return json({ error: 'alerts are off' }, 503);
    // the bell's own page only: a follow is never made from another site
    if (request.headers.get('origin') !== new URL(request.url).origin) return json({ error: 'forbidden' }, 403);
    const kv = env.ESPN_API_CACHE;
    const now = Date.now();
    if (!(await withinRate(request.headers.get('cf-connecting-ip') ?? 'unknown'))) return json({ error: 'too many requests' }, 429);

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
    // KV can answer a page short of the limit with more to come (expired keys in the range): read to the end, 40 pages
    // at most; a list still not complete then counts as full
    let count = 0, holds = false, complete = false;
    for (let cursor: string | undefined, i = 0; i < 40 && !complete; i++) {
        const page = await kv.list({ prefix: `${WATCH_PREFIX}${id}:`, limit: 1000, cursor });
        count += page.keys.length;
        holds ||= page.keys.some((k) => k.name === key);
        complete = page.list_complete;
        cursor = page.list_complete ? undefined : page.cursor;
    }
    if (!complete) count = Math.max(count, MAX_FOLLOWS);
    if (count >= MAX_FOLLOWS && !holds) return json({ error: 'too many games' }, 429);
    const game = await followableCached(body.league, body.game);
    if (!game) return json({ error: 'no game to follow' }, 404);
    if (game.kickoff - now > FOLLOW_LEAD_MS) return json({ error: 'too early: follow within 12 days of kickoff' }, 409);
    const meta = watchMeta(sub, game.kickoff);
    if (!meta) return json({ error: 'too large' }, 413);
    // KV takes one write a second to a key: a second tab's follow in the same second is told to try again
    try { await kv.put(key, '1', { metadata: meta, expirationTtl: watchTtlS(game.kickoff, now) }); }
    catch { return json({ error: 'try again' }, 503); }
    return json({ ok: true }, 200);
};

/**
 * The PUSH_FOLLOW_RATE binding, per address (an IPv6 one by its /64): counted per Cloudflare location with no
 * read-then-write race. A limiter error refuses the call (each one can read ESPN); a missing binding lets it through.
 */
async function withinRate(ip: string): Promise<boolean> {
    const rate = (env as unknown as { PUSH_FOLLOW_RATE?: RateLimit }).PUSH_FOLLOW_RATE;
    if (!rate) return true;  // no binding (the tests, a local build without it): nothing to count with
    try { return (await rate.limit({ key: `push:${ipRateKey(ip)}` })).success; }
    catch (e) { console.warn(`push follow limiter failed closed: ${e}`); return false; }
}

/** The ESPN check, cached a minute per game in this location, so ESPN's load follows games, not requests. */
async function followableCached(league: PushLeague, game: string): Promise<{ kickoff: number } | null> {
    const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    const key = new Request(`https://push-check.gameonpaper.com/${league}/${game}`);
    try {
        const hit = await cache?.match(key);
        if (hit) return await hit.json() as { kickoff: number } | null;
    } catch { /* a cache miss */ }
    const summary = await retrieveGameSummary(game, league) as { header?: PushStatusHeader } | null;
    const result = followable(summary?.header);
    // a failed read (no summary) is not cached: the next tap asks again
    if (summary) await cache?.put(key, new Response(JSON.stringify(result), { headers: { 'Cache-Control': 'max-age=60' } })).catch(() => undefined);
    return result;
}

function json(obj: unknown, status: number) {
    return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
