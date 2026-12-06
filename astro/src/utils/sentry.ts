import type { CloudflareOptions } from '@sentry/cloudflare';
import { scrubEvent, scrubSpan, scrubSpanName, scrubValue } from './sentryScrub';

type Integration = Extract<NonNullable<CloudflareOptions['integrations']>, readonly unknown[]>[number];

/**
 * The envelope trace header (dynamic sampling context) copies the root span name as `transaction`, and no
 * beforeSend* hook reaches it: scrub it as it is made. Only matters if SENTRY_TRACES_SAMPLE_RATE turns tracing on.
 */
const scrubOutsideHooks: Integration = {
    name: 'ScrubOutsideHooks',
    setup(client) {
        client.on('createDsc', (dsc) => {
            if (dsc.transaction) dsc.transaction = scrubSpanName(dsc.transaction);
        });
    },
};

/**
 * Sentry options for the Worker (`withSentry` in src/worker.ts). Inert without the `SENTRY_DSN` secret: `enabled` is
 * false and nothing is sent. Errors only: no tracesSampleRate (spans would record subrequest URLs, which is why
 * wrangler.jsonc keeps `observability.traces` off), and no trace headers on outgoing fetches (ESPN, the Data API,
 * Discord, Resend). Ported from sportsdataverse-web lib/sentryOptions.ts (#148).
 */
export function sentryOptions(env: { SENTRY_DSN?: string; SENTRY_ENVIRONMENT?: string; APP_VERSION?: string }): CloudflareOptions {
    const dsn = env.SENTRY_DSN || undefined;
    return {
        dsn,
        enabled: Boolean(dsn),
        environment: env.SENTRY_ENVIRONMENT || 'production',
        release: env.APP_VERSION || undefined,
        // one Sentry project serves the Worker and the API: this tag tells them apart (python/sentry_scrub.py sets runtime=api)
        initialScope: { tags: { runtime: 'worker' } },
        // SDK v11 collects user info (IP), cookies, headers, bodies and query strings by default; turn all of it off.
        // (`sendDefaultPii` no longer exists in v11; this is its replacement.)
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: { request: { allow: ['user-agent', 'content-type', 'accept'] }, response: false },
            httpBodies: [],
            urlQueryParams: false,
            stackFrameVariables: false,
            databaseQueryData: false,
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
            mcp: { inputs: false, outputs: false },
        },
        // ...and a second pass over every error, breadcrumb and span that is sent (utils/sentryScrub.ts).
        beforeSend: scrubEvent,
        beforeSendSpan: scrubSpan,
        // a fetch breadcrumb carries its URL: the Discord webhook token is in the path
        beforeBreadcrumb: (breadcrumb) => scrubValue(breadcrumb),
        integrations: (defaults: Integration[]) => [scrubOutsideHooks, ...defaults],
        tracePropagationTargets: [],
    };
}
