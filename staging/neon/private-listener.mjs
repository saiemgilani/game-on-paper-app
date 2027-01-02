// Trial host only. Terminate a private service tunnel on loopback. Start with
// a new run on every restart. This process holds no operator credentials.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { privateRouter } from './private-gateway.mjs';

const paths = ['/claim', '/report', '/v1/account', '/v1/billing'];

export function listenPrivateTrial(pools, setup, record, port = 0) {
    const route = privateRouter(pools, setup.run, setup);
    if (typeof setup.control !== 'string' || !/^[a-f0-9]{64}$/.test(setup.control) ||
        setup.control === setup.accountKey || setup.control === setup.billingKey ||
        typeof record !== 'function') throw new Error('Separate trial control required');
    let claimed = false, reported = false;
    const server = createServer({ requestTimeout: 9000, headersTimeout: 7000 }, async (req, res) => {
        function end(status, payload) {
            res.writeHead(status, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json' });
            res.end(payload);
        }
        if (req.method !== 'POST' || !paths.includes(req.url)) return end(404);
        try {
            let bytes = 0;
            const parts = [];
            for await (const part of req) {
                bytes += part.length;
                if (bytes > 32768) return end(413);
                parts.push(part);
            }
            if (Date.now() >= setup.expires) return end(403);
            const body = Buffer.concat(parts);
            const auth = req.headers.authorization ?? '';
            if (req.url === '/claim' || req.url === '/report') {
                if (!/^Bearer [a-f0-9]{64}$/.test(auth) ||
                    !timingSafeEqual(Buffer.from(auth.slice(7)), Buffer.from(setup.control))) return end(403);
                if (req.url === '/claim') {
                    if (claimed) return end(409);
                    claimed = true;
                    return end(204);
                }
                if (!claimed || reported) return end(409);
                const { passed, results } = JSON.parse(body.toString());
                if (typeof passed !== 'boolean' || !Array.isArray(results) || results.length > 18 ||
                    !results.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isSafeInteger) &&
                        pair[0] >= 100 && pair[0] < 600 && pair[1] >= 0)) return end(400);
                reported = true;
                // The caller must independently check the database before crediting a trial.
                await record({ passed, results });
                return end(204);
            }
            if (!claimed || reported) return end(403);
            const reply = await route(new Request('http://trial.invalid' + req.url, {
                method: 'POST', headers: { authorization: auth, 'content-type': req.headers['content-type'] ?? '' }, body,
            }));
            return end(reply.status, Buffer.from(await reply.arrayBuffer()));
        } catch {
            return end(503);
        }
    });
    // Supply only the numeric port to prevent accidentally opening a public listener.
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid port');
    return server.listen(port, '127.0.0.1');
}
