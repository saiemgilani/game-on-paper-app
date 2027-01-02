// Standalone staging entrypoint. No scheduled events or production bindings.
import { POST as profilePost } from '../../astro/src/pages/account/profile';
import { POST as logoutPost } from '../../astro/src/pages/pro/logout';
import { proSession, readSignInForm, signOutEverywhere } from '../../astro/src/resources/pro';
import { activeStoredEntitlement } from '../../astro/src/utils/pro';
import { mergeViews, parseAccount, subscriptionView } from '../../astro/src/utils/account';
import { applySubscriptions, planByKey, subscriptionState, verifyStripeSignature } from '../../astro/src/utils/billing';
import { account, observe, sync, sessionAccount } from './database.mjs';
import { claimExport, readLegacy, writeAccount } from './legacy.mjs';

const fixture = /^fixture-[0-9a-f]{32}$/;
const respond = (status, data = {}) => Response.json(data, {
    status, headers: { 'Cache-Control': 'private, no-store' },
});

async function subscription(request, env, independent) {
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > 16384 || !await verifyStripeSignature(bytes,
        request.headers.get('Stripe-Signature'), env.SIGNING)) return respond(400);
    const event = JSON.parse(new TextDecoder().decode(bytes));
    if (independent) {
        // Full synthetic observations use a separate signed event type. No client
        // supplied entitlement or customer data enters the account request path.
        if (event?.type !== 'fixture.grant' || event.livemode !== false
            || typeof event.actor !== 'string' || !fixture.test(event.actor)
            || event.run !== env.RUN || !event.grant
            || (!event.grant.canceled && event.payment !== 'paid')) return respond(400);
        return respond(await observe(env, event.actor, event.grant));
    }
    const sub = event?.data?.object;
    const actor = sub?.metadata?.fixture;
    const item = sub?.items?.data?.[0];
    if (typeof actor !== 'string' || !fixture.test(actor) || !/^evt_fixture_[0-9a-f]{32}$/.test(event.id)
        || !Number.isSafeInteger(event.created) || event.created > Date.now() / 1000 + 5
        || event.type !== 'customer.subscription.updated'
        || event.livemode !== false || sub.livemode !== false
        || sub.id !== 'sub_' + actor.replace('-', '_')
        || sub.customer !== 'cus_' + actor.replace('-', '_')
        || sub.metadata.gop_email !== actor + '@example.invalid'
        || !['active', 'canceled'].includes(sub.status)
        || sub.items?.data?.length !== 1 || sub.items.has_more !== false
        || !planByKey(item?.price?.lookup_key) || item.price.livemode !== false
        || !Number.isSafeInteger(item.current_period_end)
        || !['paid', 'open'].includes(sub.latest_invoice?.status)) return respond(400);

    const prior = await account(env, actor, 'read');
    if (prior.status !== 200) return respond(prior.status);
    // A single synthetic contract cannot also keep a prior product as an add-on.
    // Only a paid, current snapshot may replace a different product.
    const state = subscriptionState(sub);
    const switching = prior.entitlement && prior.entitlement.tier !== state.plan?.tier;
    if (switching && sub.status === 'active' &&
        (sub.latest_invoice.status !== 'paid' || item.current_period_end <= Date.now() / 1000)) {
        return respond(409);
    }
    const change = applySubscriptions(switching && sub.status === 'active' ? null : prior.entitlement,
        [state]);
    const result = await sync(env, actor, {
        event: event.id, issued: event.created, ended: sub.status === 'canceled',
        version: prior.version,
        entitlement: change.changed ? change.row : prior.entitlement,
        views: mergeViews(prior.views, { [sub.id]: subscriptionView(sub, event.created * 1000) }),
    });
    return respond(result.status, result);
}

