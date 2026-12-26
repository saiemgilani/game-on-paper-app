import type { APIRoute } from 'astro';
import { auditAdmin } from '../../../utils/telemetry';
import { brokenUpload, capRequest, tooLarge } from '../../../utils/feedback';
import { buildBasketballPack } from '../../../resources/basketballPack';
import { buildSettledPack, CACHE_GENERATION, PACK_LEAGUES, processorVersion, type PackLeague, type PackResult } from '../../../resources/python';
import { BASKETBALL_LEAGUES, isBasketball, type BasketballLeague } from '../../../utils/league';

export const prerender = false;

/**
 * R2 precompute of settled finals (A4/F2, notes in ClaudeCowork 2026-12-07). Behind /admin auth; the builder
 * (scripts/build_packs.py) POSTs `{ league, ids, force?, dryRun? }` with basic auth, in the quiet hours.
 * Each id is processed in turn, so one request holds one processor worker: the builder's lanes are its concurrency.
 * Basketball's copies (nba, wnba, mbb, wbb; resources/basketballPack.ts) come from the Data API, so most cost the processor
 * nothing; 'bball-packs' decides whether pages read them, not whether this builds them.
 * A dry run only reports each copy's state (fresh, stale, missing): the builder's coverage check and the launch gate.
 */
// ponytail: 8 ids x ~9 s stays well under the edge's 100 s; the builder sends 4. A dry run is R2 heads only, 25 at once.
const MAX_IDS = 8;
const MAX_STATUS_IDS = 200;
const STATUS_PARALLEL = 25;
/** Basketball only: no build starts after this. Most are quick reads, but a game the Data API lacks can take the processor's
 *  whole 25 s, and a request past the edge's 100 s fails and stops that league's run. What is left is reported to build again. */
const BUILD_BUDGET_MS = 60_000;
/** What the builder compares between answers: football's copies are re-keyed by a CACHE_GENERATION bump, basketball's are not. */
const BASKETBALL_GENERATION = 'bball';
const LEAGUES_BUILT: readonly string[] = [...PACK_LEAGUES, ...BASKETBALL_LEAGUES];
const ID = /^\d{6,12}$/;

export const POST: APIRoute = async ({ request, locals }) => {
    const noStore = { 'Cache-Control': 'no-store' };
    // the admin cookie is SameSite=Lax: a page elsewhere must not spend processor time through a signed-in browser
    if (request.headers.get('sec-fetch-site') === 'cross-site') {
        return Response.json({ ok: false, error: 'cross-site request refused' }, { status: 403, headers: noStore });
    }
    const capped = await capRequest(request, 16 * 1024).catch(() => undefined);
    if (capped === undefined) return brokenUpload();
    if (capped === null) return tooLarge();
    let body: { league?: unknown; ids?: unknown; force?: unknown; dryRun?: unknown };
    try { body = (await capped.json()) ?? {}; } catch { body = {}; }
    const league = String(body.league ?? '') as PackLeague | BasketballLeague;
    if (!LEAGUES_BUILT.includes(league)) {
        return Response.json({ ok: false, error: `league must be one of ${LEAGUES_BUILT.join(', ')}` }, { status: 400, headers: noStore });
    }
    const force = body.force === true;
    const dryRun = body.dryRun === true;
    const max = dryRun ? MAX_STATUS_IDS : MAX_IDS;
    const ids = Array.isArray(body.ids) ? [...new Set(body.ids.map(String))] : [];
    if (ids.length === 0 || ids.length > max || !ids.every((id) => ID.test(id))) {
        return Response.json({ ok: false, error: `ids: 1 to ${max} game ids` }, { status: 400, headers: noStore });
    }
    const results: Array<{ id: string } & PackResult> = [];
    // a build holds a processor worker, so its ids go one at a time; a status read is R2 heads, so a few at once
    const build = (id: string) => (isBasketball(league) ? buildBasketballPack(league, id, force, dryRun) : buildSettledPack(league, id, force, dryRun));
    const step = dryRun ? STATUS_PARALLEL : 1;
    const t0 = Date.now();
    for (let i = 0; i < ids.length; i += step) {
        if (!dryRun && isBasketball(league) && Date.now() - t0 > BUILD_BUDGET_MS) {
            results.push(...ids.slice(i).map((id) => ({ id, state: 'failed' as const, error: 'not started: this request ran out of time', ms: 0 })));
            break;
        }
        const part = ids.slice(i, i + step);
        results.push(...(await Promise.all(part.map(async (id) => ({ id, ...(await build(id)) })))));
    }
    if (!dryRun) {
        const n = (s: string) => results.filter((r) => r.state === s).length;
        auditAdmin(locals as any, 'packs-build', `${league} ${ids.join(',')}${force ? ' force' : ''}: built ${n('built')}, fresh ${n('fresh')}, failed ${n('failed')}`, n('failed') === 0);
    }
    return Response.json({ ok: true, processor: processorVersion(league), generation: isBasketball(league) ? BASKETBALL_GENERATION : CACHE_GENERATION, results }, { headers: noStore });
};
