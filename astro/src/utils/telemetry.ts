// GOP telemetry (Astro side): per-request event collector + ingest emitter.
// FAIL-OPEN: nothing here may throw into a render path. PURE module — no
// astro:* imports (vitest runs it directly); config values are arguments.
// AsyncLocalStorage works in node dev and on Workers (nodejs_compat flag,
// already set in astro/wrangler.jsonc).
import { AsyncLocalStorage } from 'node:async_hooks';

export type GopEvent = {
  table: 'request_log' | 'upstream_log' | 'error_log' | 'client_event' | 'admin_audit' | 'game_meta' | 'signin_log' | 'customer_seen';
  row: Record<string, unknown>;
};

export type GopCollector = {
  game_id: string | null;
  render_outcome: 'ok' | 'degraded' | 'failed' | null;
  missing_datasets: string[] | null;
  cache_status: string | null;
  events: GopEvent[];
  /** the visitor this request serves, forwarded to the API by callerHeaders() */
  client?: { ip: string | null; ua: string; page: string };
  /** a Plus render (middleware.ts): its Data API reads go through resources/sdv.ts's per-isolate data copy */
  payloadMemo?: boolean;
};

export const gopStorage = new AsyncLocalStorage<GopCollector>();

export function createCollector(): GopCollector {
  return { game_id: null, render_outcome: null, missing_datasets: null, cache_status: null, events: [] };
}

/**
 * The visitor behind the current request, as headers for an API call. The API logs a
 * /process call when it finishes, while this Worker logs only after it responds: a
 * visitor who gives up on a slow page leaves no Worker row, only the API's, which would
 * otherwise carry nothing but the Worker's own address (2026-11-03: at p50 30s, 75-90%
 * of /process calls had no Worker row to attribute them).
 */
export function callerHeaders(): Record<string, string> {
  const c = gopStorage.getStore()?.client;
  if (!c) return {};
  const h: Record<string, string> = { 'X-GOP-Client-UA': c.ua.slice(0, 400), 'X-GOP-Page': c.page.slice(0, 300) };
  if (c.ip) h['X-GOP-Client-IP'] = c.ip;
  return h;
}

/**
 * Headers for every Worker call to the API (PYTHON_HTTP_URL): the visitor (callerHeaders) and
 * X-GOP-Origin, the GOP_ORIGIN_KEY secret. nginx answers 403 to a call without the key before
 * its rate limit runs, then limits per visitor (X-GOP-Client-Net below): any Cloudflare Worker reaches
 * the origin from the same address as this one, so without the key a stranger's Worker could
 * empty the one shared bucket (ClaudeCowork tools/gop-monitoring). Unset key: no header, as before.
 * nginx keys its per-visitor limit on X-GOP-Client-Net (rateKey), not the exact IP: one IPv6
 * visitor holds a whole /64 and could otherwise take a fresh bucket per address.
 */
export function apiHeaders(originKey: string | null | undefined): Record<string, string> {
  const h = callerHeaders();
  if (h['X-GOP-Client-IP']) h['X-GOP-Client-Net'] = rateKey(h['X-GOP-Client-IP']);
  if (originKey) h['X-GOP-Origin'] = originKey;
  return h;
}

/** The rate-limit key for a visitor address: the IPv4 address itself, or the /64 of an IPv6 one. */
export function rateKey(ip: string): string {
  if (!ip.includes(':')) return ip;
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1); // ::ffff:1.2.3.4 is an IPv4 visitor
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  if (full.length !== 8 || !full.every((x) => /^[0-9a-f]{1,4}$/i.test(x))) return ip;
  return full.slice(0, 4).map((x) => parseInt(x, 16).toString(16)).join(':') + '::/64';
}

/** A visitor address coarse enough to keep in a log about a person (gop.signin_log): the /24 of an IPv4 address,
 * the /48 of an IPv6 one (a /64 is one household, as a whole IPv4 address is). null for anything else. */
export function coarseIp(ip: string | null | undefined): string | null {
  const k = ip ? rateKey(ip) : '';
  if (k.endsWith('::/64')) return `${k.split(':').slice(0, 3).join(':')}::/48`;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(k) ? k.replace(/\.\d+$/, '.0/24') : null;
}

