// The API's uptime probe, run by the cron every 5 minutes (src/worker.ts): GET PYTHON_HTTP_URL/healthcheck and post
// to Discord when the API goes down (two failed probes in a row, so one slow answer is not a page) and when it comes
// back. The webhook lives only in the DISCORD_ALERT_WEBHOOK_URL secret and is never logged; unset, the probe only logs.
// State is one GOP_ADMIN key, written only while failing or on a change.
// ponytail: probes the API only. The site itself needs a probe from outside this Worker (a dead Worker runs no cron).
import { webhookUrl } from '../utils/feedback';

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
    if (fails >= FAILS_TO_ALERT) return { state: { down: true, fails, since: now }, alert: 'down', write: true };
    return { state: { down: false, fails }, alert: null, write: true };
}

export async function runUptimeProbe(env: Env): Promise<void> {
    const base = (env as any).PYTHON_HTTP_URL as string | undefined;
    const kv = (env as any).GOP_ADMIN as KVNamespace | undefined;
    if (!base || !kv) return;
    let ok = false;
    let detail = '';
    try {
        const res = await fetch(`${base}/healthcheck`, { signal: AbortSignal.timeout(10_000), headers: { 'User-Agent': 'gop-uptime-probe' } });
        ok = res.ok;
        detail = `HTTP ${res.status}`;
    } catch (err) {
        detail = (err as Error)?.name === 'TimeoutError' ? 'timed out after 10s' : 'request failed';
    }
    try {
        const now = Date.now();
        const prev = await kv.get<UptimeState>(UPTIME_KEY, 'json');
        const { state, alert, write } = nextUptime(prev, ok, now);
        if (write) await kv.put(UPTIME_KEY, JSON.stringify(state));
        if (!alert) return;
        const mins = prev?.since ? Math.round((now - prev.since) / 60_000) : null;
        const content = alert === 'down'
            ? `:red_circle: **${base} is DOWN**: /healthcheck failed ${state.fails} probes in a row (${detail}).`
            : `:green_circle: **${base} is back up**${mins !== null ? ` after ~${mins} min` : ''}.`;
        console.warn(`uptime: ${base} ${alert} (${detail})`);
        const hook = webhookUrl((env as any).DISCORD_ALERT_WEBHOOK_URL);
        if (!hook) return;
        const res = await fetch(hook, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
        });
        if (!res.ok) console.error(`uptime: the Discord alert post failed (HTTP ${res.status})`);
    } catch (err) {
        console.error(`uptime: probe bookkeeping failed: ${(err as Error)?.name ?? 'error'}`);
    }
}
