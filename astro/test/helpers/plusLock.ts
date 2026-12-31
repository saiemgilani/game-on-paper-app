// A page as a reader without Plus gets it once Plus opened, against the same page whole.
import { JSDOM } from 'jsdom';
import { expect } from 'vitest';

/** The request locals of that reader: Plus is open, and they have none. */
export const PLUS_OPEN = { flagOverrides: { 'gop-plus': true } } as const;

const text = (el: Element) => el.textContent!.replace(/\s+/g, ' ').trim();
/** A table's rows as text, in page order. */
export const tableRows = (h: string, id: string) =>
    [...new JSDOM(h).window.document.querySelectorAll(`#${id} tbody tr`)].map(text);

/**
 * The free page holds its Plus card once and nothing broken, and the whole page holds no card.
 * With a table named, its rows are the whole table's first `rows` rows, and what a later row links to is nowhere in the page, its scripts included.
 */
export function checkFreePart(free: string, whole: string, card: string, table?: string, rows = 5) {
    const doc = new JSDOM(free).window.document;
    for (const el of doc.querySelectorAll('script, style')) el.remove();
    expect(doc.querySelectorAll(`#${card}`), card).toHaveLength(1);
    expect(whole).not.toContain(`id="${card}"`);
    expect(text(doc.body)).not.toMatch(/\bNaN\b|\bundefined\b|\bInfinity\b|\[object/);
    if (!table) return;
    const all = tableRows(whole, table);
    expect(all.length).toBeGreaterThan(rows);
    expect(tableRows(free, table)).toEqual(all.slice(0, rows));
    const links = [...new JSDOM(whole).window.document.querySelectorAll(`#${table} tbody tr`)].map((tr) => [...tr.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')!));
    const kept = new Set(links.slice(0, rows).flat());
    for (const href of links.slice(rows).flat()) if (!kept.has(href)) expect(free.includes(`${href}"`) || free.includes(`${href}&quot;`), href).toBe(false);
}

const cells = (tr: Element) => [...tr.children].map(text);
/**
 * As checkFreePart, for a table that also keeps only some of its columns: the free headings are `heads`, and each free row is the whole
 * table's row of the same place under those headings.
 */
export function checkFreeColumns(free: string, whole: string, card: string, table: string, rows: number, heads: string[]) {
    checkFreePart(free, whole, card);
    const at = (h: string) => { const t = new JSDOM(h).window.document.getElementById(table)!; return { heads: cells(t.querySelector('thead tr')!), rows: [...t.querySelectorAll('tbody tr')].map(cells) }; };
    const a = at(free), b = at(whole), keep = heads.map((h) => b.heads.indexOf(h));
    expect(a.heads).toEqual(heads);
    expect(keep, 'every free heading is on the whole table').not.toContain(-1);
    expect(b.rows.length).toBeGreaterThan(rows);
    expect(a.rows).toEqual(b.rows.slice(0, rows).map((r) => keep.map((i) => r[i])));
}
