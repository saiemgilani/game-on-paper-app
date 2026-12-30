// The column picker ('hide-columns', ACC-2026-0454) on a rendered board: parsed by jsdom with scripts on, so the picker's inline
// script runs where the page runs it, before its table is parsed. What a reader sees is read through the page's computed styles.
import { JSDOM, VirtualConsole } from 'jsdom';
import { expect } from 'vitest';

/** the page after it loaded, with what this browser remembered before */
export async function openPicker(page: string, { url = 'https://gameonpaper.com/', stored = {} as Record<string, unknown>, session = {} as Record<string, unknown>, state = null as unknown, blocked = false, readOnlyStorage = false } = {}) {
    // the islands' own scripts would import their built modules, which a test has none of
    const html = page.replace(/<script(?![^>]*>\(function \(doc, root\))[^>]*>[\s\S]*?<\/script>/g, '');
    const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, {
        url, runScripts: 'dangerously', virtualConsole: new VirtualConsole(),
        beforeParse: (w) => {
            for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
            for (const [k, v] of Object.entries(session)) w.sessionStorage.setItem(k, JSON.stringify(v));
            if (readOnlyStorage) {
                const deny = () => { throw new w.DOMException('blocked', 'SecurityError'); };
                w.Storage.prototype.setItem = deny;
                w.Storage.prototype.removeItem = deny;
            }
            if (blocked) for (const where of ['localStorage', 'sessionStorage']) Object.defineProperty(w, where, { get: () => { throw new Error(`${where} is blocked`); } });
            if (state) w.history.replaceState(state, '');
        },
    });
    const doc = dom.window.document;
    if (doc.readyState !== 'complete') await new Promise((r) => dom.window.addEventListener('load', r));
    const $ = <T extends Element = HTMLElement>(sel: string) => doc.querySelector<T>(sel)!;
    const root = $('[data-flag="hide-columns"]');
    const shown = (el: Element) => dom.window.getComputedStyle(el).display !== 'none';
    const label = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('button, i, [aria-hidden="true"]').forEach((n) => n.remove()); return c.textContent!.replace(/\s+/g, ' ').trim(); };
    const board = () => [...doc.querySelectorAll('table')].find((t) => root.compareDocumentPosition(t) & 4)!;
    const boxes = () => [...root.querySelectorAll<HTMLInputElement>('input')];
    const box = (name: string) => boxes().find((b) => b.nextElementSibling!.textContent!.replace(' (sorted)', '') === name)!;
    return {
        dom, doc, root, board, boxes, box,
        button: () => $('[data-columns-button]').textContent,
        heads: (row = -1) => [...[...board().tHead!.rows].at(row)!.cells].filter(shown).map(label),
        /** cells shown in each body row that has one cell per column */
        widths: () => new Set([...board().tBodies].flatMap((b) => [...b.rows]).filter((r) => r.cells.length > 1).map((r) => [...r.cells].filter(shown).length)),
        toggle: (name: string) => { const b = box(name); b.checked = !b.checked; b.dispatchEvent(new dom.window.Event('change', { bubbles: true })); },
        press: (which: 'all' | 'none') => $(`[data-columns-${which}]`).click(),
        stored: (where: 'localStorage' | 'sessionStorage' = 'localStorage') => Object.fromEntries(Object.keys(dom.window[where]).map((k) => [k, JSON.parse(dom.window[where].getItem(k)!)])),
        /** what the next page of the same tab starts with: this one's storage */
        next: () => ({ stored: Object.fromEntries(Object.entries({ ...dom.window.localStorage })), session: Object.fromEntries(Object.entries({ ...dom.window.sessionStorage }).map(([k, v]) => [k, JSON.parse(v as string)])) }),
        shown,
        hide: () => new URL(dom.window.location.href).searchParams.get('hide'),
    };
}

/** Every column a board offers, hidden one at a time: the header cells and each full row lose the same places, nothing else moves, and it comes back. */
export async function checkEveryColumn(page: string, url: string, { locked, away = false }: { locked: string[]; /** the menu sits with the board's other menus, not right above its table */ away?: boolean }) {
    const p = await openPicker(page, { url });
    expect(p.root.nextElementSibling!.tagName).toBe('SCRIPT');
    if (away) expect(p.root.closest('.board-menus')).not.toBeNull();
    else expect(p.root.nextElementSibling!.nextElementSibling!.contains(p.board())).toBe(true);
    expect(p.doc.querySelectorAll('[data-flag="hide-columns"]')).toHaveLength(1);
    /** the columns (from 0) a row's hidden cells take up */
    const gone = (row: HTMLTableRowElement) => { let at = 0; return [...row.cells].flatMap((c) => { const from = at; at += c.colSpan; return p.shown(c) ? [] : [...Array(c.colSpan).keys()].map((i) => from + i); }); };
    const rows = [...p.board().tBodies].flatMap((b) => [...b.rows]).filter((r) => r.cells.length > 1);
    const last = [...p.board().tHead!.rows].at(-1)!;
    expect(rows.length).toBeGreaterThan(0);
    const heads = p.heads();
    const names = p.boxes().map((b) => b.nextElementSibling!.textContent!);
    expect(names.length).toBeGreaterThan(1);
    expect(names.filter((n) => n.endsWith(' (sorted)')).map((n) => n.replace(' (sorted)', ''))).toEqual(locked);
    expect(gone(last)).toEqual([]);
    for (const box of p.boxes().filter((b) => !b.disabled)) {
        const name = box.nextElementSibling!.textContent!;
        const flip = () => { const b = p.boxes().find((x) => x.dataset.key === box.dataset.key)!; b.checked = !b.checked; b.dispatchEvent(new p.dom.window.Event('change', { bubbles: true })); };
        flip();
        const out = gone(last);
        expect(out.map((i) => heads[i]), name).toEqual([name]);
        for (const row of rows) expect(gone(row), name).toEqual(out);
        flip();
        expect(gone(last), name).toEqual([]);
    }
    p.press('none');
    expect(p.button()).toBe(`${names.length - locked.length} columns hidden`);
    for (const row of rows) expect(gone(row)).toEqual(gone(last));
    return p;
}

/** the page as it is without its picker: the picker's own markup and script cut out, nothing else */
export const cutPicker = (html: string) => html.replace(/<div class="[^"]*" data-flag="hide-columns"[\s\S]*?<\/div>\s*<script>\(function \(doc, root\)[\s\S]*?<\/script>/, '');

/** A page that got the menu under 'hide-columns-more': with the flag (or 'hide-columns') off it is the same page without the menu, and with it on every column hides. */
export async function checkMoreBoard(render: (flags: Record<string, boolean>) => Promise<string>, url: string, { names, locked = [] }: { names: string[]; locked?: string[] }) {
    const on = await render({ 'hide-columns-more': true });
    const off = await render({ 'hide-columns-more': false });
    expect(off).not.toContain('data-flag="hide-columns"');
    expect(on.split('data-flag="hide-columns"')).toHaveLength(2);
    expect(cutPicker(on).replace(/\s+/g, '')).toBe(off.replace(/\s+/g, ''));
    expect(await render({ 'hide-columns-more': true, 'hide-columns': false })).toBe(off);
    const p = await checkEveryColumn(on, url, { locked });
    expect(p.boxes().map((b) => b.nextElementSibling!.textContent!.replace(' (sorted)', ''))).toEqual(names);
}
