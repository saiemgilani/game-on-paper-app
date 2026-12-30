/** Preserve the selected URL, including the score-free variant, across fallbacks. */
export async function shareLink(href: string, browser: { share?: Navigator['share']; clipboard?: Pick<Clipboard, 'writeText'> }, signal?: AbortSignal) {
    if (signal?.aborted) return 'cancelled';
    try {
        if (browser.share) {
            await browser.share({ url: href });
            return signal?.aborted ? 'cancelled' : 'shared';
        }
    } catch (error) {
        if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return 'cancelled';
    }
    try {
        if (signal?.aborted) return 'cancelled';
        if (!browser.clipboard) return 'manual';
        await browser.clipboard.writeText(href);
        return signal?.aborted ? 'cancelled' : 'copied';
    } catch {
        return signal?.aborted ? 'cancelled' : 'manual';
    }
}
