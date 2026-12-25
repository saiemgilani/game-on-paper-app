/**
 * The read behind the Data & Sources page's checks (ACC-2026-0487, 'data-checks'): the season's public summary file on
 * the sportsdataverse-data release, about 1 KB, held an hour in Cloudflare's cache. Never rejects: a page without the
 * file is the page without the section.
 */
import { dataChecks, isCheckSummary, summaryUrl, type CheckedLeague, type DataChecks } from '../utils/dataChecks';

const TIMEOUT_MS = 4000;

async function readSummary(league: CheckedLeague, season: number, signal: AbortSignal): Promise<DataChecks | null | 'missing'> {
    const res = await fetch(summaryUrl(league, season), {
        signal,
        headers: { 'User-Agent': 'game-on-paper' },
        cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': 3600, 404: 300, '500-599': 0 } },
    } as RequestInit);
    if (res.status === 404) return 'missing';
    if (!res.ok) throw new Error(`the summary answered ${res.status}`);
    const body: unknown = await res.json();
    if (!isCheckSummary(body, league, season)) throw new Error('not a check summary');
    return dataChecks(body);
}

/** This season's results, or last season's until this one has a checked game or while its file cannot be read. */
export async function retrieveDataChecks(league: CheckedLeague, season: number): Promise<DataChecks | null> {
    const signal = AbortSignal.timeout(TIMEOUT_MS); // both reads together: a stalled file costs the page this once
    for (const year of [season, season - 1]) {
        try {
            const checks = await readSummary(league, year, signal);
            if (checks && checks !== 'missing') return checks;
        } catch (e) {
            console.error(`[data-checks] ${league} ${year}: ${e instanceof Error ? e.message : 'read failed'}`);
        }
    }
    return null;
}
