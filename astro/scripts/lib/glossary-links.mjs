// The glossary stores both heading citations and inline links in its copy.
export function glossaryLinks(entries) {
    const links = new Map();
    for (const { term, definition, source, leagueNotes } of entries) {
        const urls = source ? [source] : [];
        for (const copy of [definition, ...Object.values(leagueNotes ?? {})]) {
            for (const [anchor] of copy.matchAll(/<a\b[^>]*>/gi)) {
                urls.push(anchor.match(/\shref\s*=\s*(["'])(.*?)\1/i)?.[2] ?? '');
            }
        }
        for (const href of urls) {
            if (!/^(?:https:\/\/[^/]|\/(?!\/)|#.)/i.test(href) || /[\s\\]/.test(href)) {
                throw new Error(`${term} has an invalid glossary link: ${JSON.stringify(href)}`);
            }
            const url = new URL(href, 'https://gameonpaper.com');
            if (url.origin === 'https://gameonpaper.com') continue;
            url.hash = '';
            const terms = links.get(url.href) ?? new Set();
            terms.add(term);
            links.set(url.href, terms);
        }
    }
    return links;
}

export async function checkCitation(url, request = fetch) {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const response = await request(url, { signal: AbortSignal.timeout(12000) });
            await response.body?.cancel();
            if (response.ok) return 'ok';
            if (![404, 410].includes(response.status)) return `unconfirmed HTTP ${response.status}`;
            if (attempt) return `broken HTTP ${response.status}`;
        } catch {
            return 'unconfirmed network error';
        }
    }
}
