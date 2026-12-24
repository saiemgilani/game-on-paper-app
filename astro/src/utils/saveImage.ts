/**
 * 'bball-save-image' (ACC-2026-0517): a table or a drawn chart as a PNG with a title over it and the page's address and the day under it.
 * Browser only, nothing is sent and no library is loaded: a table is redrawn from what the page has laid out (every cell's box,
 * shade and words), so hidden columns, the theme and a phone's short names carry over. Team logos are left out: they come from
 * another site, and a canvas holding one can't be saved.
 */
import { chartExportTitle, pngFileName } from './chartExport';

const PAD = 16, TITLE = 30, FOOT = 24;
/** Rows past this are left out, and the image says so: a 500-player board is unreadable, and past a phone's canvas limit. */
export const MAX_ROWS = 50;
const SCALE = 2;

const clear = (color: string) => color === 'transparent' || /,\s*0\)$|\/\s*0\)$/.test(color);

/** "Teams Tonight | NBA | Game on Paper" and a section heading to the image's title. */
export const imageTitle = (docTitle: string, heading?: string | null): string => {
    const page = chartExportTitle(docTitle);
    const h = (heading ?? '').replace(/\s+/g, ' ').trim();
    return !h || page.toLowerCase().startsWith(h.toLowerCase()) ? page : `${page}: ${h}`;
};

/** The footer: where it came from and when. `shown` of `rows` when the image stops short. */
export const imageFooter = (url: string, now: Date, shown?: number, rows?: number): string => {
    const u = new URL(url);
    const day = now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    const short = shown !== undefined && rows !== undefined && shown < rows ? ` | First ${shown} of ${rows} rows` : '';
    return `${u.host}${u.pathname} | ${day}${short}`;
};

function frame(width: number, height: number, title: string, footer: string): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const page = getComputedStyle(document.body);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil((width + 2 * PAD) * SCALE);
    canvas.height = Math.ceil((height + TITLE + FOOT + 2 * PAD) * SCALE);
    const ctx = canvas.getContext('2d')!;
    ctx.scale(SCALE, SCALE);
    ctx.fillStyle = page.backgroundColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = page.color;
    ctx.textBaseline = 'alphabetic';
    ctx.font = `bold 16px ${page.fontFamily}`;
    ctx.fillText(title, PAD, PAD + 16, width);
    ctx.font = `11px ${page.fontFamily}`;
    ctx.fillText(footer, PAD, PAD + TITLE + height + FOOT - 4, width);
    ctx.translate(PAD, PAD + TITLE);
    return { canvas, ctx };
}

/** One text node's words, line by line where the browser put them. */
function drawText(ctx: CanvasRenderingContext2D, node: Text, x0: number, y0: number): void {
    const el = node.parentElement!;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || el.closest('.visually-hidden, button, select')) return;
    const range = document.createRange();
    const lines: { text: string; left: number; top: number; bottom: number; width: number }[] = [];
    for (const m of node.data.matchAll(/\S+/g)) {
        range.setStart(node, m.index);
        range.setEnd(node, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        if (!r.width) continue;
        const line = lines.at(-1);
        if (line && Math.abs(line.top - r.top) < 2) { line.text += ` ${m[0]}`; line.width = r.right - line.left; }
        else lines.push({ text: m[0], left: r.left, top: r.top, bottom: r.bottom, width: r.width });
    }
    ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    ctx.fillStyle = style.color;
    for (const l of lines) {
        const m = ctx.measureText(l.text);
        const ascent = m.fontBoundingBoxAscent, descent = m.fontBoundingBoxDescent;
        ctx.fillText(l.text, l.left - x0, (l.top + l.bottom) / 2 - y0 + (ascent - descent) / 2, l.width + 1);
    }
}

export function drawTable(table: HTMLTableElement, title: string, url: string, now = new Date()): HTMLCanvasElement {
    // a scrolled board keeps its first column in place: draw it unscrolled
    const wrap = table.closest<HTMLElement>('.table-responsive, .overflow-auto');
    const left = wrap?.scrollLeft ?? 0;
    if (wrap) wrap.scrollLeft = 0;
    try {
        const box = table.getBoundingClientRect();
        const seen = [...table.rows].filter((r) => r.getBoundingClientRect().height > 0);
        const body = seen.filter((r) => !r.closest('thead'));
        const rows = seen.filter((r) => r.closest('thead')).concat(body.slice(0, MAX_ROWS));
        const height = Math.max(...rows.map((r) => r.getBoundingClientRect().bottom)) - box.top;
        const { canvas, ctx } = frame(box.width, height, title, imageFooter(url, now, Math.min(MAX_ROWS, body.length), body.length));
        const rule = getComputedStyle(document.body).color;
        for (const row of rows) {
            const shade = getComputedStyle(row).backgroundColor;
            for (const cell of row.cells) {
                const r = cell.getBoundingClientRect();
                if (!r.width) continue;
                const own = getComputedStyle(cell).backgroundColor;
                const fill = clear(own) ? shade : own;
                if (!clear(fill)) { ctx.fillStyle = fill; ctx.fillRect(r.left - box.left, r.top - box.top, r.width, r.height); }
                const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
                while (walk.nextNode()) drawText(ctx, walk.currentNode as Text, box.left, box.top);
            }
            ctx.globalAlpha = 0.2;
            ctx.fillStyle = rule;
            ctx.fillRect(0, row.getBoundingClientRect().bottom - box.top - 1, box.width, 1);
            ctx.globalAlpha = 1;
        }
        return canvas;
    } finally { if (wrap) wrap.scrollLeft = left; }
}

/** What an svg drawn by the page needs written onto it to look the same on its own. */
const SVG_STYLES = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'opacity', 'font-size', 'font-weight', 'font-family', 'text-anchor', 'dominant-baseline', 'visibility', 'display', 'color', 'paint-order'];

export async function drawSvg(svg: SVGSVGElement, title: string, url: string, now = new Date()): Promise<HTMLCanvasElement> {
    const { width, height } = svg.getBoundingClientRect();
    const copy = svg.cloneNode(true) as SVGSVGElement;
    const from = [svg, ...svg.querySelectorAll<SVGElement>('*')], to = [copy, ...copy.querySelectorAll<SVGElement>('*')];
    from.forEach((el, i) => { const s = getComputedStyle(el); for (const k of SVG_STYLES) to[i].style.setProperty(k, s.getPropertyValue(k)); });
    for (const img of copy.querySelectorAll('image')) img.remove(); // another site's logo or headshot would not load here
    copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    copy.setAttribute('width', String(width));
    copy.setAttribute('height', String(height));
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
    await img.decode();
    const { canvas, ctx } = frame(width, height, title, imageFooter(url, now));
    ctx.drawImage(img, 0, 0, width, height);
    return canvas;
}

export async function savePng(canvas: HTMLCanvasElement, title: string): Promise<void> {
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('the browser could not make the image');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = pngFileName(title);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
