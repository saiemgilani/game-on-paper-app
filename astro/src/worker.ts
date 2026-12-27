import { handle } from '@astrojs/cloudflare/handler';
import { captureException, withSentry } from '@sentry/cloudflare';
import { cache, WorkerEntrypoint } from 'cloudflare:workers';
import { getCurrentScoreboard } from './resources/espn';
import { sdvPurgeTarget } from './resources/sdv';
import { CURRENT_SEASON_CONFIG } from './utils/config';
import { type IngestStamps, PURGED_FOR_INGEST_KEY, SUMMARY_PAGE_TAGS } from './utils/pagePurge';
import { plusViewer, proOddsViewer, runProDigest, sendEmail, sweepLoginMarkers } from './resources/pro';
import { runFlagReadyNotify } from './resources/flagReadyNotify';
import { flagNotifyDue, flagNotifyLog } from './utils/flagReadyNotify';
import { keyedRequest, rendersForPlus, rendersForPro, skipsCache } from './utils/cacheKey';
import { withSecurityHeaders } from './utils/securityHeaders';
import { isChartEmbedPath } from './utils/chartEmbed';
import { FLAGS } from './utils/features';
import { PREDICTION_LEAGUES, pregameShown, shouldSnapshot } from './utils/predictions';
import { runPredictionSnapshot } from './resources/predictions';
import { sentryOptions } from './utils/sentry';
import { runUptimeProbe } from './resources/uptime';
import { recordCronFailure, runDailyDigest, runStripeCheck } from './resources/dailyDigest';
import { runForgets } from './resources/signinLog';
import { runFollowCron } from './resources/followAlerts';
import { cleanupLog, runAccountCleanup } from './resources/accountCleanup';
import { runPushCron } from './resources/webPush';
import { runJobs } from './resources/jobs';
import { followSendingOn } from './utils/followAlerts';
import { pushRunLog, pushSendingOn } from './utils/webPush';
import { LiveGame, liveGameRequest, type LiveEnv, type LiveExports } from './resources/liveGame';

// 'live-score-push' (resources/liveGame.ts): the class wrangler.jsonc's `exports` declares. Once deployed, neither goes without the other
export { LiveGame };

// Wrangler generates the bound resources. Optional deployment secrets need
// explicit types at the Worker boundary and may be absent in local previews.
type WorkerEnv = Env & LiveEnv & {
    SENTRY_DSN?: string;
    SENTRY_ENVIRONMENT?: string;
    APP_VERSION?: string;
    VAPID_PUBLIC_KEY?: string;
    VAPID_PRIVATE_KEY?: string;
    WEB_PUSH_SEND?: string;
    FOLLOW_ALERTS_SEND?: string;
    ADMIN_ACCOUNTS?: string;
    FLAG_REVIEW_EMAILS?: string;
    PRO_DIGEST_ENABLED?: string;
    ACCOUNT_CLEANUP?: string;
};

// Clear the summary-backed pages once per Data API ingest (utils/pagePurge.ts).
async function purgePagesAfterIngest(env: WorkerEnv, ctx: ExecutionContext) {
    try {
        const purgedFor = await env.SDV_API_CACHE.get<IngestStamps>(PURGED_FOR_INGEST_KEY, 'json') ?? {};
        const target = await sdvPurgeTarget(purgedFor, Date.now());
        if (!target) return;
        // a failed purge resolves (not rejects): leave the key so the next run retries
        // from the Site entrypoint: a purge reaches only the cache of the entrypoint that calls it
        const res = await ctx.exports.Site.purge(SUMMARY_PAGE_TAGS);
        if (!res.success) throw new Error(JSON.stringify(res.errors));
        await env.SDV_API_CACHE.put(PURGED_FOR_INGEST_KEY, JSON.stringify(target));
        console.info(`Purged ${SUMMARY_PAGE_TAGS.join(',')} for new ingests in ${Object.keys(target).length} tables`);
    } catch (err) {
        console.error(`ERROR while purging pages after an ingest: ${err}`);
        captureException(err);
        ctx.waitUntil(recordCronFailure(env, 'page purge after an ingest', err));
    }
}

/**
 * The site, behind Workers Caching (wrangler.jsonc `exports.Site`). The default entrypoint has caching off and
 * only shapes the key: it hands each request over with the query parameters no page reads dropped
 * (utils/cacheKey.ts), so `?v=…` or `?x=1` is a cache hit instead of a render.
 */
class SiteEntrypoint extends WorkerEntrypoint<WorkerEnv> {
    fetch(request: Request) {
        return handle(request, this.env, this.ctx);
    }
    /** a tag purge of the site's cache, for the cron (which runs outside this entrypoint) */
    purge(tags: string[]) {
        return cache.purge({ tags });
    }
}

// Sentry (utils/sentry.ts) wraps both entrypoints: Site renders the pages (the middleware reports a failed render),
// the default one runs the cron. Inert until the SENTRY_DSN secret is set.
export const Site = withSentry((env: WorkerEnv) => sentryOptions(env), SiteEntrypoint);