// The private fixture never forwards an arbitrary profile mutation. Only the
// canonical sign-out form reaches the account handler, after durable withdrawal.
async function profileSignout(request, session, result) {
    if (result === 'replayed') {
        // A lost acknowledgement is not fresh proof of sign-in. Invalidate
        // the old session locally and clear this browser without renewing it.
        await signOutEverywhere(session.email);
        return logoutPost({ request });
    }
    if (result !== 'ended') return respond(503);
    const form = new Request(request.url, {
        method: 'POST', body: new URLSearchParams({ action: 'signout-all' }),
        headers: { Cookie: request.headers.get('Cookie'), Origin: 'https://fixture.invalid' },
    });
    return profilePost({ request: form, locals: { flagOverrides: { pro: true } } });
}

async function handle(request, env) {
    const url = new URL(request.url);
    if (url.origin !== 'https://fixture.invalid' || env.STAGE !== 'synthetic' ||
        !['legacy', 'neon', 'private-read', 'private-pg', 'private-session'].includes(env.STORE) || url.search) return respond(404);
    const route = request.method + ' ' + url.pathname;
    if (env.STORE === 'private-session' && route === 'POST /grant') return subscription(request, env, true);
    if (['neon', 'private-pg'].includes(env.STORE) && ['POST /grant', 'POST /subscription'].includes(route)) {
        return subscription(request, env, route === 'POST /grant');
    }
    // A fresh rollback target must remain unavailable until the last parity check.
    if (env.STORE === 'legacy' && await env.SESSION.get('fixture:frozen')) return respond(503);
    if (env.STORE === 'legacy' && env.RETURN_RUN &&
        await env.SESSION.get('fixture:returned') !== env.RETURN_RUN) return respond(503);
    const session = await proSession(request.headers.get('Cookie'), env.COOKIE);
    const email = session?.email;
    const actor = email?.split('@')[0];
    if (!actor || !fixture.test(actor) || email !== actor + '@example.invalid') return respond(401);

    if (env.STORE === 'private-session') return sessionRoute(request, env, session, route);

    // A private fixture is bound to exactly one account. Recheck the
    // signed session and its revocation above on every read.
    if (env.STORE === 'private-read') {
        const withdraw = route === 'POST /withdraw';
        const profile = route === 'POST /account/profile';
        const logout = route === 'POST /pro/logout';
        if (route !== 'GET /access' && !withdraw && !profile && !logout) return respond(404);
        if (actor !== env.PRIVATE_ACTOR) return respond(403);
        if (typeof env.PRIVATE_KEY !== 'string' || !/^[a-f0-9]{64}$/.test(env.PRIVATE_KEY)) return respond(503);
        if (withdraw || profile || logout) {
            if (request.headers.get('Origin') !== url.origin) return respond(403);
            if (logout) return logoutPost({ request });
            if (profile) {
                const form = await readSignInForm(request);
                if (!form || form === 'too-large' || [...form].length !== 1 ||
                    form.get('action') !== 'signout-all') return respond(403);
            } else if (request.headers.get('X-Confirm') !== 'withdraw' ||
                (request.body && request.headers.get('content-length') !== '0')) return respond(403);
            const key = env.PRIVATE_WITHDRAW_KEY;
            if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || key === env.PRIVATE_KEY) return respond(503);
            const endpoint = profile ? '/v1/gop/signout' : '/v1/gop/withdraw';
            const response = await env.PRIVATE_WITHDRAW.fetch('https://private.invalid' + endpoint, {
                method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(3000),
                headers: { Authorization: 'Bearer ' + key, 'x-trial-actor': actor,
                    'x-trial-run': env.RUN, 'x-trial-issued': String(session.issuedS) },
            });
            if (response.status !== 200) return respond(503);
            if (profile) return profileSignout(request, session, (await response.json()).result);
            return respond(200);
        }
        const deadline = AbortSignal.timeout(3000);
        const read = () => env.PRIVATE_ACCESS.fetch('https://private.invalid/v1/gop/access', {
            headers: { Authorization: 'Bearer ' + env.PRIVATE_KEY,
                'x-trial-actor': actor, 'x-trial-run': env.RUN,
                'x-trial-issued': String(session.issuedS) }, redirect: 'manual',
            signal: deadline,
        });
        const res = await read();
        if (res.status !== 200) return respond(res.status === 404 ? 404 : 503);
        const { tier } = await res.json();
        if (![null, 'plus', 'pro', 'analyst', 'program', 'agency'].includes(tier)) return respond(503);
        // Another Worker may still have the old KV value. Recheck the
        // shared lease and tier after processing the pending response.
        const confirmed = await read();
        if (confirmed.status !== 200 || (await confirmed.json()).tier !== tier) return respond(503);
        // The service can stall across a sign-out. Check the same signed
        // cookie again after consuming the response, without request memoization.
        const current = await proSession(request.headers.get('Cookie'), env.COOKIE);
        if (!current || current.email !== email || current.issuedS !== session.issuedS ||
            current.since !== session.since) return respond(401);
        if (deadline.aborted) return respond(503);
        return respond(200, { tier });
    }

    if (env.STORE === 'legacy') {
        if (await env.SESSION.get('fixture:erased:' + actor)) return respond(404);
        if (route === 'GET /me') return respond(200, await readLegacy(email));
        if (route === 'POST /export') {
            if (!(await readLegacy(email)).access) return respond(403);
            const outcome = await claimExport(email);
            return respond(outcome === 'ok' ? 200 : outcome === 'over' ? 429 : 503);
        }
        if (route === 'PATCH /me') {
            await writeAccount(email, await namePatch(request));
            return respond(200);
        }
        return respond(404);
    }

    if (route === 'GET /me') {
        const row = await account(env, actor, 'read');
        if (row.status !== 200) return respond(row.status);
        return respond(200, { profile: parseAccount(row.profile), views: row.views,
            access: activeStoredEntitlement(row.entitlement), used: row.used });
    }
    if (route === 'PATCH /me') {
        return respond((await account(env, actor, 'rename', await namePatch(request))).status);
    }
    if (route === 'POST /export') return respond((await account(env, actor, 'export')).status);
    if (route === 'DELETE /me') return respond((await account(env, actor, 'erase')).status);
    return respond(404);
}

