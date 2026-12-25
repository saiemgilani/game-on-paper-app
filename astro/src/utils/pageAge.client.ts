/** "Updated Ns ago" beside a page's auto-refresh note (a [data-rendered-at] span): it makes a refresh put off by a hidden tab legible. */
export function showPageAge(): void {
    const stamp = document.querySelector<HTMLElement>('[data-rendered-at]');
    if (!stamp?.dataset.renderedAt) return;
    const at = Date.parse(stamp.dataset.renderedAt);
    const render = () => {
        const s = Math.max(0, Math.round((Date.now() - at) / 1000));
        stamp.textContent = s < 10 ? ' Updated just now.' : s < 90 ? ` Updated ${s}s ago.` : ` Updated ${Math.round(s / 60)}m ago.`;
    };
    render();
    setInterval(render, 10_000);
}
