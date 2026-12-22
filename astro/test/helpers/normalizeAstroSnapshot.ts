import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');

/** Keep full-page HTML snapshots independent of checkout paths, line endings and Astro-generated IDs. */
export function normalizeAstroSnapshot(html: string): string {
    // Inline scripts can retain CRLF and lone CR after comment stripping on Windows.
    return html
        .replace(/\r\n?/g, '\n')
        .replaceAll(root, '<astro-root>')
        .replace(/ uid="[^"]*"/g, ' uid=""')
        .replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');
}
