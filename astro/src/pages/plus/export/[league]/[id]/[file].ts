import type { APIRoute } from 'astro';
import { retrieveProcessedGame } from '../../../../../resources/python';
import { isFeatureEnabled } from '../../../../../utils/features';
import { gameSource } from '../../../../../utils/sourceOverride';
import { claimExport, PLUS_EXPORTS_PER_DAY } from '../../../../../resources/plus';
import { boxCsv, exportFilename, isExportFile, isExportLeague, isGameId, playsCsv } from '../../../../../utils/plus';

export const prerender = false;

// 'gop-plus': /plus/export/<cfb|nfl>/<game id>/<plays|box>.csv, a football game page's play-by-play or advanced
// box score as CSV. The middleware has checked the flag and the entitlement and keeps it no-store; the check below
// is a second lock. The game is the one the page renders: the same processor call, the same pinned source.
export const GET: APIRoute = async ({ params, locals }) => {
    const headers = { 'Cache-Control': 'no-store' };
    if (!locals.plus) return new Response('Forbidden', { status: 403, headers });
    const { league, id, file } = params;
    if (!isExportLeague(league) || !isGameId(id) || !isExportFile(file)) {
        return new Response('Not found', { status: 404, headers });
    }
    if (!(await claimExport(locals.plus.email))) {
        return new Response(`Download limit reached for today (${PLUS_EXPORTS_PER_DAY} files). It resets at midnight UTC.`, { status: 429, headers });
    }
    let game;
    try {
        const source = await gameSource(league, id, isFeatureEnabled('source-switch', locals), null);
        game = await retrieveProcessedGame(id, 30, league, source, true);
    } catch (e) {
        console.error(`plus export ${league}/${id}/${file}: ${e}`);
        return new Response('That game could not be processed. Try again in a minute.', { status: 503, headers });
    }
    if (!game?.plays?.length) return new Response('No play-by-play for that game yet.', { status: 404, headers });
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
