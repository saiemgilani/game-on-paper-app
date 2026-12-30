export function bindEmbedCopy(box: HTMLDetailsElement, write: (value: string) => Promise<void>) {
    const button = box.querySelector<HTMLButtonElement>('[data-embed-copy]');
    const code = box.querySelector('textarea');
    const status = box.querySelector('[data-embed-status]');
    if (!button || !code || !status || button.onclick) return;
    let attempt = 0;
    const reset = () => {
        attempt++;
        status.textContent = '';
        button.removeAttribute('aria-disabled');
    };
    box.addEventListener('toggle', event => {
        // A rapid close and reopen can arrive as one open-to-open event.
        if (!box.open || ('oldState' in event && event.oldState === 'open')) reset();
    });
    button.hidden = false;
    button.onclick = async () => {
        if (!box.open || button.hasAttribute('aria-disabled')) return;
        const current = ++attempt;
        const value = code.value;
        const focus = box.ownerDocument.activeElement;
        const active = () => current === attempt && box.open && box.isConnected && code.value === value;
        button.setAttribute('aria-disabled', 'true');
        status.textContent = 'Copying code...';
        try {
            await write(value);
            if (active()) status.textContent = 'Copied';
        } catch {
            if (!active()) return;
            // A delayed permission response must not pull focus out of another control.
            if (box.ownerDocument.activeElement === focus && (focus === button || focus === code || focus === box.ownerDocument.body)) {
                code.focus();
                code.select();
                status.textContent = 'Copy the selected code';
            } else status.textContent = 'Select the code and copy it';
        } finally {
            if (current === attempt) {
                if (!active()) reset();
                else button.removeAttribute('aria-disabled');
            }
        }
    };
}