export function classifyTarget(url: string, pythonBase?: string, summaryBase?: string): string {
  if (!url) return 'other';
  // first: the relayed ESPN URL rides in its query string and would match the ESPN targets below
  if (url.includes('/espn/proxy')) return 'espn_relay';
  if (url.includes('cdn.espn.com') && url.includes('playbyplay')) return 'espn_pbp';
  if (url.includes('espn.com') && url.includes('scoreboard')) return 'espn_scoreboard';
  if (url.includes('sports.core.api.espn.com')) return 'espn_team';
  if (url.includes('espn.com') && url.includes('/teams/') && url.includes('schedule')) return 'espn_team_schedule';
  if (url.includes('espn.com')) return 'espn_schedule';
  if (pythonBase && url.startsWith(pythonBase)) return 'flask_process';
  if (/\/cfb\/\d+\/process\b/.test(url)) return 'flask_process';
  if (summaryBase && url.startsWith(summaryBase)) return 'summary';
  // The SDV data API wraps Postgres on the sdv-data droplet, so this bucket is
  // also our view of the load the site puts on that database.
  if (url.includes('data.sportsdataverse.org')) return 'sdv_api';
  return 'other';
}

/** origin: GOP_ORIGIN_KEY (apiHeaders); ingest has its own nginx bucket, so no visitor headers */
export type IngestConfig = { url: string; key: string; origin?: string | null };

// python/gop_routes.py ingest reads at most this many events per POST
export const INGEST_BATCH = 200;

export async function sendToIngest(events: GopEvent[], cfg: IngestConfig): Promise<void> {
  if (!events.length || !cfg.url || !cfg.key) return;
  for (let i = 0; i < events.length; i += INGEST_BATCH) {
    const batch = events.slice(i, i + INGEST_BATCH);
    try {
      const r = await fetch(cfg.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-GOP-Key': cfg.key, ...(cfg.origin ? { 'X-GOP-Origin': cfg.origin } : {}) },
        body: JSON.stringify({ events: batch }),
        signal: AbortSignal.timeout(3000),
      });
      // a 403 here is most likely a GOP_ORIGIN_KEY that nginx does not hold (ClaudeCowork tools/gop-monitoring)
      if (!r.ok) console.warn(`[gop ingest] ${r.status}: ${batch.length} events dropped`);
    } catch {
      /* fail-open: telemetry loss is acceptable, page impact is not */
    }
  }
}

// Audit trail for privileged admin POSTs (purge, preview toggle, link mint).
// Rides the request's collector, so it ships with the middleware's normal
// ingest batch; a request outside the collector (dev) is silently dropped,
// matching the rest of telemetry's fail-open posture.
export function auditAdmin(locals: { adminActor?: string }, action: string, detail: string, ok: boolean): void {
    const c = gopStorage.getStore();
    if (!c) return;
    // the actor is vetted by the middleware at auth time -- never parsed from
    // a raw header here, which a cookie-authed caller could forge
    c.events.push({ table: 'admin_audit', row: {
        actor: locals.adminActor ?? 'admin-cookie', action, detail: detail.slice(0, 500), ok,
    } });
}

// retry: a second attempt after a timed-out first (espn.ts requestESPN); its row's target carries `_retry`. Count recovered
// stalls as the ok `_retry` rows. A base-target timeout row is not only a stall: a caller-deadline timeout and a timeout
// inside the status retries get no `_retry` row and did reach the user.
export type TimedFetchExtra = { game_id?: string | null; pythonBase?: string; summaryBase?: string; retry?: boolean };

export async function wrappedFetch(url: string, init?: RequestInit, extra?: TimedFetchExtra): Promise<Response> {
    const start = Date.now();
    const resp = await timedFetch(url, init, extra)
    console.info(`[request] ${init?.method || "GET"} ${url} - time: ${Date.now() - start} ms`)
    return resp;
}

export async function timedFetch(url: string, init?: RequestInit, extra: TimedFetchExtra = {}): Promise<Response> {
  const c = gopStorage.getStore();
  const t0 = Date.now();
  const gameId = extra.game_id ?? (url.match(/gameId(?:=|%3D)(\d+)/i) || [])[1] ?? (url.match(/\/cfb\/(\d+)\/process\b/) || [])[1] ?? null;
  const target = () => classifyTarget(url, extra.pythonBase, extra.summaryBase) + (extra.retry ? '_retry' : '');
  try {
    const resp = await fetch(url, init);
    c?.events.push({ table: 'upstream_log', row: {
      service: 'astro', target: target(), status: resp.status,
      duration_ms: Date.now() - t0, ok: resp.ok, game_id: gameId, error: null } });
    return resp;
  } catch (err) {
    c?.events.push({ table: 'upstream_log', row: {
      service: 'astro', target: target(), status: null,
      duration_ms: Date.now() - t0, ok: false, game_id: gameId,
      error: String((err as Error)?.message ?? err).slice(0, 500) } });
    throw err;
  }
}

export type ClientEventBody = { type?: string; name?: unknown; value?: unknown; path?: unknown; game_id?: unknown };