// Single-enrollment trial. There is no fallback to the batch or KV store.
async function sessionRoute(request, env, session, route) {
    const call = (op, payload) => sessionAccount(env, session, op, payload);
    if (route === 'GET /me') {
        const row = await call('read');
        if (row.status !== 200) return respond(row.status);
        const current = await proSession(request.headers.get('Cookie'), env.COOKIE);
        if (!current || current.email !== session.email || current.issuedS !== session.issuedS ||
            current.since !== session.since) return respond(401);
        // The first response might have stalled across sign-out, a grant
        // change or deletion. Return only the newly authorized snapshot.
        const latest = await call('read');
        if (latest.status !== 200) return respond(latest.status);
        return respond(200, { profile: parseAccount(latest.profile), views: latest.views,
            access: activeStoredEntitlement(latest.entitlement), used: latest.used });
    }
    if (request.headers.get('Origin') !== 'https://fixture.invalid') return respond(403);
    if (route === 'POST /account/profile') {
        const form = await readSignInForm(request);
        if (!form || form === 'too-large' || [...form].length !== 1 ||
            form.get('action') !== 'signout-all') return respond(403);
        const result = await call('signout');
        if (result.status !== 200) return respond(result.status);
        await signOutEverywhere(session.email);
        return logoutPost({ request });
    }
    if (route === 'POST /export') return respond((await call('export')).status);
    if (route === 'PATCH /me') return respond((await call('rename', await namePatch(request))).status);
    if (route === 'DELETE /me' && request.headers.get('X-Confirm') === 'erase') {
        return respond((await call('erase')).status);
    }
    return respond(404);
}

async function namePatch(request) {
    const body = await request.json();
    if (!body || Object.keys(body).length !== 1 || typeof body.name !== 'string'
        || !/^Synthetic [A-Z]{1,8}$/.test(body.name)) {
        throw new SyntaxError('Invalid fixture profile');
    }
    return parseAccount(body);
}

export default {
    async fetch(request, env) {
        try {
            return await handle(request, env);
        } catch (error) {
            // A failed store operation must never leak a driver error or fall back to stale KV.
            return respond(error instanceof SyntaxError ? 400 : 503);
        }
    },
};
