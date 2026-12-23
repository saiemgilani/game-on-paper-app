// Keep the same cascade in development and in the immutable production bundles.
const common = ['bootstrap.min.css', 'base.css', 'nav-header.css', 'dark-game.css'];
export const pageBundles = {
    '/assets/css/page.css': common,
    '/assets/css/page-basketball.css': [...common, 'nba.css', 'dark-nba.css'],
};

/** @param {boolean} basketball @param {(path: string) => string} assetUrl */
export function pageStyles(basketball, assetUrl) {
    const path = basketball ? '/assets/css/page-basketball.css' : '/assets/css/page.css';
    const bundle = assetUrl(path);
    // Astro dev serves public/ directly. No generated files exist until build.
    return bundle === path ? pageBundles[path].map(name => assetUrl('/assets/css/' + name)) : [bundle];
}
