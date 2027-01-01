// Operator-only fixture snapshots. Never import this signing helper into the Worker.
import { createHash, createHmac } from 'node:crypto';

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
        return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])]));
    }
    return value;
}

export function reconciliationDelivery(subscription, observed, secret) {
    const now = Math.floor(Date.now() / 1000);
    const actor = subscription?.metadata?.fixture;
    const item = subscription?.items?.data?.[0];
    if (!/^fixture-[a-f0-9]{32}$/.test(actor) || typeof secret !== 'string' || secret.length < 40 ||
        !Number.isSafeInteger(observed) || observed <= 0 || observed > now ||
        subscription.livemode !== false || item?.price?.livemode !== false ||
        subscription.id !== 'sub_' + actor.replace('-', '_') ||
        subscription.customer !== 'cus_' + actor.replace('-', '_') ||
        subscription.metadata.gop_email !== actor + '@example.invalid' ||
        subscription.items.has_more !== false || subscription.items.data.length !== 1 ||
        !/^gop_(plus|analyst|pro)_(annual|monthly)$/.test(item.price.lookup_key) ||
        !['active', 'canceled'].includes(subscription.status) ||
        (subscription.status === 'active' && (subscription.latest_invoice?.status !== 'paid'
            || !Number.isSafeInteger(item.current_period_end) || item.current_period_end <= now))) {
        throw new Error('Invalid synthetic observation');
    }
    const event = { type: 'customer.subscription.updated', created: observed,
        livemode: false, data: { object: canonical(subscription) } };
    // A retry keeps its original identity, even when it needs a fresh transport signature.
    const id = createHash('sha256').update(JSON.stringify(event)).digest('hex').slice(0, 32);
    const body = JSON.stringify({ ...event, id: 'evt_fixture_' + id });
    const mac = createHmac('sha256', secret).update(now + '.' + body).digest('hex');
    return { body, headers: { 'Stripe-Signature': 't=' + now + ',v1=' + mac } };
}
