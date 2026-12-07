import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isFeatureEnabled } from '../../../../../utils/features';
import { gameSource } from '../../../../../utils/sourceOverride';
import { claimExport, PLUS_EXPORTS_PER_DAY, refundExport } from '../../../../../resources/plus';
import { retrieveProcessedGameAsPage } from '../../../../../routes/game';
import { boxCsv, exportFilename, isExportFile, isExportLeague, isGameId, playsCsv } from '../../../../../utils/plus';

export const prerender = false;

let warnedNoLimiter = false;

// 'gop-plus': /plus/export/<cfb|nfl>/<game id>/<plays|box>.csv, a football game page's play-by-play or advanced
// box score as CSV. The middleware has checked the flag and the entitlement and keeps it no-store; the check below
// is a second lock. The game is the one the page renders: the game route's own processor call (its TTLs and the
// settled-final copy, the invalid-status and no-header rules, routes/game.ts retrieveProcessedGameAsPage) and the same
// pinned source. A slot of the daily cap is taken atomically before processing and given back when no file comes of it.
export const GET: APIRoute = async ({ params, locals }) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (!locals.plus) return new Response('Forbidden', { status: 403, headers });
    const { league, id, file } = params;
    if (!isExportLeague(league) || !isGameId(id) || !isExportFile(file)) {
        return new Response('Not found', { status: 404, headers });
    }
    const email = locals.plus.email;
    // Per subscriber, before a quota slot is taken (PLUS_EXPORT_RATE, wrangler.jsonc): exports go to the same processor
    // as page views, so a burst is spread out instead of queued behind them. A limiter error fails open; the daily cap still holds.
    const rate = (env as unknown as { PLUS_EXPORT_RATE?: RateLimit }).PLUS_EXPORT_RATE;
    if (!rate && !warnedNoLimiter) { warnedNoLimiter = true; console.warn('PLUS_EXPORT_RATE binding missing: exports are not rate limited'); }
    let limited = false;
    try { limited = !!rate && !(await rate.limit({ key: `plus-export:${email}` })).success; }
    catch (e) { console.warn(`plus export limiter failed open: ${e}`); }
    if (limited) {
        return new Response('Too many downloads at once. Try again in a few seconds.', { status: 429, headers: { ...headers, 'Retry-After': '10' } });
    }
    const claimedAt = new Date();
    const claim = await claimExport(email, claimedAt);
    if (claim === 'over') {
        return new Response(`Download limit reached for today (${PLUS_EXPORTS_PER_DAY} files). It resets at midnight UTC.`, { status: 429, headers });
    }
    if (claim === 'busy') {
        return new Response('Too many downloads at once. Try again in a few seconds.', { status: 429, headers: { ...headers, 'Retry-After': '5' } });
    }
    let game;
    try {
        const sourceSwitch = isFeatureEnabled('source-switch', locals);
        game = await retrieveProcessedGameAsPage(id, league, await gameSource(league, id, sourceSwitch, null), sourceSwitch);
    } catch (e) {
        console.error(`plus export ${league}/${id}/${file}: ${e}`);
        await refundExport(email, claimedAt);
        return new Response('That game could not be processed. Try again in a minute.', { status: 503, headers });
    }
    if (!game?.plays?.length) {
        await refundExport(email, claimedAt);
        return new Response('No play-by-play for that game yet.', { status: 404, headers });
    }
    const csv = file === 'plays.csv' ? playsCsv(game, id) : boxCsv(game, id);
    return new Response(csv, {
        headers: {
            ...headers,
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="${exportFilename(league, id, file)}"`,
            'X-Content-Type-Options': 'nosniff',
        },
    });
};