/** The feature and funnel events, each a gop.client_event row. The browser sends seven (utils/track.ts, also a
 * Plausible custom event of the same name; test/telemetry.test.ts keeps the senders in step); 'Sign In' and
 * 'Flag Preview Opened' are counted on the server (featureEvent), where a redirect or a rewrite happens. */
export const FEATURE_EVENTS = ['Paywall Seen', 'Checkout Started', 'Sign In', 'Plus Export', 'Leaderboard Filter',
  'Flag Preview Opened', 'Share Card', 'Feedback Sent', 'Chart Embed'] as const;
export type FeatureEvent = (typeof FEATURE_EVENTS)[number];
/** Counted by the server alone: /api/client-log refuses them, so a browser cannot add to the sign-in count. */
export const SERVER_FEATURE_EVENTS: readonly unknown[] = ['Sign In', 'Flag Preview Opened'] satisfies FeatureEvent[];

// Who did it is the plan alone: no address, ip or user agent. The plan is its own column (tier,
// python/sql/2026-12-11_client_event_tier.sql) and stays in type too ('feature:plus'), so readers of that form work.
function featureRow(name: FeatureEvent, tier: string, path: string, gameId: string | null): GopEvent {
  return { table: 'client_event', row: { type: `feature:${tier}`, tier, name, value: null, path: path.slice(0, 300), game_id: gameId, ua: null, ip: null } };
}

/** A feature event counted on the server. Rides the request's collector like auditAdmin: outside one, dropped;
 * a request that is not a reader's (isJobRequest) is not counted. */
export function featureEvent(name: FeatureEvent, tier: string | undefined, path: string, headers: Headers): void {
  if (isJobRequest(headers.get('cookie'), headers.get('user-agent') ?? '')) return;
  gopStorage.getStore()?.events.push(featureRow(name, tier ?? 'free', path, null));
}

/** Not a reader: the evidence job and the journey (scripts/flag-evidence.mjs, scripts/journey-check.mjs send the
 * skip rule's cookie on every request), or a crawler by its own user agent (a teaser page is there to be crawled,
 * and a crawler that runs scripts would count as a paywall view). */
export const isJobRequest = (cookieHeader: string | null, ua = ''): boolean =>
  /(?:^|;\s*)gop_evidence=/.test(cookieHeader ?? '') || /bot|crawl|spider|slurp|lighthouse|headless/i.test(ua);

/** `tier` is the viewer's plan for a feature event ('free' without one): pages/api/client-log.ts reads it from the session. */
export function validateClientEvent(body: ClientEventBody, ua: string, ip: string | null, tier = 'free'): GopEvent | null {
  if (body?.type !== 'js_error' && body?.type !== 'web_vital' && body?.type !== 'feature') return null;
  // Match the first-party sender in Scripts.astro. Do not store a query,
  // fragment or absolute URL supplied in place of a page pathname.
  const gameId = typeof body.game_id === 'string' && /^\d{1,20}$/.test(body.game_id)
    ? body.game_id : Number.isSafeInteger(body.game_id) && Number(body.game_id) > 0 ? String(body.game_id) : null;
  const raw = typeof body.path === 'string' ? body.path.split(/[?#]/, 1)[0] : '';
  const path = raw.startsWith('/') && !raw.startsWith('//') && !/[\\\p{Cc}]/u.test(raw) ? raw.slice(0, 300) : '';
  if (body.type === 'feature') {
    if (!(FEATURE_EVENTS as readonly unknown[]).includes(body.name) || SERVER_FEATURE_EVENTS.includes(body.name)) return null;
    return featureRow(body.name as FeatureEvent, tier, path, gameId);
  }
  if (body.type === 'js_error') {
    return { table: 'error_log', row: {
      service: 'client', level: 'error', message: String(body.name ?? '').slice(0, 500),
      stack: String(body.value ?? '').slice(0, 4000), path, game_id: gameId, context: null } };
  }
  // The browser posts numbers. Coercing a missing value to zero would
  // make a broken capture look like a perfectly stable visit.
  const { name, value } = body;
  if (name !== 'CLS' && name !== 'LCP' && name !== 'INP') return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (name === 'LCP' && value === 0)) return null;
  return { table: 'client_event', row: {
    type: body.type, name, value, path, game_id: gameId,
    ua: ua.slice(0, 400), ip } };
}

const IP_RE = /^(?:\d{1,3}(?:\.\d{1,3}){3}|[0-9a-fA-F:]{2,45})$/;
function validIp(v: string | null): string | null {
  return v && IP_RE.test(v) ? v : null;
}

export function clientIp(headers: Headers, fallback?: string | null): string | null {
  return validIp(headers.get('cf-connecting-ip')) || validIp(headers.get('x-real-ip')) || validIp(fallback ?? null);
}
