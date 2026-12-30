import { JSDOM } from 'jsdom';
import { expect, test, vi } from 'vitest';
import { bindEmbedCopy } from '../src/utils/embedCopy';
import { chartEmbedCode } from '../src/utils/chartEmbed';

function setup() {
    const dom = new JSDOM('<details open><textarea readonly></textarea><button data-embed-copy hidden>Copy</button><span data-embed-status></span></details><input>');
    const doc = dom.window.document;
    const box = doc.querySelector('details')!;
    const code = doc.querySelector('textarea')!;
    code.value = chartEmbedCode('nfl', 401772944, 'expected-points', 'Game');
    const button = doc.querySelector('button')!;
    const status = doc.querySelector('span')!;
    const write = vi.fn<(value: string) => Promise<void>>();
    bindEmbedCopy(box, write);
    button.focus();
    return { dom, doc, box, code, button, status, write };
}

test('one clipboard write per attempt, no focus change on success, reset on close', async () => {
    const { dom, box, doc, code, button, status, write } = setup();
    write.mockResolvedValue(undefined);
    button.click();
    button.click();
    expect(write.mock.calls).toEqual([[code.value]]);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    await Promise.resolve();
    expect(doc.activeElement).toBe(button);
    expect(status.textContent).toBe('Copied');
    box.open = false;
    box.dispatchEvent(new dom.window.Event('toggle'));
    expect(status.textContent).toBe('');
});

test('permission denial offers selection without moving a reader back from another field', async () => {
    const { doc, code, button, status, write } = setup();
    write.mockRejectedValue(new Error('denied'));
    button.click();
    await Promise.resolve();
    expect(doc.activeElement).toBe(code);
    expect(code.selectionEnd - code.selectionStart).toBe(code.value.length);
    button.focus();
    button.click();
    doc.querySelector('input')!.focus();
    await Promise.resolve();
    expect(doc.activeElement).toBe(doc.querySelector('input'));
    expect(status.textContent).toBe('Select the code and copy it');
});

test('a late result cannot confirm replaced code or overwrite a newer attempt', async () => {
    const { dom, box, code, button, status, write } = setup();
    let finish!: () => void;
    write.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    button.click();
    box.open = false;
    box.dispatchEvent(new dom.window.Event('toggle'));
    box.open = true;
    write.mockRejectedValue(new Error('denied'));
    button.click();
    await Promise.resolve();
    finish();
    await Promise.resolve();
    expect(status.textContent).toBe('Copy the selected code');
    write.mockResolvedValue(undefined);
    button.click();
    code.value = 'replacement';
    await Promise.resolve();
    expect(status.textContent).toBe('');
    expect(button.hasAttribute('aria-disabled')).toBe(false);
});

test('coalesced close and reopen invalidates a pending copy', async () => {
    const { box, button, status, write } = setup();
    let finish!: () => void;
    write.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
    const toggle = () => new Promise<void>(resolve => box.addEventListener('toggle', () => resolve(), { once: true }));
    // Settle the initial open notification, then let the browser coalesce the next two.
    await toggle();
    button.click();
    const changed = toggle();
    box.open = false;
    box.open = true;
    await changed;
    finish();
    await Promise.resolve();
    expect(status.textContent).toBe('');
    expect(button.hasAttribute('aria-disabled')).toBe(false);
});
