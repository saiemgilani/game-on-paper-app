// This adapter joins the isolated Worker to the private service. Never register
// the router on a public listener. Only the service process receives pools.
import { timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { sessionBinding, billingBinding } from './private-store.mjs';

const operations = 'https://store.invalid/execute';
const origin = 'http://trial.invalid';
const failure = status => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

function validate(config) {
    const { accountKey, billingKey, expires } = config;
    if (![accountKey, billingKey].every(k => typeof k === 'string' && /^[a-f0-9]{64}$/.test(k)) ||
        accountKey === billingKey || !Number.isSafeInteger(expires) ||
        expires <= Date.now() || expires > Date.now() + 3600000) {
        throw new Error('Short-lived independent credentials required');
    }
}

// The Worker can send only a fixed POST through a supplied service binding.
// Decline redirects and keep the original timeout and cancellation signal.
export function privateBindings(service, config) {
    validate(config);
    if (typeof service?.fetch !== 'function') throw new Error('Private service required');
    function client(path, key) {
        return {
            async fetch(url, options) {
                if (url !== operations || options?.method !== 'POST' || typeof options.body !== 'string' ||
                    options.body.length > 32768 || Date.now() >= config.expires) return failure(503);
                const response = await service.fetch(origin + path, {
                    method: 'POST', body: options.body, redirect: 'manual', signal: options.signal,
                    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
                });
                if (response.status !== 200 || !response.headers.get('Cache-Control')?.split(',').some(v => v.trim().toLowerCase() === 'no-store')) {
                    await response.body?.cancel();
                    return failure(503);
                }
                return response;
            },
        };
    }
    return {
        ACCOUNTS: client('/v1/account', config.accountKey),
        PURCHASES: client('/v1/billing', config.billingKey),
    };
}

export function privateRouter(pools, run, config) {
    validate(config);
    const routes = new Map([
        [origin + '/v1/account', [config.accountKey, sessionBinding(pools.account, run, config.enrollment)]],
        [origin + '/v1/billing', [config.billingKey, billingBinding(pools.billing, run)]],
    ]);
    return async request => {
        const route = routes.get(request.url);
        if (!route || request.method !== 'POST') return failure(404);
        const [key, execute] = route;
        const presented = request.headers.get('Authorization');
        if (Date.now() >= config.expires || !/^Bearer [a-f0-9]{64}$/.test(presented ?? '') ||
            !timingSafeEqual(Buffer.from(presented.slice(7)), Buffer.from(key))) return failure(403);
        if (request.headers.get('Content-Type') !== 'application/json') return failure(415);
        try {
            const body = await boundedBody(request);
            if (Date.now() >= config.expires) return failure(403);
            const response = await execute(new Request(operations, { method: 'POST', body }));
            if (Date.now() >= config.expires) return failure(503);
            return response;
        } catch {
            return failure(400);
        }
    };
}

async function boundedBody(request) {
    const body = new Uint8Array(32768);
    let offset = 0;
    for await (const chunk of request.body) {
        if (chunk.byteLength > body.length - offset) throw new RangeError('Oversized');
        body.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return body.subarray(0, offset);
}
