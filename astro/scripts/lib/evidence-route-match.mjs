// Match what flag-evidence.mjs actually measures. The NBA latest strip can
// prepend one distinct live game. All declared controls retain their order.
/**
 * @param {string} flag
 * @param {unknown} routes
 * @param {readonly string[]} declared
 */
export function matchesEvidenceRoutes(flag, routes, declared) {
    if (!Array.isArray(routes) || !declared.length) return false;
    const offset = routes.length - declared.length;
    if (offset !== 0 && !(offset === 1 && flag === 'bball-latest-strip'
        && typeof routes[0] === 'string' && /^\/nba\/game\/\d{9}$/.test(routes[0])
        && !declared.includes(routes[0]))) return false;
    return declared.every((path, i) => routes[i + offset] === path);
}
