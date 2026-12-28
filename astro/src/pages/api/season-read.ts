import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { reserveRead } from '../../resources/seasonReadReservation';
import { askClaude, isClaudeModel, type ClaudeModel } from '../../resources/claude';
import { ASK_MAX } from '../../features/seasonFinder/ask';
import { READ_SCHEMA, READ_SYSTEM, readFilter, readInput } from '../../features/seasonFinder/read';
import { signedReadLink } from '../../features/seasonFinder/readLink';
import { AI_READ_FLAG, ASK_FLAG, FINDER_FLAG, FINDER_PATH, finderLimited, finderSetup } from '../../features/seasonFinder/route';
import { isFeatureEnabled } from '../../utils/features';
import { leaguePath } from '../../utils/league';
import { readerKV } from '../../resources/seasonReaderKV';
import { jsonResponse } from '../../utils/misc';

export const prerender = false;
const NO_STORE = { 'Cache-Control': 'no-store' };
/** The cheapest model that held up in the test (results at the top of eval/seasonRead.eval.ts). An admin can name another in the request. */
const DEFAULT_MODEL: ClaudeModel = 'claude-sonnet-5-6';
const KEPT_S = 7 * 24 * 60 * 60, FAILED_S = 10 * 60;

async function cacheAnswer(key: string, value: object, seconds: number) {
    try {
        await readerKV(env.SDV_API_CACHE.put(key, JSON.stringify(value), { expirationTtl: seconds }));
    } catch {
        // The key contains the prompt digest. Never log it or the provider error.
        console.error('season read: cache write failed');
    }
}

/**
 * POST /api/season-read {kind, league, ask, model?}: a question the fixed rules fell short on, read by a Claude model into a link to
 * the finder that answers it ('season-finder-ai-read'). Admins only while it is tested: each call that is not kept costs money, so
 * it runs on a press of the button, never on a page load. Answers {href} or {href: null, reason}.
 */
export const POST: APIRoute = async ({ request, locals: viewer, url }) => {
    // an admin on /preview/<path> has no preview cookie of their own here; a flag turned off, or off for them, still counts
    const locals = { ...viewer, preview: true };
    const none = (reason: string, status = 200) => jsonResponse({ href: null, reason }, NO_STORE, status);
    const on = (flag: string) => isFeatureEnabled(flag, locals);
    if (viewer.adminAuthed !== true || !on(AI_READ_FLAG) || !on(ASK_FLAG)) return none('not found', 404);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== url.origin) return none('cross-origin', 403);
    const body = await request.json().catch(() => null) as { kind?: unknown; league?: unknown; ask?: unknown; model?: unknown } | null;
    const kind = body?.kind, league = body?.league;
    if ((kind !== 'player' && kind !== 'team') || (league !== 'cfb' && league !== 'nfl') || typeof body?.ask !== 'string') return none('bad request', 400);
    const model = body.model === undefined ? DEFAULT_MODEL : body.model;
    if (!isClaudeModel(model)) return none('unknown model', 400);
    const question = body.ask.trim().slice(0, ASK_MAX);
    if (!question) return none('bad request', 400);
    // checked before anything is bought: a link that can't be signed is one the page won't take
    const secret = getSecret('PRO_COOKIE_SECRET');
    if (!secret) return none('unset');
    if (await finderLimited(request.headers, viewer.plus?.email)) return none('limited', 429);
    const setup = finderSetup(kind, league);
    const user = readInput(question, { kind, league }, setup.current);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${model}\n${READ_SYSTEM}\n${user}`));
    const id = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const key = `season-read:${id}`;
    // A failed cache read is not a miss. The previous request may already have been billed.
    let kept: { failed?: string; json?: unknown } | null;
    try {
        kept = await readerKV(env.SDV_API_CACHE.get<{ failed?: string; json?: unknown }>(key, 'json'));
    } catch {
        return none('unavailable', 503);
    }
    // Only null is a cache miss. Never echo an arbitrary stored failure
    // or charge again on an unrecognized or contradictory record.
    if (kept !== null) {
        if (typeof kept !== 'object' || Array.isArray(kept) || Object.keys(kept).length !== 1)
            return none('unavailable', 503);
        if (kept.failed === 'failed') return none('failed');
        if (!Object.hasOwn(kept, 'json')) return none('unavailable', 503);
    }
    let json = kept?.json, usd = 0;
    if (kept === null) {
        // Include a minute for the provider (25s timeout, no retries) and KV.
        const startBy = Date.now() + 30_000;
        const release = await reserveRead((env as { PRO_BUCKET?: R2Bucket }).PRO_BUCKET, id, FAILED_S + 60);
        if (!release) {
            console.warn('season read: claim unavailable');
            return none('unavailable', 503);
        }
        let possiblyBilled = true;
        try {
            const said = await askClaude({ model, system: READ_SYSTEM, user, schema: READ_SCHEMA, startBy });
            if (!said.ok) {
                possiblyBilled = said.reason === 'failed' && !said.unbilled;
                if (said.reason !== 'unset') console.error(`season read ${model}: ${said.reason}`);
                // a call that failed may have been billed: pressing again right away would only buy it again
                if (said.reason === 'failed') await cacheAnswer(key, { failed: 'failed' }, FAILED_S);
                return none(said.reason, said.reason === 'unavailable' ? 503 : 200);
            }
            json = said.json;
            usd = said.usd;
            await cacheAnswer(key, { json }, KEPT_S);
        } finally {
            if (!possiblyBilled) await release();
        }
    }
    const read = readFilter(json, question, (targetKind, targetLeague) =>
        targetKind === kind && targetLeague === league ? setup : finderSetup(targetKind, targetLeague), { kind, league });
    if (!read) return jsonResponse({ href: null, reason: 'nothing to search for', model, usd }, NO_STORE);
    if (!on(FINDER_FLAG[read.kind]) || (read.kind === 'player' && !on('stat-search')) || (read.league === 'nfl' && !on('nfl'))) return none('that finder is off');
    const q = await signedReadLink(secret, finderSetup(read.kind, read.league).options, read.filter, question, read.unused);
    return jsonResponse({ href: `${leaguePath(read.league, FINDER_PATH[read.kind])}?${q}`, model, usd }, NO_STORE);
};
