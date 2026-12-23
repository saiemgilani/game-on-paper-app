/**
 * The season finders' CSV download (ACC-2026-0373): /plus/export/<cfb|nfl>/player-seasons.csv and team-seasons.csv, the page's
 * own query over up to FINDER_READ_ROWS seasons with every stat. The middleware has checked the entitlement and keeps it
 * no-store; the check here is a second lock. One file counts against the subscriber's daily exports (resources/plus claimExport)
 * and gives its slot back when no file comes of it, as the game exports do.
 */
import type { APIContext } from 'astro';
import { claimExport, PLUS_EXPORTS_PER_DAY, refundExport } from '../../resources/plus';
import { toCsv } from '../../utils/csv';
import { isFeatureEnabled } from '../../utils/features';
import { FINDER_READ_ROWS, runSeasonFinder, type FinderResult, type FinderRow } from './data';
import { finderStats, isSearch, parseSeasonFinder, type FinderKind, type FinderLeague } from './filters';
import { FINDER_FLAG, finderLimited, finderSetup } from './route';

/** The rows under machine names: a stat's URL key, a rate as a percentage under `<key>_pct` (45.1, as the page prints and the URL takes it). */
export function seasonFinderCsv(rows: readonly FinderRow[], kind: FinderKind, league: FinderLeague): string {
    // games is a column of its own
    const stats = Object.entries(finderStats(kind, league)).filter(([key]) => key !== 'games');
    const who = kind === 'player' ? ['season', 'player_id', 'player_name', 'team_id', 'team', 'position', 'games'] : ['season', 'team_id', 'team_name', 'team', league === 'nfl' ? 'division' : 'conference', 'games'];
    return toCsv([
        [...who, ...stats.map(([key, s]) => (s.pct ? `${key}_pct` : key))],
        ...rows.map((r) => [
            ...(kind === 'player' ? [r.season, r.playerId, r.name, r.teamId, r.teamAbbr, r.position, r.games] : [r.season, r.teamId, r.name, r.teamAbbr, r.conference, r.games]),
            // toPrecision drops the float noise of the multiplication
            ...stats.map(([key, s]) => { const v = r.values[key]; return s.pct && v !== null ? Number((v * 100).toPrecision(12)) : v; }),
        ]),
    ]);
}

const FILE_HEADERS = { 'Cache-Control': 'no-store', 'Content-Type': 'text/csv; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };

export async function seasonFinderExport({ params, locals, url, request }: Pick<APIContext, 'params' | 'locals' | 'url' | 'request'>, kind: FinderKind): Promise<Response> {
    const say = (text: string, status: number, retry?: number) => new Response(text, { status, headers: { 'Cache-Control': 'no-store', ...(retry ? { 'Retry-After': String(retry) } : {}) } });
    if (!locals.plus) return say('Forbidden', 403);
    const { league } = params;
    if ((league !== 'cfb' && league !== 'nfl') || !isFeatureEnabled(FINDER_FLAG[kind], locals) || (kind === 'player' && !isFeatureEnabled('stat-search', locals)) || (league === 'nfl' && !isFeatureEnabled('nfl', locals))) return say('Not found', 404);
    const { options, current } = finderSetup(kind, league);
    const filter = parseSeasonFinder(url.searchParams, options);
    if (!isSearch(filter, options.seasons)) return say('Set at least one stat or a season range.', 400);
    // Astro answers a HEAD with this handler: it must not read the seasons or spend one of the day's files
    if (request.method === 'HEAD') return new Response(null, { headers: FILE_HEADERS });
    const { email } = locals.plus;
    if (await finderLimited(request.headers, email)) return say('Too many searches. Wait a minute and try again.', 429, 60);
    const claimedAt = new Date();
    const claim = await claimExport(email, claimedAt);
    if (claim === 'over') return say(`Download limit reached for today (${PLUS_EXPORTS_PER_DAY} files). It resets at midnight UTC.`, 429);
    if (claim === 'busy') return say('Too many downloads at once. Try again in a few seconds.', 429, 5);
    let result: FinderResult;
    try {
        result = await runSeasonFinder(filter, { kind, league, current }, FINDER_READ_ROWS);
    } catch (e) {
        console.error(`season finder export ${league} ${kind}: ${e}`);
        await refundExport(email, claimedAt);
        return say('Search is unavailable right now. Try again in a minute.', 503, 60);
    }
    // the page can say its answer is an earlier one; a saved file can't, and it would still cost one of the day's files
    if (result.stale || result.rows.length === 0) {
        await refundExport(email, claimedAt);
        return result.stale ? say('Search is busy right now. Try again in a minute.', 503, 60)
            : say(result.checked === null ? 'No season matches that search.' : `None of the first ${result.checked.toLocaleString('en-US')} seasons match. Set a stat or narrow the seasons to reach the rest.`, 404);
    }
    // a file cut at the read limit says so in its name; the page's link does too
    const part = result.checked !== null ? `-first-${result.checked}-checked` : result.total !== null && result.total > result.rows.length ? `-first-${result.rows.length}` : '';
    return new Response(seasonFinderCsv(result.rows, kind, league), {
        headers: {
            ...FILE_HEADERS,
            'Content-Disposition': `attachment; filename="gop-${league}-${kind}-seasons${part}.csv"`,
        },
    });
}
