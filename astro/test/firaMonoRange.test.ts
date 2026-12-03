import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FACE, FONT, STYLESHEETS, sfntCodepoints, unicodeRange, withRange } from '../scripts/fira-mono-range.mjs';

// "Fira Mono" follows Chivo and its local fallbacks in the heading/table font stack. Without a unicode-range, any
// glyph none of those have (the basketball team table's ▾ sort marker, ★ ✓ ✗ ▴) made the browser download the
// 168 KB FiraMono-Medium.ttf, which lacks those glyphs too. Its range is its own coverage (scripts/fira-mono-range.mjs),
// so it is fetched only for a glyph it can draw and rendering is unchanged.

const cps = sfntCodepoints(readFileSync(FONT));
const range = unicodeRange(cps);
const parse = (r: string) => new Set(r.split(', ').flatMap((p) => {
  const [a, b] = p.slice(2).split('-').map((h) => parseInt(h, 16));
  return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i);
}));

describe('Fira Mono unicode-range', () => {
  it('every stylesheet declares the font with exactly its own coverage', () => {
    for (const path of STYLESHEETS) {
      const face = readFileSync(path, 'utf8').match(FACE)?.[0];
      expect(face, path).toBeTruthy();
      expect(face!.match(/unicode-range: ([^;]*);/)?.[1], path).toBe(range);
    }
  });

  it('the range round-trips to the cmap', () => {
    expect(cps.size).toBeGreaterThan(1000);
    expect(parse(range)).toEqual(cps);
  });

  it('leaves out the glyphs that used to trigger the download, keeps the ones it draws', () => {
    for (const ch of '▾▴★✓✗') expect(cps.has(ch.codePointAt(0)!), ch).toBe(false);
    for (const ch of 'Aa0%·−→é') expect(cps.has(ch.codePointAt(0)!), ch).toBe(true);
  });

  it('rewriting is idempotent and keeps the line endings', () => {
    for (const path of STYLESHEETS) {
      const css = readFileSync(path, 'utf8');
      expect(withRange(css, range)).toBe(css);
      const crlf = css.replace(/\r?\n/g, '\r\n');
      expect(withRange(crlf, range)).toBe(crlf);
    }
  });
});
