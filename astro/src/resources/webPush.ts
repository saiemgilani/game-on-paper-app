import { retrieveGameSummary } from './espn';
import {
    EMPTY_PUSH_RUN, keysMatchCached, lastPlayAt, pushKeys, runPushAlerts, vapidSubject, type PushKv, type PushRunResult,
    type PushStatusHeader,
} from '../utils/webPush';

/**
 * The cron's final-score pass ('web-push', utils/webPush.ts runPushAlerts) on the Worker's own bindings. worker.ts calls
 * it only while pushSendingOn holds: the flags not off, the VAPID pair set and WEB_PUSH_SEND "1".
 */
export async function runPushCron(env: Env, scheduledTime: number, now = Date.now()): Promise<PushRunResult> {
    // the schedule sets the cadence (the first pass of each hour, minute 1, also looks ahead and reports a bad pair); the
    // run's own clock judges what is old news, so a late start never sends a score past its cutoff
    const hourly = new Date(scheduledTime).getUTCMinutes() < 2;
    const e = env as unknown as { ESPN_API_CACHE: PushKv; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string };
    const keys = pushKeys(e.VAPID_PUBLIC_KEY, e.VAPID_PRIVATE_KEY);
    // A pair that does not match would get every push refused (403), and a refused follow is deleted: send nothing. The
    // failure row (the daily digest lists it) is written in the first pass of each hour only, not every two minutes.
    if (!keys || !(await keysMatchCached(keys))) {
        if (hourly) throw new Error('VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY are not one key pair');
        return { ...EMPTY_PUSH_RUN };
    }
    return runPushAlerts({
        kv: e.ESPN_API_CACHE, keys, subject: vapidSubject(e.VAPID_SUBJECT), now, refreshAhead: hourly,
        // the summary's header carries the status, the score and the current kickoff; its drives, the last play's time
        status: async (league, game) => {
            const summary = await retrieveGameSummary(game, league) as { header?: PushStatusHeader } | null;
            return summary?.header ? { header: summary.header, lastPlayAt: lastPlayAt(summary) } : null;
        },
        post: (endpoint, init) => fetch(endpoint, { ...init, signal: AbortSignal.timeout(10_000) }),
    });
}
