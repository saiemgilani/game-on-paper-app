// Structured-data checks for a rendered page: every <script type="application/ld+json"> block, parsed.

/** Each JSON-LD block on the page, parsed; a block that is not valid JSON throws. */
export function ldBlocks(html: string): any[] {
    return [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
}

/** The page's <link rel="canonical"> href. */
export function canonicalOf(html: string): string | undefined {
    return /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
}

/** The one block of `type`; fails unless there is exactly one, and it carries a schema.org @context. */
export function ldOfType(html: string, type: string): any {
    const found = ldBlocks(html).filter((b) => b['@type'] === type);
    if (found.length !== 1) throw new Error(`expected one ${type} JSON-LD block, found ${found.length}`);
    if (found[0]['@context'] !== 'https://schema.org') throw new Error(`${type} JSON-LD has no schema.org @context`);
    return found[0];
}
