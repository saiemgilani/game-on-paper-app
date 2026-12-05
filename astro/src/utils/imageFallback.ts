// ACC-2026-0153 ('image-fallback', on): a team logo or player headshot that fails to load, a TBD playoff slot,
// and ESPN's own generic art show the site's grey art instead (public/assets/img/fallback/{team,player}.svg, light
// and dark inside the SVG): a shield for a team, a silhouette for a player. Instead of a fallback per component,
// Footer.astro (rendered by every page shell) inlines imageFallback.inline.js once when the flag is on
// (capture-phase error/load listeners on the document, a sweep, and a check of DarkModeLogos' content: url() logos).
// With the flag off nothing is rendered, so the page's markup is byte-for-byte the pre-flag page's.
export const FALLBACK_SRC = { team: '/assets/img/fallback/team.svg', player: '/assets/img/fallback/player.svg' } as const;
export type FallbackKind = keyof typeof FALLBACK_SRC;

/**
 * The inline script Footer.astro renders when the flag is on, from imageFallback.inline.js read with ?raw (passed in, so
 * the client bundles that import canvasFallback never carry the script's text). Its whole-line comments are dropped:
 * every page carries it.
 */
export const imageFallbackScript = (install: string): string =>
    `${install.replace(/^\s*\/\/.*\r?\n/gm, '').trim()}(document, ${JSON.stringify(FALLBACK_SRC)});`;

/** The art for a logo or headshot drawn on a canvas that failed to load, when the page carries the art; else null. */
export function canvasFallback(kind: FallbackKind): string | null {
    return typeof document !== 'undefined' && document.documentElement?.hasAttribute('data-image-fallback') === true
        ? FALLBACK_SRC[kind] : null;
}
