// Internal service bindings only. No public handler or generic SQL transport.
// Each binding captures one run and one least-privilege pool on the private host.
const expected = /^fixture-[a-f0-9]{32}$/;
const invalid = () => new Response(null, { status: 400 });
const unavailable = () => new Response(null, { status: 503 });
const object = value => value && typeof value === 'object' && !Array.isArray(value);

function service(run, execute) {
    if (typeof run !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(run)) {
        throw new Error('Synthetic run required');
    }
    return async request => {
        if (request.url !== 'https://store.invalid/execute' || request.method !== 'POST') return invalid();
        try {
            const raw = await request.text();
            if (raw.length > 32768) return invalid();
            const body = JSON.parse(raw);
            if (body?.run !== run || !Array.isArray(body.args)) return invalid();
            const result = await execute(body.args);
            if (!result) return invalid();
            return Response.json(result.rows[0].result, { headers: { 'Cache-Control': 'no-store' } });
        } catch {
            return unavailable();
        }
    };
}

export function accountBinding(pool, run) {
    return service(run, args => {
        const [actor, action, payload] = args;
        if (args.length !== 3 || typeof actor !== 'string' || !expected.test(actor) ||
            !['read', 'rename', 'export', 'erase'].includes(action) || !object(payload)) return;
        return pool.query('select gop_stage.request($1,$2,$3,$4::jsonb) as result',
            [run, actor, action, JSON.stringify(payload)]);
    });
}

// Only the private host receives the enrollment ID. The trusted Worker
// supplies the mint time from a verified cookie, never a request field.
export function sessionBinding(pool, run, enrollment) {
    if (typeof enrollment !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(enrollment)) {
        throw new Error('Private enrollment required');
    }
    return service(run, args => {
        const [actor, action, payload, issued] = args;
        if (args.length !== 4 || typeof actor !== 'string' || !expected.test(actor) ||
            !['read', 'rename', 'export', 'erase', 'signout'].includes(action) || !object(payload) ||
            !Number.isSafeInteger(issued) || issued <= 0) return;
        return pool.query('select gop_stage.session_request($1,$2,$3,$4,$5,$6::jsonb) as result',
            [run, actor, enrollment, issued, action, JSON.stringify(payload)]);
    });
}

export function billingBinding(pool, run) {
    return service(run, args => {
        const [op, target, independent, payload] = args;
        if (op === 'dispatch' && args.length === 2 &&
            (target === null || (typeof target === 'string' && /^[1-9]\d{0,18}$/.test(target)))) {
            return pool.query('select gop_stage.dispatch($1,$2) as result', [run, target]);
        }
        if (op !== 'enqueue' || args.length !== 4 || typeof target !== 'string' ||
            !expected.test(target) || typeof independent !== 'boolean' || !object(payload)) return;
        return pool.query('select gop_stage.enqueue($1,$2,$3,$4::jsonb) as result',
            [run, target, independent, JSON.stringify(payload)]);
    });
}
