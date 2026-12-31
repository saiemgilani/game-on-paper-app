import { isSimulated } from '../../utils/viewAs';
import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { clientIp, isJobRequest, sendToIngest, validateClientEvent } from '../../utils/telemetry';
import { capRequest } from '../../utils/feedback';
import { PRO_COOKIE, customerKey } from '../../utils/pro';
import { proSessionEmail, readStoredEntitlement } from '../../resources/pro';

export const prerender = false;

// Per-isolate token bucket: 60 events/min/ip. Imperfect on Workers (memory is
// per-isolate) — acceptable; the whole path is fail-open.
const buckets = new Map<string, { n: number; t0: number }>();

export const POST: APIRoute = async (context) => {
  try {
    if (buckets.size > 10000) buckets.clear();
    const ip = clientIp(context.request.headers, safeAddr(context)) ?? 'unknown';
    const now = Date.now();
    const b = buckets.get(ip) ?? { n: 0, t0: now };
    if (now - b.t0 > 60000) { b.n = 0; b.t0 = now; }
    b.n++;
    buckets.set(ip, b);
    if (b.n > 60) return json({ ok: false }, 429);

    // one event: the server keeps at most a 4,000-character stack (utils/telemetry.ts), and the sender
    // (components/Scripts.astro) already cuts it to 2,000; 16 KB leaves room to spare
    const capped = await capRequest(context.request, 16 * 1024).catch(() => undefined); // undefined: the upload broke off
    if (capped === null) return json({ ok: false }, 413);
    const body = await capped?.json().catch(() => null);
    const cookie = context.request.headers.get('cookie');
    // a preview view (utils/viewAs.ts) is not the subscriber this browser is signed in as
    const session = isSimulated(context.locals) ? null : cookie;
    const isFeature = typeof body === 'object' && body !== null && 'type' in body && body.type === 'feature';
    // the browser's own notice that a chart was resized twice in a frame; it draws again on the next one, and nothing broke
    if (typeof body === 'object' && body !== null && 'name' in body && String(body.name).startsWith('ResizeObserver loop')) return json({ ok: true }, 200);
    // the evidence job's loads and a crawler's are not a reader's
    if (isFeature && isJobRequest(cookie, context.request.headers.get('user-agent') ?? '')) return json({ ok: true }, 200);
    const event = validateClientEvent(body ?? {}, context.request.headers.get('user-agent') ?? '',
      ip === 'unknown' ? null : ip, isFeature ? await viewerTier(session) : undefined);
    if (!event) return json({ ok: false }, 400);
    // a signed-in customer's script error carries their key (never the address), for /admin's Customers tab
    if (event.table === 'error_log' && session?.includes('gop_pro=')) {
      const email = await proSessionEmail(session, getSecret('PRO_COOKIE_SECRET'));
      if (email) event.row.context = JSON.stringify({ who: await customerKey(email) });
    }

    const key = getSecret('GOP_INGEST_KEY') ?? '';
    const pythonBase = getSecret('PYTHON_HTTP_URL') || 'http://python:5000';
    const p = sendToIngest([event], { url: `${pythonBase}/gop/ingest`, key, origin: getSecret('GOP_ORIGIN_KEY') });
    (context.locals as any)?.cfContext?.waitUntil?.(p);
    return json({ ok: true }, 200);
  } catch {
    return json({ ok: true }, 200); // fail-open even here
  }
};

// The plan a feature event is counted under: the signed-in customer's live tier, else 'free' (no session, no live
// entitlement, or a lookup that failed). The address is read to find the plan and goes no further.
async function viewerTier(cookie: string | null): Promise<string> {
  if (!cookie?.includes(`${PRO_COOKIE}=`)) return 'free';
  try {
    const email = await proSessionEmail(cookie, getSecret('PRO_COOKIE_SECRET'));
    return (email && (await readStoredEntitlement(email))?.tier) || 'free';
  } catch { return 'free'; }
}

function json(obj: unknown, status: number) {
  return new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
}

function safeAddr(context: any): string | null {
  try { return context.clientAddress ?? null; } catch { return null; }
}
