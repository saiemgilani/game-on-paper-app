// When an account without a plan is old enough to delete: the pure half. The nightly sweep is resources/accountCleanup.ts.

import { parseAccount } from './account';
import { ENTITLEMENT_TIERS, entitlementParts, storedExpiryTime } from './entitlements';
import { isRecord } from './record';

/** How long an account is kept after its plan ends. The privacy policy (pages/privacy.astro) prints
 * this number. */
export const ACCOUNT_KEEP_MONTHS = 12;

/** ACCOUNT_CLEANUP: "1" deletes, "count" only logs how many it would delete; unset or anything else is off. */
export type CleanupMode = 'off' | 'count' | 'delete';
export const cleanupMode = (v: unknown): CleanupMode => (v === '1' ? 'delete' : v === 'count' ? 'count' : 'off');

/** What the stored rows say of an address's plan. `none`: no record of one. `unreadable`: a row or date that can't be
 * read, so the account is kept. */
export type PlanEnd = { state: 'live' } | { state: 'ended'; at: number } | { state: 'none' } | { state: 'unreadable' };

const ENDED = new Set(['canceled', 'incomplete_expired']);
// A new provider state needs an explicit retention decision before its timestamp
// can start a deletion clock. Grant and renewal handling are independent.
const KNOWN_STATUSES = new Set([...ENDED, 'active', 'trialing', 'past_due', 'incomplete', 'unpaid', 'paused']);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;

// Display and renewals accept historic Date.parse formats. Deletion needs a
// complete, verifiable calendar day, including on legacy RFC timestamps.
function retentionTime(raw: unknown): number {
    if (typeof raw !== 'string') return NaN;
    const date = raw.trim();
    if (/^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/i.test(date)) {
        return storedExpiryTime(date);
    }
    const time = Date.parse(date);
    return Number.isFinite(time) && new Date(time).toUTCString() === date ? time : NaN;
}

/** From the plan row (pro:ent) and the subscription views (bill:subs), the latest end either one names. */
export function planEnd(ent: unknown, views: unknown, now: number): PlanEnd {
    const parts = entitlementParts(ent, now);
    if (parts.pro || parts.plus) return { state: 'live' };
    const ends: number[] = [];
    if (ent != null) {
        if (!isRecord(ent) || !(ENTITLEMENT_TIERS as readonly unknown[]).includes(ent.tier)) return { state: 'unreadable' };
        ends.push(...[ent.expires, ...(ent.plusExpires === undefined ? [] : [ent.plusExpires])]
            .map(retentionTime));
    }
    if (views != null) {
        if (!isRecord(views)) return { state: 'unreadable' };
        for (const v of Object.values(views)) {
            if (!isRecord(v) || typeof v.status !== 'string' || !KNOWN_STATUSES.has(v.status) || !isTime(v.at)) return { state: 'unreadable' };
            ends.push(v.at);   // an ended one: about when it ended (views are rewritten only when they change)
            if (ENDED.has(v.status)) continue;
            for (const seconds of [v.periodEnd, v.cancelAt]) {
                if (seconds == null) continue;
                if (!isTime(seconds)) return { state: 'unreadable' };
                ends.push(seconds * 1000);
            }
        }
    }
    if (!ends.length) return { state: 'none' };
    if (ends.some((e) => !Number.isFinite(e))) return { state: 'unreadable' };
    const at = Math.max(...ends);
    return at > now ? { state: 'live' } : { state: 'ended', at };
}

/** Is an account whose plan ended (or was last seen) at `at` past its keep? */
export function pastKeep(at: number, now: number): boolean {
    const d = new Date(at);
    const day = d.getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + ACCOUNT_KEEP_MONTHS);
    if (d.getUTCDate() !== day) d.setUTCDate(0);   // February 29 has no such day a year on: the month's last
    return d.getTime() <= now;
}

/** With no record of a plan: the later of when the sweep first saw it so (`mark`) and the last sign-in (`acct`, by day,
 * counted to that day's end). Null without a readable mark. */
export function noPlanSince(mark: unknown, acct: unknown): number | null {
    const seen = retentionTime(mark);
    if (!Number.isFinite(seen)) return null;
    if (acct != null && !isRecord(acct)) return null;
    // Display can omit a damaged sign-in. Cleanup cannot assume it predates the mark.
    const providers = parseAccount(acct).providers ?? {};
    const raw = isRecord(acct) ? acct.providers : undefined;
    if (raw !== undefined && (!isRecord(raw) || Object.keys(raw).length !== Object.keys(providers).length)) return null;
    const { email, google } = providers;
    return Math.max(seen, ...[email, google].filter((d) => d !== undefined).map((d) => Date.parse(d) + 86_400_000));
}
