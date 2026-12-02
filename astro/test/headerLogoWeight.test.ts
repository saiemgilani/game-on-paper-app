import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

// The header logo (/assets/img/favicon.svg, drawn 25px tall on every page and 35px wide as the unknown-team
// logo) was a 1.1 MB SVG wrapping a 687x878 PNG with embedded provenance metadata. On a phone it took ~4 s
// of bandwidth before the page's text fonts finished, which held mobile LCP at 7-8 s. It now wraps a
// 216x276 PNG (128 colours, 3x the largest size it is drawn at). The SVG's own size stays 687x878, so every
// <img> that sizes it from one dimension lays out exactly as before and no page's markup changes.
const svg = readFileSync(new URL('../public/assets/img/favicon.svg', import.meta.url), 'latin1');

describe('header logo weight', () => {
    test('stays small enough not to compete with the page for bandwidth', () => {
        expect(svg.length).toBeLessThan(32 * 1024);
    });
    test('keeps its 687x878 intrinsic size, so the header and fallback logos lay out unchanged', () => {
        expect(svg).toMatch(/^<svg [^>]*width="687" height="878" viewBox="0 0 687 878">/);
        expect(svg).toContain('<image width="687" height="878" xlink:href="data:image/png;base64,');
    });
    test('the embedded image is at least 3x the largest size it is drawn at (35px wide, so 44.7px tall)', () => {
        const png = Buffer.from(svg.match(/base64,([A-Za-z0-9+/=]+)"/)![1], 'base64');
        expect(png.subarray(1, 4).toString()).toBe('PNG');
        const [w, h] = [png.readUInt32BE(16), png.readUInt32BE(20)];
        expect(w).toBeGreaterThanOrEqual(35 * 3);
        expect(h).toBeGreaterThanOrEqual(Math.ceil((35 * 878) / 687) * 3);
        expect(Math.abs(w / h - 687 / 878)).toBeLessThan(0.01);
    });
});
