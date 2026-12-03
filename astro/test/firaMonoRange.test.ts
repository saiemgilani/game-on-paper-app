import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawable, FACE, FONT, STYLESHEETS, sfntCodepoints, unicodeRange, withRange } from '../scripts/fira-mono-range.mjs';

// "Fira Mono" follows Chivo and its local fallbacks in the heading/table font stack. Without a unicode-range, any
// glyph none of those have (the basketball team table's ▾ sort marker, ★ ✓ ✗ ▴) made the browser download the
// 168 KB FiraMono-Medium.ttf, which lacks those glyphs too. Its range is what it can draw (scripts/fira-mono-range.mjs):
// its cmap plus the accented letters it composes from its own parts, so it is fetched only when it can help.

const cps = sfntCodepoints(readFileSync(FONT));
const can = drawable(cps);
const range = unicodeRange(can);
const parse = (r: string) => new Set(r.split(', ').flatMap((p) => {
  const [a, b] = p.slice(2).split('-').map((h) => parseInt(h, 16));
  return Array.from({ length: (b ?? a) - a + 1 }, (_, i) => a + i);
}));
const cp = (ch: string) => ch.codePointAt(0)!;

describe('Fira Mono unicode-range', () => {
  it('every stylesheet declares the font with exactly what it can draw', () => {
    for (const path of STYLESHEETS) {
      const face = readFileSync(path, 'utf8').match(FACE)?.[0];
      expect(face, path).toBeTruthy();
      expect(face!.match(/unicode-range: ([^;]*);/)?.[1], path).toBe(range);
    }
  });

  it('reads the cmap: FiraMono-Medium maps 1,350 codepoints', () => {
    // pinned independently of the parser (fontTools getBestCmap and fontkit's characterSet both give 1,350)
    expect(cps.size).toBe(1350);
    for (const ch of 'Aa0%·−→é ̌') expect(cps.has(cp(ch)), ch).toBe(true);
    for (const ch of '▾▴★✓✗ǎ') expect(cps.has(cp(ch)), ch).toBe(false);
  });

  it('adds the characters it composes from its own parts, and nothing else', () => {
    expect(can.has(cp('ǎ')), 'ǎ = a + U+030C').toBe(true);
    for (const c of can) {
      if (cps.has(c)) continue;
      const nfd = String.fromCodePoint(c).normalize('NFD');
      expect(nfd.length > 1 && [...nfd].every((ch) => cps.has(cp(ch))), `U+${c.toString(16)}`).toBe(true);
    }
    for (const ch of '▾▴★✓✗') expect(can.has(cp(ch)), ch).toBe(false);
  });

  it('the range round-trips', () => {
    expect(parse(range)).toEqual(can);
  });

  it('inserts, replaces and keeps the range with LF and CRLF line endings', () => {
    for (const path of STYLESHEETS) {
      for (const css of [readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), readFileSync(path, 'utf8').replace(/\r?\n/g, '\r\n')]) {
        expect(withRange(css, range)).toBe(css);
        const without = css.replace(/  unicode-range: [^;]*;\r?\n/, '');
        expect(without).not.toBe(css);
        expect(withRange(without, range)).toBe(css);
        expect(withRange(css.replace(range, 'U+20-7E'), range)).toBe(css);
      }
    }
  });
});
