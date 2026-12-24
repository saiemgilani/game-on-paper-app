import { assetState } from './product-qualification.mjs';

// Only public entry points. No admin cookies, preview keys or account pages.
export const paths = {
    '/app.webmanifest': { file: 'app.webmanifest', types: ['application/manifest+json', 'application/json'] },
    '/sw.js': { file: 'sw.js', types: ['text/javascript', 'application/javascript'] },
    '/offline': { file: 'offline.html', types: ['text/html'] },
    '/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/nfl/charts/league': { root: 'id="multiples-controls"', types: ['text/html'] },
    '/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
    '/nfl/charts/trends': { root: '<h1>National Trends</h1>', types: ['text/html'] },
};

// A challenge script may be injected into an otherwise valid page. Only the
// challenge response header or the interstitial title identifies a challenge.
export function inspect(path, { status, headers, text }, expected) {
    const { file, types, root } = paths[path];
    const mime = (headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    const ray = headers['cf-ray'] ?? null;
    let state;
    if (headers['cf-mitigated'] === 'challenge' || (mime === 'text/html' && /<title>Just a moment[.]*<\/title>/i.test(text))) {
        state = 'challenge';
    } else if (status === 200 && !types.includes(mime)) {
        state = 'wrong-type';
    } else if (file) {
        state = assetState(status, expected, text);
    } else {
        state = status !== 200 ? 'unavailable' : text.includes(root) ? 'match' : 'missing-root';
    }
    return { status, mime, state, ray };
}
