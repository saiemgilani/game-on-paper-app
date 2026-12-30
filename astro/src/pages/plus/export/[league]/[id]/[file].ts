import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { isFeatureEnabled } from '../../../../../utils/features';
import { gameSourceRead } from '../../../../../utils/sourceOverride';
import { claimExport, PLUS_EXPORTS_PER_DAY, refundExport } from '../../../../../resources/plus';
import { retrieveProcessedGameAsPage } from '../../../../../routes/game';
import { retrieveBasketballGameAsPage } from '../../../../../routes/basketball/game';
import { BBALL_EXPORT_FLAG, bballBoxCsv, bballPlaysCsv, boxCsv, exportFilename, isExportFile, isBballGameId, isExportLeague, isGameId, playsCsv, plusPieceLive } from '../../../../../utils/plus';

export const prerender = false;

let warnedNoLimiter = false;

// 'gop-plus': /plus/export/<league>/<game id>/<plays|box>.csv, a game page's play-by-play or box score as CSV: football's
// (cfb, nfl) and, with 'bball-csv-export', basketball's (nba, wnba, mbb, wbb; ACC-2026-0360). The middleware has checked
// the flag and the entitlement and keeps it no-store; the check below is a second lock. The game is the one the page
// renders: football's game route's own processor call (its TTLs and the settled-final copy, the invalid-status and
// no-header rules, routes/game.ts retrieveProcessedGameAsPage) and the same pinned source; basketball's ingested final or
// processor payload (routes/basketball/game.ts retrieveBasketballGameAsPage). A slot of the daily cap is taken
// atomically before processing and given back when no file comes of it.
export const GET: APIRoute = async ({ params, locals, request }) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (!locals.plus) return new Response('Forbidden', { status: 403, headers });
    const { league, id, file } = params;
    // a league whose site, or whose basketball export flag, is off for the viewer has no export: its game page has no link
    if (!isExportLeague(league) || !isGameId(id) || (league !== 'cfb' && league !== 'nfl' && !isBballGameId(id)) || !isExportFile(file)
        || !plusPieceLive(league, BBALL_EXPORT_FLAG, (f) => isFeatureEnabled(f, locals))) {
        return new Response('Not found', { status: 404, headers });
    }
    const abandoned = () => new Response(null, { status: 499, headers });
    if (request?.signal.aborted) return abandoned();
    const fileHeaders = {
        ...headers,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${exportFilename(league, id, file)}"`,
        'X-Content-Type-Options': 'nosniff',
    };
    // Astro also uses GET for a HEAD probe. Never process a game or reserve a file for it.
    if (request?.method === 'HEAD') return new Response(null, { headers: fileHeaders });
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
    if (request?.signal.aborted) return abandoned();
    const claimedAt = new Date();
    const claim = await claimExport(email, claimedAt).catch(() => null);
    if (claim === null) {
        return new Response('Download usage unavailable. Try again shortly.', { status: 503, headers: { ...headers, 'Retry-After': '30' } });
    }
    if (claim === 'over') {
        return new Response(`Download limit reached for today (${PLUS_EXPORTS_PER_DAY} files). It resets at midnight UTC.`, { status: 429, headers });
    }
    if (claim === 'busy') {
        return new Response('Too many downloads at once. Try again in a few seconds.', { status: 429, headers: { ...headers, 'Retry-After': '5' } });
    }
    const release = async () => {
        await refundExport(email, claimedAt);
        return abandoned();
    };
    if (request?.signal.aborted) return release();
    let csv: string | null;
    try {
        if (league !== 'cfb' && league !== 'nfl') {
            const game = await retrieveBasketballGameAsPage(id, league, locals);
            if (game && game.id !== id) throw new Error('basketball game id mismatch');
            csv = !game?.plays?.length ? null : file === 'plays.csv' ? bballPlaysCsv(game, id) : bballBoxCsv(game, id);
        } else {
            const sourceSwitch = isFeatureEnabled('source-switch', locals);
            const pin = await gameSourceRead(league, id, sourceSwitch, null);
            const game = await retrieveProcessedGameAsPage(id, league, pin.source, sourceSwitch, pin.unknown);
            csv = !game?.plays?.length ? null : file === 'plays.csv' ? playsCsv(game, id) : boxCsv(game, id);
        }
    } catch (e) {
        console.error(`plus export ${league}/${id}/${file}: ${e}`);
        await refundExport(email, claimedAt);
        return new Response('That game could not be processed. Try again in a minute.', { status: 503, headers });
    }
    if (request?.signal.aborted) return release();
    if (csv === null) {
        await refundExport(email, claimedAt);
        return new Response('No play-by-play for that game yet.', { status: 404, headers });
    }
    // The game can already have plays while its box is still empty. A CSV header is not a box score.
    if (file === 'box.csv' && csv.indexOf('\r\n') === csv.length - 2) {
        await refundExport(email, claimedAt);
        return new Response('No box score for that game yet.', { status: 404, headers });
    }
    return new Response(csv, { headers: fileHeaders });
};
