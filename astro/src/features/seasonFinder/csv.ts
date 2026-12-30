/**
 * The season finders' CSV download (ACC-2026-0373): /plus/export/<cfb|nfl>/player-seasons.csv and team-seasons.csv, the page's
 * own query with every season that matches and every stat, sent as it is read. The middleware has checked the entitlement and keeps it
 * no-store; the check here is a second lock. One file counts against the subscriber's daily exports (resources/plus claimExport)
 * and gives its slot back when no file comes of it, as the game exports do.
 */
import type { APIContext } from 'astro';
import { claimExport, PLUS_EXPORTS_PER_DAY, refundExport } from '../../resources/plus';
import { toCsv } from '../../utils/csv';
import { isFeatureEnabled } from '../../utils/features';
import { seasonPages, type FinderRow } from './data';
import { finderStats, isSearch, parseSeasonFinder, type FinderKind, type FinderLeague } from './filters';
import { FINDER_FLAG, finderLimited, finderSetup } from './route';

/** The rows under machine names: a stat's URL key, a rate as a percentage under `<key>_pct` (45.1, as the page prints and the URL takes it). */
export function seasonFinderCsv(rows: readonly FinderRow[], kind: FinderKind, league: FinderLeague, head = true): string {
    // games is a column of its own
    const stats = Object.entries(finderStats(kind, league)).filter(([key]) => key !== 'games');
    const who = kind === 'player' ? ['season', 'player_id', 'player_name', 'team_id', 'team', 'position', 'games'] : ['season', 'team_id', 'team_name', 'team', league === 'nfl' ? 'division' : 'conference', 'games'];
    return toCsv([
        ...(head ? [[...who, ...stats.map(([key, s]) => (s.pct ? `${key}_pct` : key))]] : []),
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
    const abandoned = () => new Response(null, { status: 499, headers: { 'Cache-Control': 'no-store' } });
    if (request.signal.aborted) return abandoned();
    // Astro answers a HEAD with this handler: it must not read the seasons or spend one of the day's files
    if (request.method === 'HEAD') return new Response(null, { headers: FILE_HEADERS });
    const { email } = locals.plus;
    if (await finderLimited(request.headers, email)) return say('Too many searches. Wait a minute and try again.', 429, 60);
    if (request.signal.aborted) return abandoned();
    const claimedAt = new Date();
    const claim = await claimExport(email, claimedAt).catch(() => null);
    if (claim === null) return say('Download usage unavailable. Try again shortly.', 503, 30);
    if (claim === 'over') return say(`Download limit reached for today (${PLUS_EXPORTS_PER_DAY} files). It resets at midnight UTC.`, 429);
    if (claim === 'busy') return say('Too many downloads at once. Try again in a few seconds.', 429, 5);
    const release = async () => {
        await refundExport(email, claimedAt);
        return abandoned();
    };
    if (request.signal.aborted) return release();
    const pages = seasonPages(filter, { kind, league, current });
    const next = async () => {
        const { value, done } = await pages.next();
        // the page can say its answer is an earlier one; a saved file can't, and it would still cost one of the day's files
        if (!done && value.stale) throw new Error('only an earlier answer');
        return done ? null : value.rows;
    };
    const failed = async (e: unknown) => {
        console.error(`season finder export ${league} ${kind}: ${e}`);
        await refundExport(email, claimedAt);
    };
    let rows: FinderRow[] | null;
    try {
        rows = await next();
    } catch (e) {
        await failed(e);
        return say('Search is unavailable right now. Try again in a minute.', 503, 60);
    }
    if (request.signal.aborted) {
        await pages.return(undefined);
        return release();
    }
    if (!rows?.length) {
        await refundExport(email, claimedAt);
        return say('No season matches that search.', 404);
    }
    // all of college football is 80 reads: each is sent on before the next, so the file is never held whole
    let head = true;
    // Once bytes have been offered, a client cancellation cannot prove the file failed.
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
        async pull(c) {
            try {
                if (!head) rows = await next();
                if (cancelled) return;
                if (!rows) { c.close(); return; }
                c.enqueue(new TextEncoder().encode(seasonFinderCsv(rows, kind, league, head)));
                head = false;
            } catch (e) {
                if (cancelled) return;
                // the browser reports a failed download, never a short file
                c.error(e);
                await failed(e);
            }
        },
        cancel: async () => { cancelled = true; await pages.return(undefined); },
    });
    return new Response(body, { headers: { ...FILE_HEADERS, 'Content-Disposition': `attachment; filename="gop-${league}-${kind}-seasons.csv"` } });
}
