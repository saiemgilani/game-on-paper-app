// Write FiraMono-Medium.ttf's own coverage into the `unicode-range` of the "Fira Mono" @font-face in base.css,
// index.css and nav-header.css.
//
// "Fira Mono" sits in the heading and table font stack after Chivo and its local fallbacks. A glyph none of those
// have (the ▾ sort marker on the basketball team table, ★ ✓ ✗ ▴) sends the browser down the stack, and without a
// unicode-range it downloads the whole 168 KB TTF only to find the glyph missing there too. With the font's exact
// coverage as its range, it is fetched only for a glyph it can draw, so rendering is unchanged everywhere.
//
//   node scripts/fira-mono-range.mjs [--check]
//
// --check exits 1 if any stylesheet's range differs from the font's coverage.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));
export const FONT = join(ASTRO, 'public', 'assets', 'fonts', 'fira-mono', 'FiraMono-Medium.ttf');
export const STYLESHEETS = ['base.css', 'index.css', 'nav-header.css'].map((f) => join(ASTRO, 'public', 'assets', 'css', f));

/** The codepoints a TrueType/OpenType font's cmap maps to a glyph (format 4 and 12 subtables). */
export function sfntCodepoints(buf) {
  const numTables = buf.readUInt16BE(4);
  let cmap = null;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (buf.toString('latin1', rec, rec + 4) === 'cmap') cmap = buf.subarray(buf.readUInt32BE(rec + 8));
  }
  if (!cmap) throw new Error('font has no cmap');
  const out = new Set();
  for (let i = 0; i < cmap.readUInt16BE(2); i++) {
    const sub = cmap.subarray(cmap.readUInt32BE(4 + i * 8 + 4));
    const format = sub.readUInt16BE(0);
    if (format === 4) {
      const segs = sub.readUInt16BE(6) / 2;
      const end = 14, start = end + segs * 2 + 2, delta = start + segs * 2, range = delta + segs * 2;
      for (let s = 0; s < segs; s++) {
        const lo = sub.readUInt16BE(start + s * 2), hi = sub.readUInt16BE(end + s * 2);
        const d = sub.readInt16BE(delta + s * 2), ro = sub.readUInt16BE(range + s * 2);
        for (let c = lo; c <= hi && c !== 0xffff; c++) {
          const gid = ro === 0 ? (c + d) & 0xffff : sub.readUInt16BE(range + s * 2 + ro + (c - lo) * 2);
          if (gid !== 0) out.add(c);
        }
      }
    } else if (format === 12) {
      for (let g = 0; g < sub.readUInt32BE(12); g++) {
        for (let c = sub.readUInt32BE(16 + g * 12); c <= sub.readUInt32BE(20 + g * 12); c++) out.add(c);
      }
    }
  }
  return out;
}

/** `U+20-7E, U+A0-17F, ...` for a set of codepoints. */
export function unicodeRange(cps) {
  const s = [...cps].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < s.length;) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    const hex = (n) => n.toString(16).toUpperCase();
    parts.push(i === j ? `U+${hex(s[i])}` : `U+${hex(s[i])}-${hex(s[j])}`);
    i = j + 1;
  }
  return parts.join(', ');
}

// the whole "Fira Mono" @font-face rule, with or without a unicode-range line
export const FACE = /@font-face \{(\r?\n)  font-family: "Fira Mono";\r?\n  src: url\('\.\.\/fonts\/fira-mono\/FiraMono-Medium\.ttf'\) format\('truetype'\);\r?\n  font-weight: 500;\r?\n(?:  unicode-range: [^;]*;\r?\n)?\}/;

export function withRange(css, range) {
  if (!FACE.test(css)) throw new Error('"Fira Mono" @font-face not found');
  return css.replace(FACE, (_m, nl) => ['@font-face {', '  font-family: "Fira Mono";',
    "  src: url('../fonts/fira-mono/FiraMono-Medium.ttf') format('truetype');", '  font-weight: 500;',
    `  unicode-range: ${range};`, '}'].join(nl));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values: opt } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
  const range = unicodeRange(sfntCodepoints(readFileSync(FONT)));
  const stale = [];
  for (const path of STYLESHEETS) {
    const css = readFileSync(path, 'utf8');
    const next = withRange(css, range);
    if (next === css) continue;
    if (opt.check) stale.push(path); else writeFileSync(path, next);
  }
  if (stale.length) { console.error(`stale: ${stale.join(', ')}`); process.exit(1); }
  console.log(`${opt.check ? 'current' : 'written'}: ${range.split(', ').length} ranges, ${range.length} chars`);
}
