// Disposable observation Worker. It has no application data or mutation route.
// "approved" describes only the marker pair, never a real authorization decision.
export default {
    async fetch(request, env) {
        if (!env.RUN || request.method !== 'GET' || new URL(request.url).pathname !== '/probe'
            || request.headers.get('X-Rehearsal') !== env.RUN) {
            return new Response(null, { status: 404 });
        }
        const headers = { 'Cache-Control': 'no-store' };
        try {
            const [marker, object] = await Promise.all([
                env.KV.get('generation'), env.LOG.get('generation'),
            ]);
            const value = object ? await object.text() : null;
            const clean = v => ['v1', 'v2', null].includes(v) ? v : 'unexpected';
            return Response.json({
                colo: request.cf?.colo, marker: clean(marker), object: clean(value),
                approved: marker === 'v2' && value === 'v2',
            }, { headers });
        } catch {
            return Response.json({ approved: false }, { status: 503, headers });
        }
    },
};