export default withSentry((env: WorkerEnv) => sentryOptions(env), {
    async fetch(request, env, ctx) {
        // before the cache and the headers: a WebSocket's response can't be copied
        const live = await liveGameRequest(request, env, ctx.exports as unknown as LiveExports);
        if (live) return live;
        // a signed-in admin's page renders here, uncached, instead of reaching Site's cached copy (utils/cacheKey.ts)
        // security headers on the way out (utils/securityHeaders.ts), here so a Workers Caching HIT gets them too
        // ...and so does a Plus viewer's basketball page, whose render carries the depth sections (utils/cacheKey.ts rendersForPlus)
        // a failed entitlement read is reported and reads as no Plus: the cached free page, as the middleware would render
        const isPlus = (cookie: string) => plusViewer(cookie, env.PRO_COOKIE_SECRET).then((v) => !!v, (err) => { captureException(err); return false; });
        // ...and a Pro viewer's basketball or NFL game page, whose render carries the Pro panels (utils/cacheKey.ts rendersForPro)
        const isPro = (cookie: string) => proOddsViewer(cookie, env.PRO_COOKIE_SECRET).then((v) => !!v, (err) => { captureException(err); return false; });
        const framable = isChartEmbedPath(new URL(request.url).pathname); // a chart's own page: other sites may frame it
        if (skipsCache(request) || await rendersForPlus(request, isPlus) || await rendersForPro(request, isPro)) return withSecurityHeaders(await handle(keyedRequest(request), env, ctx), framable);
        return withSecurityHeaders(await ctx.exports.Site.fetch(keyedRequest(request)), framable);
    },
    // Queued jobs (resources/jobs.ts). Only a queue wrangler.jsonc declares ever calls this. The switches stop new jobs, not
    // the ones already queued. What the jobs do is loaded here, so no page's start pays for it.
    async queue(batch, env, ctx) {
        const { jobHandlers } = await import('./resources/jobHandlers');
        await runJobs(batch, jobHandlers(({ tags }) => ctx.exports.Site.purge(tags)), (message) => {
            captureException(new Error(message));
            return recordCronFailure(env, 'queue', message);
        });
    },
    async scheduled(controller, env, ctx) {
        // cron fires every minute.
        const config = CURRENT_SEASON_CONFIG;
        // Bucket the *scheduled* time (always minute-aligned, no delivery jitter)
        // into whole minutes and fire every N minutes.
        const refreshMinutes = Math.max(1, Math.round(config.scoreboardRefreshRate / 60));
        const scheduledMinute = Math.floor(controller.scheduledTime / 60_000);
        const at = new Date(controller.scheduledTime);
        // A failed task: its log line, Sentry, and an error_log row the daily digest lists (resources/dailyDigest.ts).
        const failed = (task: string) => (err: unknown) => {
            console.error(`ERROR in ${task}: ${err}`);
            captureException(err);
            ctx.waitUntil(recordCronFailure(env, task, err));
        };
        // registered before the scoreboard await, so a stalled ESPN fetch can't skip it
        if (scheduledMinute % 15 == 0) ctx.waitUntil(purgePagesAfterIngest(env, ctx));
        // sign-in log erasures and moves kept by resources/signinLog.ts forgetSignIns, once each and in order
        if (scheduledMinute % 15 == 0) ctx.waitUntil(runForgets(at)
            .then((n) => { if (n) console.info(`sign-in log erasures done: ${n}`); })
            .catch(failed('sign-in log erasures')));
        // The API's uptime probe (resources/uptime.ts): every 5 minutes, a Discord post when it goes down or comes back.
        if (scheduledMinute % 5 == 0) ctx.waitUntil(runUptimeProbe(env));
        // The owner's own numbers (resources/dailyDigest.ts): 09:00 UTC the read-only Stripe check, 13:00 UTC (8 a.m.
        // Eastern in winter) the daily digest that carries its result to the Discord alert channel. Each shares its
        // minute's operation budget with the other tasks, so the check keeps its own use near 130. Neither needs a
        // switch: without its secret each says "not set up". Registered before the scoreboard await, like the purge.
        if (at.getUTCHours() === 9 && at.getUTCMinutes() === 0) {
            ctx.waitUntil(runStripeCheck(env, controller.scheduledTime)
                .then((c) => console.info(`Stripe check: ${c.error ?? `${c.paying} paying, ${c.paidNoAccess.length} paid without access, ${c.accessNoPayment.length} access without payment, ${c.outOfStep?.length ?? 0} out of step`}`))
                .catch(failed('the Stripe check')));
        }
        // Final-score alerts ('web-push', utils/webPush.ts): on odd minutes, only with the flags not off, the VAPID pair
        // set and WEB_PUSH_SEND "1" (the owner's go-live switch). Registered before the scoreboard await, like the purge.
        if (scheduledMinute % 2 == 1 && pushSendingOn(FLAGS, env)) {
            ctx.waitUntil(runPushCron(env, controller.scheduledTime)
                .then((r) => { const line = pushRunLog(r); if (line) console.info(line); })
                .catch(failed('push alerts')));
        }
        // Followed teams and players ('follow-alerts', utils/followAlerts.ts): once an hour, only with web push able to
        // send and FOLLOW_ALERTS_SEND "1", a go-live switch of its own.
        if (at.getUTCMinutes() === 37 && followSendingOn(FLAGS, env, pushSendingOn(FLAGS, env))) {
            ctx.waitUntil(runFollowCron(env)
                .then((r) => { if (r.events) console.info(`follow alerts: ${r.events} changes, ${r.sent} sent, ${r.failed} failed, ${r.gone} gone${r.left ? ', more next hour' : ''}`); })
                .catch(failed('follow alerts')));
        }
        if (at.getUTCHours() === 13 && at.getUTCMinutes() === 0) {
            ctx.waitUntil(runDailyDigest(env, controller.scheduledTime)
                .then((r) => console.info(`daily digest: ${r}`))
                .catch(failed('the daily digest')));
        }

        if (scheduledMinute % refreshMinutes == 0) {
            try {
                console.info(`Firing scheduled refresh of scoreboard...`)
                await getCurrentScoreboard(false, true);
            } catch (err) {
                console.error(`ERROR while refreshing scoreboard cache: ${err}`)
                captureException(err);
                ctx.waitUntil(recordCronFailure(env, 'scoreboard refresh', err));
            }
        } else {
            console.info(`Skipping scheduled refresh of scoreboard, cadence: every ${refreshMinutes} min.`)
        }

        // Each cron task's failure goes to Sentry too (captureException beside its console.error). ponytail: the SDK
        // flushes at most 2s after this handler returns, so a task that fails later than that keeps only its log line.
        // The model prediction tracker's snapshot ('prediction-tracker', utils/predictions.ts): every 30 minutes while the
        // flag is not 'off', each league's scheduled games get the pregame projection before kickoff and finals get scored.
        // A league whose pregame number is behind a flag that is off records nothing (pregameShown).
        if (shouldSnapshot(scheduledMinute, FLAGS['prediction-tracker'])) {
            for (const league of PREDICTION_LEAGUES.filter((l) => pregameShown(l, FLAGS))) {
                // the clock it checks kickoff against is the wall clock when it runs, never the (earlier) scheduled minute:
                // a cron delivered late must not stamp a projection with a time before the one it was made at
                ctx.waitUntil(runPredictionSnapshot(league)
                    .then((r) => console.info(`prediction snapshot ${league}: ${r.recorded} recorded, ${r.settled} settled`))
                    .catch(failed(`prediction snapshot ${league}`)));
            }
        }

        // Game on Paper Pro's portal digest, 12:00 UTC (7 a.m. Eastern in the Dec/Jan
        // windows), mailing yesterday's matching entrants. Off unless PRO_DIGEST_ENABLED
        // is "1". ponytail: switched on by hand for each portal window.
        // Spent Pro magic-link markers in R2, once a day at 04:00 UTC.
        if (at.getUTCHours() === 4 && at.getUTCMinutes() === 0) {
            ctx.waitUntil(sweepLoginMarkers()
                .then((n) => console.info(`Pro sign-in markers swept: ${n}`))
                .catch(failed('the Pro sign-in marker sweep')));
        }
        // Accounts a year past their plan's end (resources/accountCleanup.ts), at 04:08 UTC, a minute no other daily task
        // shares. Off until ACCOUNT_CLEANUP is "1"; "count" only logs how many would go.
        if (at.getUTCHours() === 4 && at.getUTCMinutes() === 8) {
            ctx.waitUntil(runAccountCleanup(env.ACCOUNT_CLEANUP, controller.scheduledTime)
                .then((r) => { if (r) (r.error ? console.warn : console.info)(cleanupLog(r)); })
                .catch(failed('the account clean-up')));
        }
        // "Ready to proof" emails (resources/flagReadyNotify.ts), at :25 past each hour: a passing evidence card for a
        // 'preview' flag nobody has voted on and no block stands on, once per reviewer per verdict digest. Nothing is sent until the owner sets an
        // address: FLAG_REVIEW_EMAILS (account name to address) for ADMIN_ACCOUNTS, or one on an Accounts-tab reviewer.
        if (flagNotifyDue(controller.scheduledTime)) {
            ctx.waitUntil(runFlagReadyNotify({
                kv: env.GOP_ADMIN, accountsRaw: env.ADMIN_ACCOUNTS, emailsRaw: env.FLAG_REVIEW_EMAILS,
                flags: FLAGS, send: sendEmail, now: controller.scheduledTime,
            })
                .then((r) => { const line = flagNotifyLog(r); if (line) console.info(line); })
                .catch(failed('flag-ready emails')));
        }
        if (env.PRO_DIGEST_ENABLED === '1' && at.getUTCHours() === 12 && at.getUTCMinutes() === 0) {
            const today = at.toISOString().slice(0, 10);
            const yesterday = new Date(controller.scheduledTime - 86_400_000).toISOString().slice(0, 10);
            ctx.waitUntil(runProDigest(yesterday, today)
                .then((n) => console.info(`Pro portal digest: ${n} emails`))
                .catch(failed('Pro portal digest')));
        }
    },
} satisfies ExportedHandler<WorkerEnv>);