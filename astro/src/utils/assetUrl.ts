// Links to public/assets/{css,js} files go through assetUrl(), which returns the build's content-hashed,
// immutably cached copy (integrations/versioned-assets.mjs). Outside a build (dev, tests) the map is empty
// and the plain path comes back.
declare const __GOP_ASSET_MAP__: Record<string, string> | undefined;

const ASSET_MAP: Record<string, string> = typeof __GOP_ASSET_MAP__ === 'undefined' ? {} : __GOP_ASSET_MAP__;

export function assetUrl(path: string, map: Record<string, string> = ASSET_MAP): string {
    return map[path] ?? path;
}

// /assets/<kind>-v/<name>.<12 hex><ext>, as versioned-assets.mjs names a copy
const VERSIONED = /^\/assets\/(css|js)-v\/(.+)\.[0-9a-f]{12}(\.css|\.js)$/;

/**
 * Where a request for a versioned copy that this deploy doesn't have should go: the current copy of the
 * same file, or null when there is none. A page cached before a deploy links the old hash.
 */
export function currentAssetFor(pathname: string, map: Record<string, string> = ASSET_MAP): string | null {
    const m = VERSIONED.exec(pathname);
    if (!m) return null;
    const current = map[`/assets/${m[1]}/${m[2]}${m[3]}`];
    return current && current !== pathname ? current : null;
}

const notFound = () => new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });

/**
 * The answer for a versioned copy the static assets don't have: the current copy's body, served under the
 * old URL (one round trip, as the plain path took), else 404. `fetchAsset` reads the static assets
 * (`env.ASSETS.fetch` in the Worker).
 */
export async function staleAssetResponse(
    url: URL,
    fetchAsset: (u: URL) => Promise<Response>,
    map: Record<string, string> = ASSET_MAP,
): Promise<Response> {
    const current = currentAssetFor(url.pathname, map);
    if (!current) return notFound();
    const res = await fetchAsset(new URL(current, url));
    if (!res.ok) return notFound();
    const headers = new Headers({ 'cache-control': 'public, max-age=3600' }); // an hour: a later deploy may change it
    const type = res.headers.get('content-type');
    if (type) headers.set('content-type', type);
    return new Response(res.body, { status: 200, headers });
}
