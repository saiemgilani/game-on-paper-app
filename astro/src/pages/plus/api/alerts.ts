import type { APIRoute } from 'astro';
import { getSecret } from 'astro:env/server';
import { env } from 'cloudflare:workers';
import { readAlerts, writeAlerts } from '../../../resources/followAlerts';
import { FLAGS, isFeatureEnabled } from '../../../utils/features';
import { alertsLive, followSendingOn, MAX_ALERT_FOLLOWS, parseFollow, withDevice, withFollow, withoutDevice, type AlertDoc } from '../../../utils/followAlerts';
import { plusOk, plusRefused, plusRequired, readPlusWrite } from '../../../utils/plusApi';
import { hmacHex } from '../../../utils/preview';
import { timingSafeEqual } from '../../../utils/adminSession';
import { keysMatchCached, parseSubscription, pushKeys, pushSendingOn, subscriptionId, uaKeyUsable } from '../../../utils/webPush';

export const prerender = false;

// 'follow-alerts' (ACC-2026-0612): a subscriber's followed teams and players, and the browsers their alerts go to.
//   GET                                                    -> {ok, revision, follows, devices, key, sending}
//   POST {edit: <one of the following>} with X-Alerts-Revision from GET.
//   A pre-revision server cannot dispatch this envelope on rollback.
//        {action: 'follow', league, kind, id, name, on}    one follow; an empty `on` removes it
//        {action: 'device', subscription}                  this browser gets the alerts too
//        {action: 'remove-device', endpoint}               and no longer
// Every POST answers with the stored record, as GET does. `devices` are ids (a hash of the endpoint): the endpoint itself is
// a secret of that browser's and never leaves here. `key` is null while the server has no key pair to push with.
const MAX_BODY = 4096;

const allowed = (locals: App.Locals) => alertsLive((f) => isFeatureEnabled(f, locals));

// Bind edits to the account read by this control. A fresh nonce on every GET
// avoids a stable browser-visible account identifier. Plus is checked separately.
async function revisionFor(email: string, secret: string, nonce: string = crypto.randomUUID()) {
    const signature = await hmacHex(secret, `gop-follow-alerts:v1:${nonce}:${email}`);
    return `${nonce}.${signature}`;
}

async function answer(doc: AlertDoc, revision: string): Promise<Response> {
    const publicKey = getSecret('VAPID_PUBLIC_KEY');
    const keys = pushKeys(publicKey, getSecret('VAPID_PRIVATE_KEY'));
    const usable = keys !== null && await keysMatchCached(keys);
    const e = env as unknown as Parameters<typeof followSendingOn>[1] & Parameters<typeof pushSendingOn>[1];
    return plusOk({
        revision, follows: doc.follows, devices: await Promise.all(doc.devices.map((d) => subscriptionId(d.endpoint))),
        key: usable ? publicKey : null, sending: usable && followSendingOn(FLAGS, e, pushSendingOn(FLAGS, e)),
    });
}

export const GET: APIRoute = async ({ locals }) => {
    if (!locals.plus) return plusRequired();
    if (!allowed(locals)) return plusRefused(404, 'not found');
    const secret = getSecret('PRO_COOKIE_SECRET');
    if (!secret) return plusRefused(503, 'alerts unavailable');
    const { email } = locals.plus;
    return answer(await readAlerts(email), await revisionFor(email, secret));
};

export const POST: APIRoute = async ({ request, locals }) => {
    if (!locals.plus) return plusRequired();
    if (!allowed(locals)) return plusRefused(404, 'not found');
    const read = await readPlusWrite(request, MAX_BODY);
    if ('refused' in read) return read.refused;
    const { email } = locals.plus;
    const revision = request.headers.get('X-Alerts-Revision') ?? '';
    const secret = getSecret('PRO_COOKIE_SECRET');
    if (!secret || !/^[0-9a-f-]{36}\.[0-9a-f]{64}$/.test(revision) ||
        !await timingSafeEqual(revision, await revisionFor(email, secret, revision.slice(0, 36)))) {
        return plusRefused(412, 'reload alerts');
    }
    const edit = (read.body as { edit?: unknown } | null)?.edit;
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) return plusRefused(400, 'invalid edit');
    const body = edit as Record<string, unknown>;
    let change: (doc: AlertDoc) => AlertDoc | null;
    if (body.action === 'follow') {
        const follow = parseFollow(body);
        if (!follow) return plusRefused(400, 'not something to follow');
        change = (doc) => withFollow(doc, follow);
    } else if (body.action === 'device') {
        const sub = parseSubscription(body.subscription);
        if (!sub || !(await uaKeyUsable(sub.p256dh))) return plusRefused(400, 'not a push subscription');
        change = (doc) => withDevice(doc, sub);
    } else if (body.action === 'remove-device' && typeof body.endpoint === 'string') {
        const { endpoint } = body;
        change = (doc) => withoutDevice(doc, endpoint);
    } else return plusRefused(400, 'unknown action');
    try {
        const doc = change(await readAlerts(email));
        if (!doc) return plusRefused(409, `You can follow up to ${MAX_ALERT_FOLLOWS} teams and players. Remove one on your Plus page first.`);
        await writeAlerts(email, doc);
        return await answer(doc, revision);
    } catch (e) {
        // KV takes one write a second to a key: a burst of changes gets a retryable answer
        console.error(`plus alerts write: ${e}`);
        return plusRefused(503, 'try again');
    }
};
