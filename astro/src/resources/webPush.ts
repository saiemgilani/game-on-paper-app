import { retrieveGameSummary } from './espn';
import { pushKeys, runPushAlerts, vapidSubject, type PushKv, type PushRunResult, type PushStatusHeader } from '../utils/webPush';

/**
 * The cron's final-score pass ('web-push', utils/webPush.ts runPushAlerts) on the Worker's own bindings. worker.ts calls
 * it only while pushSendingOn holds: the flags not off, the VAPID pair set and WEB_PUSH_SEND "1".
 */
export function runPushCron(env: Env, now: number): Promise<PushRunResult> {
    const e = env as unknown as { ESPN_API_CACHE: PushKv; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };
    const keys = pushKeys(e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY);
    if (!keys) return Promise.resolve({ follows: 0, games: 0, checked: 0, sent: 0, dropped: 0, failed: 0, truncated: false });
    return runPushAlerts({
        kv: e.ESPN_API_CACHE, keys, subject: vapidSubject(e.VAPID_SUBJECT), now,
        // the summary's header carries the status and the score; the cdn payload is not needed for that
        status: async (league, game) => ((await retrieveGameSummary(game, league)) as { header?: PushStatusHeader } | null)?.header ?? null,
        post: (endpoint, init) => fetch(endpoint, { ...init, signal: AbortSignal.timeout(10_000) }),
    });
}
