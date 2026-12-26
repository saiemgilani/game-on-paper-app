import { cleanupMode } from './accountCleanup';
import { isFeaturePublic } from './features';
import { alertsLive } from './followAlerts';
import { starSyncLeagues } from './plus';
import { turnstileOn } from './turnstile';
import { pushKeys } from './webPush';

// What /terms and /privacy ('legal-pages') fill in. Both are null until the owner decides them, and the pages then say "to
// be set" and "Draft". test/legalPages.test.ts fails if the flag is 'on' before both are filled in.
/** The date both pages take effect, as printed: "January 1, 2030". */
export const EFFECTIVE_DATE: string | null = null;
/** The business mailing address, on one line. Never a home address. */
export const MAILING_ADDRESS: string | null = null;
export const TO_BE_SET = '(to be set)';

/**
 * Which text of /terms a buyer agrees to: its effective date as YYYY-MM-DD, or a draft's date until there is one. Checkout
 * requires it and stores it with the sale (pages/billing/checkout.ts), so a change to the text needs a new version here:
 * test/legalPages.test.ts pins the two together. The pricing page and each league's copy of it carry the version and are
 * cached, so run purge-game-cache with tags=league-flip (every cached page) once a new one is deployed.
 */
export const TERMS_VERSION = termsVersion();
export function termsVersion(date: string | null = EFFECTIVE_DATE): string {
    const at = Date.parse(`${date} UTC`); // NaN for null or a mistyped date, which legalReady() refuses too
    return Number.isFinite(at) ? new Date(at).toISOString().slice(0, 10) : 'draft-2026-12-26';
}

/** Both filled in: a real date written as above, and an address that isn't blank. */
export function legalReady(date: string | null = EFFECTIVE_DATE, address: string | null = MAILING_ADDRESS): boolean {
    const at = date === null ? NaN : Date.parse(`${date} UTC`);
    return Number.isFinite(at) && !!address?.trim()
        && date === new Date(at).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'UTC' });
}

/**
 * The optional parts of the privacy policy. Each shows only while what it describes is on for the public, so a preview
 * viewer reads today's public policy (an admin can see a part early with ?flags=web-push:on). A new feature that collects
 * something needs its part here and on the page before it goes public. A feature that is turned off again after readers
 * used it keeps its part (put `true` here) until what it stored is gone.
 */
export function privacyParts(
    locals: Parameters<typeof isFeaturePublic>[1],
    secret: (name: string) => string | undefined,
) {
    const live = (flag: string) => isFeaturePublic(flag, locals);
    return {
        google: !!(secret('GOOGLE_CLIENT_ID') && secret('GOOGLE_CLIENT_SECRET')),
        turnstile: turnstileOn(secret('TURNSTILE_SITE_KEY'), secret('TURNSTILE_SECRET_KEY')),
        stars: live('gop-plus') && starSyncLeagues(live).length > 0,
        alerts: alertsLive(live),
        push: live('web-push') && live('pwa') && pushKeys(secret('VAPID_PUBLIC_KEY'), secret('VAPID_PRIVATE_KEY')) !== null,
        offline: live('pwa'),
        dataReports: live('data-error-report'),
        feedbackCopy: !!secret('SDV_ADMIN_TOKEN'),
        cleanup: cleanupMode(secret('ACCOUNT_CLEANUP')) === 'delete',
    };
}
