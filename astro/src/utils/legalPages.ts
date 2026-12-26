import { cleanupMode } from './accountCleanup';
import { isFeaturePublic } from './features';
import { turnstileOn } from './turnstile';

// What /terms and /privacy ('legal-pages') fill in. Both are null until the owner decides them, and the pages then say "to
// be set" and "Draft". test/legalPages.test.ts fails if the flag is 'on' while either is null.
/** The date both pages take effect, as printed: "January 1, 2030". */
export const EFFECTIVE_DATE: string | null = null;
/** The business mailing address, on one line. Never a home address. */
export const MAILING_ADDRESS: string | null = null;
export const TO_BE_SET = '(to be set)';

export const legalReady = (): boolean => EFFECTIVE_DATE !== null && MAILING_ADDRESS !== null;

/**
 * The optional parts of the privacy policy. Each shows only while what it describes is on for the public, so a preview
 * viewer reads today's public policy (an admin can see a part early with ?flags=web-push:on). A new feature that collects
 * something needs its part here and on the page before it goes public.
 */
export function privacyParts(
    locals: Parameters<typeof isFeaturePublic>[1],
    secret: (name: string) => string | undefined,
) {
    const live = (flag: string) => isFeaturePublic(flag, locals);
    return {
        google: !!(secret('GOOGLE_CLIENT_ID') && secret('GOOGLE_CLIENT_SECRET')),
        turnstile: turnstileOn(secret('TURNSTILE_SITE_KEY'), secret('TURNSTILE_SECRET_KEY')),
        stars: live('starred-players-sync') && live('gop-plus'),
        alerts: live('follow-alerts'),
        push: live('web-push'),
        offline: live('pwa'),
        dataReports: live('data-error-report'),
        // the site's own DSN: the API host has a separate one, which the Worker can't see
        sentry: !!secret('SENTRY_DSN'),
        feedbackCopy: !!secret('SDV_ADMIN_TOKEN'),
        cleanup: cleanupMode(secret('ACCOUNT_CLEANUP')) === 'delete',
    };
}
