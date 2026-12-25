// When an account without a plan is old enough to delete: the pure half. The nightly sweep is resources/accountCleanup.ts.

import { parseAccount } from './account';
import { ENTITLEMENT_TIERS, entitlementParts } from './entitlements';
import { isRecord } from './record';

/** How long an account is kept after its plan ends. The draft privacy policy brackets the number for counsel: change
 * both together. */
export const ACCOUNT_KEEP_MONTHS = 12;

/** ACCOUNT_CLEANUP: "1" deletes, "count" only logs how many it would delete; unset or anything else is off. */
export type CleanupMode = 'off' | 'count' | 'delete';
export const cleanupMode = (v: unknown): CleanupMode => (v === '1' ? 'delete' : v === 'count' ? 'count' : 'off');

/** What the stored rows say of an address's plan. `none`: no record of one. `unreadable`: a row or date that can't be
 * read, so the account is kept. */
export type PlanEnd = { state: 'live' } | { state: 'ended'; at: number } | { state: 'none' } | { state: 'unreadable' };

const ENDED = new Set(['canceled', 'incomplete_expired']);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** From the plan row (pro:ent) and the subscription views (bill:subs), the latest end either one names. */
export function planEnd(ent: unknown, views: unknown, now: number): PlanEnd {
    const parts = entitlementParts(ent, now);
    if (parts.pro || parts.plus) return { state: 'live' };
    const ends: number[] = [];
    if (ent != null) {
        if (!isRecord(ent) || !(ENTITLEMENT_TIERS as readonly unknown[]).includes(ent.tier)) return { state: 'unreadable' };
        ends.push(...[ent.expires, ...(ent.plusExpires === undefined ? [] : [ent.plusExpires])]
            .map((v) => (typeof v === 'string' ? Date.parse(v) : NaN)));
    }
    if (views != null) {
        if (!isRecord(views)) return { state: 'unreadable' };
        for (const v of Object.values(views)) {
            if (!isRecord(v) || typeof v.status !== 'string' || !isTime(v.at)) return { state: 'unreadable' };
            ends.push(v.at);   // an ended one: about when it ended (views are rewritten only when they change)
            if (!ENDED.has(v.status)) ends.push(...[v.periodEnd, v.cancelAt].filter(isTime).map((s) => s * 1000));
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
    const seen = typeof mark === 'string' ? Date.parse(mark) : NaN;
    if (!Number.isFinite(seen)) return null;
    const { email, google } = parseAccount(acct).providers ?? {};
    return Math.max(seen, ...[email, google].filter((d) => d !== undefined).map((d) => Date.parse(d) + 86_400_000));
}
