// Operator-side, synthetic Workers only. Never forward a request or return a
// cookie, member identifier, profile, scope, subscription or remaining quota.
import { isDeepStrictEqual } from 'node:util';

function plan(access) {
    if (access === null) return null;
    const { tier, expires, team, addons, plusExpires } = access;
    if (!['plus','pro','analyst','program','agency'].includes(tier) ||
        typeof expires !== 'string' || !(Date.parse(expires) > Date.now()) || !Array.isArray(addons) ||
        addons.some(a => !['portal','dossier'].includes(a)) ||
        (team !== undefined && typeof team !== 'string') ||
        (plusExpires !== undefined && (typeof plusExpires !== 'string' || !(Date.parse(plusExpires) > Date.now())))) {
        throw new Error('Invalid synthetic access');
    }
    return { tier, expires: Date.parse(expires), team, addons: [...addons].sort(),
        fallback: plusExpires === undefined ? null : Date.parse(plusExpires) };
}

async function observe(worker, token, signal) {
    signal.throwIfAborted();
    const response = await worker.dispatchFetch('https://fixture.invalid/me', {
        method: 'GET', headers: { Cookie: 'gop_pro=' + token }, redirect: 'manual', signal,
    });
    if (!/\bno-store\b/i.test(response.headers.get('cache-control') ?? '') ||
        ![200,401,404].includes(response.status)) {
        await response.body?.cancel();
        throw new Error('Observation unavailable');
    }
    const { used, access } = await response.json();
    if (response.status !== 200) return { status: response.status };
    if (!Number.isSafeInteger(used) || used < 0 || used > 100) throw new Error('Invalid counter');
    return { status: 200, plan: plan(access), used };
}

export async function compareDecision(legacy, candidate, token, stop) {
    try {
        if (legacy === candidate || !token || stop.aborted) return 'held';
        const day = new Date().toISOString().slice(0, 10);
        const signal = AbortSignal.any([stop, AbortSignal.timeout(3000)]);
        // Even a transport that ignores cancellation must not keep a
        // comparison pending or turn a stopped read into a later match.
        const canceled = new Promise(resolve => {
            signal.addEventListener('abort', () => resolve(null), { once: true });
        });
        const result = await Promise.race([
            Promise.all([legacy, candidate].map(w => observe(w, token, signal))), canceled,
        ]);
        if (!result) return 'held';
        const [a, b] = result;
        if (signal.aborted || day !== new Date().toISOString().slice(0, 10)) return 'held';
        if (a.status !== b.status) return 'identity';
        if (a.status !== 200) return 'denied';
        if (!isDeepStrictEqual(a.plan, b.plan)) return 'access';
        if (a.used !== b.used) return 'quota';
        return 'match';
    } catch {
        return 'held';
    }
}
