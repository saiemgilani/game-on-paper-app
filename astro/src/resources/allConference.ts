// 'cfb-all-conference' (ACC-2026-0605): the all-conference teams, one private object in the PRO_BUCKET R2, written by hand with
// python/tools/build_cfb_all_conference.py's output (its docstring has the steps). The owner keeps the table out of this public repository, so never
// commit it. Deleting the object does not take it down at once (copies in memory, cached pages): turn the flag off for that. It changes once a season: a copy is kept in memory for six hours, and serves on while a re-read fails.
import { env } from 'cloudflare:workers';
import { isAllConference, type AllConferenceData } from '../utils/allConference';
import { within } from './python';

export const ALL_CONFERENCE_KEY = 'honors/cfb-all-conference.json';
const KEEP_MS = 6 * 60 * 60 * 1000;
/** no second try for a minute after a failure, so an outage costs one wait a minute, not one a view */
const RETRY_MS = 60_000;

let kept: { at: number; data: AllConferenceData } | null = null;
let failedAt = -Infinity;
/** Tests only. */
export const forgetAllConference = (): void => { kept = null; failedAt = -Infinity; };

/** The table, or null when there is none to show: not written yet, unreadable, or not in the shape the page reads. Never throws. */
export async function readAllConference(now = Date.now()): Promise<AllConferenceData | null> {
    if ((kept && now - kept.at < KEEP_MS) || now - failedAt < RETRY_MS) return kept?.data ?? null;
    try {
        const text = await within((async () => (await env.PRO_BUCKET?.get(ALL_CONFERENCE_KEY))?.text())(), 'all-conference teams');
        if (!text) throw new Error('no object');
        let data: unknown;
        // JSON.parse quotes what it could not read, and the table stays out of the log
        try { data = JSON.parse(text); } catch { throw new Error('not JSON'); }
        if (!isAllConference(data)) throw new Error('not the table');
        // a slower read that began earlier may hold the object this one replaced
        if (!kept || now >= kept.at) kept = { at: now, data };
        return data;
    } catch (e) {
        console.error(`[all-conference] ${e instanceof Error ? e.message : 'read failed'}`);
        failedAt = now;
        return kept?.data ?? null;
    }
}
