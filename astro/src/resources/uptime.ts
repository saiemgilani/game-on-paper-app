// The API's uptime probe, run by the cron every 5 minutes (src/worker.ts): GET PYTHON_HTTP_URL/healthcheck and post
// to Discord when the API goes down (two failed probes in a row, so one slow answer is not a page) and when it comes
// back. The webhook lives only in the DISCORD_ALERT_WEBHOOK_URL secret and is never logged; unset, the probe only logs.
// State is one GOP_ADMIN key, written only while failing or on a change.
// ponytail: probes the API only. The site itself needs a probe from outside this Worker (a dead Worker runs no cron).
import { webhookUrl } from '../utils/feedback';
import { apiHeaders } from '../utils/telemetry';

export const UPTIME_KEY = 'uptime:api';
const FAILS_TO_ALERT = 2;

export type UptimeState = { down: boolean; fails: number; since?: number };

/** The next state, and the alert (if any) a probe result calls for. Pure, so test/uptime.test.ts covers it. */
export function nextUptime(prev: UptimeState | null, ok: boolean, now: number):
    { state: UptimeState; alert: 'down' | 'up' | null; write: boolean } {
    const p = prev ?? { down: false, fails: 0 };
    if (ok) {
        if (p.down) return { state: { down: false, fails: 0 }, alert: 'up', write: true };
        return { state: { down: false, fails: 0 }, alert: null, write: p.fails > 0 };
    }
    if (p.down) return { state: p, alert: null, write: false };
    const fails = p.fails + 1;
    // `since` is the first failed probe, so the recovery post counts the whole outage
    const since = p.since ?? now;
    if (fails >= FAILS_TO_ALERT) return { state: { down: true, fails, since }, alert: 'down', write: true };
    return { state: { down: false, fails, since }, alert: null, write: true };
}

/** Post the alert; true once it is delivered, or when no webhook is set (then the log line is the alert). */
async function postAlert(env: Env, alert: 'down' | 'up', base: string, state: UptimeState, prev: UptimeState | null,
    now: number, detail: string): Promise<boolean> {
    const mins = prev?.since ? Math.round((now - prev.since) / 60_000) : null;
    const content = alert === 'down'
        ? `:red_circle: **${base} is DOWN**: /healthcheck failed ${state.fails} probes in a row (${detail}).`
        : `:green_circle: **${base} is back up**${mins !== null ? ` after ~${mins} min` : ''}.`;
    console.warn(`uptime: ${base} ${alert} (${detail})`);
    const hook = webhookUrl((env as any).DISCORD_ALERT_WEBHOOK_URL);
    if (!hook) return true;
    try {
        const res = await fetch(hook, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
            signal: AbortSignal.timeout(10_000),
        });
        if (res.ok) return true;
        console.error(`uptime: the Discord alert post failed (HTTP ${res.status}); retrying next probe`);
    } catch {
        console.error('uptime: the Discord alert post failed (network); retrying next probe');
    }
    return false;
}

export async function runUptimeProbe(env: Env): Promise<void> {
    const base = (env as any).PYTHON_HTTP_URL as string | undefined;
    const kv = (env as any).GOP_ADMIN as KVNamespace | undefined;
    if (!base || !kv) return;
    let ok = false;
    let detail = '';
    try {
        const res = await fetch(`${base}/healthcheck`, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'gop-uptime-probe', ...apiHeaders((env as any).GOP_ORIGIN_KEY) } });
        ok = res.ok;
        detail = `HTTP ${res.status}`;
    } catch (err) {
        detail = (err as Error)?.name === 'TimeoutError' ? 'timed out after 10s' : 'request failed';
    }
    try {
        const now = Date.now();
        const prev = await kv.get<UptimeState>(UPTIME_KEY, 'json');
        const { state, alert, write } = nextUptime(prev, ok, now);
        if (alert === 'up') {
            // Saved BEFORE the post: "back up" is announced only once the state says up, so a failed write can't leave
            // a stored `down` that would swallow the next outage's page. ponytail: a failed "back up" post is not retried.
            await kv.put(UPTIME_KEY, JSON.stringify(state));
            await postAlert(env, alert, base, state, prev, now, detail);
            return;
        }
        // A DOWN page goes out BEFORE the state is saved: a failed post leaves the old state, so the next probe
        // reaches the same transition and posts again, instead of the page being lost for good.
        if (alert && !(await postAlert(env, alert, base, state, prev, now, detail))) return;
        if (write) await kv.put(UPTIME_KEY, JSON.stringify(state));
    } catch (err) {
        console.error(`uptime: probe bookkeeping failed: ${(err as Error)?.name ?? 'error'}`);
    }
}
