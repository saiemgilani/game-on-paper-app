// 'bball-most-needed' (ACC-2026-0724): the weekly copy of the most needed players. .github/workflows/most-needed.yml builds it on
// Tuesdays in season, checks it (python/tools/check_most_needed.py) and uploads it to this repository's `mbb-most-needed` release, so new
// numbers need no deploy. Each isolate keeps it in memory for an hour. While it can't be read, the last copy read serves, or else the one
// saved in the build (static/mbb-most-needed.json): the page prints the day its numbers run through, so an older copy says so itself.
import { isNeededFile, newestSeasons, savedNeeded, type NeededFile } from '../utils/mostNeeded';

export const NEEDED_URL = 'https://github.com/saiemgilani/game-on-paper-app/releases/download/mbb-most-needed/mbb-most-needed.json';
export const NEEDED_TTL_MS = 60 * 60 * 1000;
/** After a failed read: no new one for a minute, so an outage doesn't add a wait to every view. */
const RETRY_MS = 60_000;
const TIMEOUT_MS = 3_000;
const HOUR = 3600;

let kept: NeededFile | null = null;
let nextRead = -Infinity;
/** Tests only: forget the copy in memory. */
export const resetNeeded = (): void => { kept = null; nextRead = -Infinity; };

/** Never throws: at worst it is the copy in the build. */
export async function readNeeded(now = Date.now()): Promise<NeededFile> {
    if (now >= nextRead) {
        try {
            const res = await fetch(NEEDED_URL, {
                signal: AbortSignal.timeout(TIMEOUT_MS),
                headers: { 'User-Agent': 'game-on-paper' },
                cf: { cacheEverything: true, cacheTtlByStatus: { '200-299': HOUR, 404: 60, '500-599': 0 } },
            } as RequestInit);
            if (!res.ok) throw new Error(`answered ${res.status}`);
            const file: unknown = await res.json();
            if (!isNeededFile(file)) throw new Error('has an unknown shape');
            kept = newestSeasons(await savedNeeded(), file);
            nextRead = now + NEEDED_TTL_MS;
        } catch (e) {
            nextRead = now + RETRY_MS;
            console.warn(`the weekly most needed players ${e instanceof Error ? e.message : String(e)}: an older copy serves`);
        }
    }
    return kept ?? savedNeeded();
}
