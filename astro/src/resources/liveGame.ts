import { DurableObject } from 'cloudflare:workers';
import { timingSafeEqual } from '../utils/adminSession';
import { FLAGS } from '../utils/features';
import { advancesLine, lineOf, type LiveLine } from '../utils/livePush';

/**
 * 'live-score-push' (ACC-2026-0458): one Durable Object per live football game. sdv-db's live writer posts each change of a game to
 * /api/live/publish/<league>/<id> (its SDV_LIVE_PUBLISH_URL is https://gameonpaper.com/api/live), and every page open on that
 * game hears the new line over a WebSocket at /api/live/<league>/<id>. The sockets hibernate, so an object is billed for the
 * milliseconds it is awake, not for the hours a page is open.
 *
 * Global, not per viewer, as liveCopy.ts is: unless the flag is 'on' both addresses are the site's 404 and no object is ever made.
 */
export const livePushOn = (): boolean => (FLAGS['live-score-push'] as string) === 'on';

const KEEP_MS = 2 * 24 * 3600_000;
/** pages on one game; the next one is refused and keeps to its own refresh */
const MAX_READERS = 5000;
/** ...from one address, so no one script can take them all; a phone carrier's readers can share one */
export const MAX_PER_ADDRESS = 50;
/** a game's first post carries every play (about 100 KB) */
const MAX_BODY = 1024 * 1024;

export class LiveGame extends DurableObject {
    constructor(ctx: DurableObjectState, env: any) {
        super(ctx, env);
        // answered without waking the object
        ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    }

    // storage is read and written without waiting (storage.kv), so no post and no new page comes between a read and what follows it
    publish(line: LiveLine): { sent: number } | { skipped: 'stale'; seq: number } {
        const held = this.ctx.storage.kv.get<LiveLine>('line');
        if (held && !advancesLine(held, line)) return { skipped: 'stale', seq: held.seq };
        if (!held) this.ctx.waitUntil(this.ctx.storage.setAlarm(Date.now() + KEEP_MS));
        this.ctx.storage.kv.put('line', line);
        const text = JSON.stringify(line);
        let sent = 0;
        for (const ws of this.ctx.getWebSockets()) {
            try { ws.send(text); sent++; } catch { /* it closed since the list was made */ }
        }
        return { sent };
    }

    /** A page's connection: the current line at once, then each new one. */
    fetch(request: Request): Response {
        const line = this.ctx.storage.kv.get<LiveLine>('line');
        // nothing published: a game the writer doesn't cover, or an id that is no game. Nothing is stored for either
        if (!line) return new Response('not a live game', { status: 404 });
        const address = request.headers.get('cf-connecting-ip') ?? 'unknown';
        if (this.ctx.getWebSockets().length >= MAX_READERS || this.ctx.getWebSockets(address).length >= MAX_PER_ADDRESS) return new Response('full', { status: 503 });
        const { 0: client, 1: server } = new WebSocketPair();
        this.ctx.acceptWebSocket(server, [address]);
        server.send(JSON.stringify(line));
        return new Response(null, { status: 101, webSocket: client });
    }

    /** two days after the first line: nothing is kept for a game that is long over */
    async alarm(): Promise<void> {
        for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'over');
        await this.ctx.storage.deleteAll();
    }
}

const PATH = /^\/api\/live\/(publish\/)?(cfb|nfl)\/(\d{1,12})$/;

/** optional: a local preview or a test may have neither */
export interface LiveEnv { LIVE_PUBLISH_TOKEN?: string; LIVE_SCORE_RATE?: RateLimit }
/** the Worker's own exports; where the config doesn't declare it, LiveGame is there as a bare class with no objects to ask for */
export type LiveExports = { LiveGame?: DurableObjectNamespace<LiveGame> } | undefined;

/** Answers the two addresses above; null: some other path, or the flag is off, and the request goes on to the site. */
export async function liveGameRequest(request: Request, { LIVE_PUBLISH_TOKEN: token, LIVE_SCORE_RATE: rate }: LiveEnv, exports: LiveExports): Promise<Response | null> {
    const url = new URL(request.url);
    const [, publish, league, id] = PATH.exec(url.pathname) ?? [];
    if (!id || !livePushOn()) return null;
    const games = exports?.LiveGame;
    if (typeof games?.getByName !== 'function') return new Response('LiveGame is not declared in wrangler.jsonc', { status: 503 });
    const game = games.getByName(`${league}:${id}`);

    if (!publish) {
        if (request.headers.get('upgrade') !== 'websocket') return new Response('expected a websocket', { status: 426 });
        // browsers always name the page's site: another site's pages are not to run on this feed
        if (request.headers.get('origin') !== url.origin) return new Response('forbidden', { status: 403 });
        // before the object is asked: an address that goes through ids would wake one each time
        const address = request.headers.get('cf-connecting-ip') ?? 'unknown';
        if (rate && !(await rate.limit({ key: address }).catch(() => ({ success: true }))).success) return new Response('too many connections', { status: 429 });
        return game.fetch(request);
    }
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
    if (!token) return new Response('LIVE_PUBLISH_TOKEN is not set', { status: 503 });
    if (!(await timingSafeEqual(request.headers.get('x-publish-token') ?? '', token))) return new Response('forbidden', { status: 403 });
    if (Number(request.headers.get('content-length')) > MAX_BODY) return new Response('too large', { status: 413 });
    const line = lineOf(await request.json().catch(() => null), league, id);
    if (!line) return new Response('not a live game line', { status: 400 });
    try {
        return Response.json(await game.publish(line));
    } catch {
        // once more: the object was being moved or updated, and the writer takes a 500 as an outage and holds every game for a minute
        return Response.json(await games.getByName(`${league}:${id}`).publish(line));
    }
}
