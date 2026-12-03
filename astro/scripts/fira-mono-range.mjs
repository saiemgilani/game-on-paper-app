// Write FiraMono-Medium.ttf's own coverage into the `unicode-range` of the "Fira Mono" @font-face in base.css,
// index.css and nav-header.css.
//
// "Fira Mono" sits in the heading and table font stack after Chivo and its local fallbacks. A glyph none of those
// have (the ▾ sort marker on the basketball team table, ★ ✓ ✗ ▴) sends the browser down the stack, and without a
// unicode-range it downloads the whole 168 KB TTF only to find the glyph missing there too. With the font's exact
// coverage as its range (its cmap, plus the accented letters it composes from its own parts), it is fetched only for
// a glyph it can draw.
//
//   node scripts/fira-mono-range.mjs [--check]
//
// --check exits 1 if any stylesheet's range differs from the font's coverage.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));
export const FONT = join(ASTRO, 'public', 'assets', 'fonts', 'fira-mono', 'FiraMono-Medium.ttf');
export const STYLESHEETS = ['base.css', 'index.css', 'nav-header.css'].map((f) => join(ASTRO, 'public', 'assets', 'css', f));

/** The codepoints a TrueType/OpenType font's cmap maps to a glyph: Unicode subtables only (platform 0, and 3/1, 3/10),
 *  formats 4 and 12. */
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
    const platform = cmap.readUInt16BE(4 + i * 8), encoding = cmap.readUInt16BE(4 + i * 8 + 2);
    if (!(platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) continue;
    const sub = cmap.subarray(cmap.readUInt32BE(4 + i * 8 + 4));
    const format = sub.readUInt16BE(0);
    if (format === 4) {
      const segs = sub.readUInt16BE(6) / 2;
      const end = 14, start = end + segs * 2 + 2, delta = start + segs * 2, range = delta + segs * 2;
      for (let s = 0; s < segs; s++) {
        const lo = sub.readUInt16BE(start + s * 2), hi = sub.readUInt16BE(end + s * 2);
        const d = sub.readInt16BE(delta + s * 2), ro = sub.readUInt16BE(range + s * 2);
        for (let c = lo; c <= hi && c !== 0xffff; c++) {
          const raw = ro === 0 ? c : sub.readUInt16BE(range + s * 2 + ro + (c - lo) * 2);
          if (ro !== 0 && raw === 0) continue;
          if (((raw + d) & 0xffff) !== 0) out.add(c);
        }
      }
    } else if (format === 12) {
      for (let g = 0; g < sub.readUInt32BE(12); g++) {
        const [lo, hi, gid] = [16, 20, 24].map((o) => sub.readUInt32BE(o + g * 12));
        for (let c = lo; c <= hi; c++) if (gid + (c - lo) !== 0) out.add(c);
      }
    }
  }
  return out;
}

/** The cmap's codepoints plus every BMP character whose canonical decomposition (NFD) is all in it: once the font is
 *  loaded the shaper draws such a character (ǎ = a + U+030C) from its parts, so the range must not rule it out. */
export function drawable(cmap) {
  const out = new Set(cmap);
  for (let c = 0xa0; c <= 0xffff; c++) {
    if (out.has(c) || (c >= 0xd800 && c <= 0xdfff)) continue;
    const nfd = String.fromCodePoint(c).normalize('NFD');
    if (nfd.length > 1 && [...nfd].every((ch) => cmap.has(ch.codePointAt(0)))) out.add(c);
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

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { values: opt } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
  const range = unicodeRange(drawable(sfntCodepoints(readFileSync(FONT))));
  // rewrite every stylesheet in memory first, so one that no longer matches stops the run before anything is written
  const updates = STYLESHEETS.map((path) => { const css = readFileSync(path, 'utf8'); return { path, css, next: withRange(css, range) }; })
    .filter((u) => u.next !== u.css);
  const stale = opt.check ? updates.map((u) => u.path) : [];
  if (!opt.check) for (const u of updates) writeFileSync(u.path, u.next);
  if (stale.length) { console.error(`stale: ${stale.join(', ')}`); process.exit(1); }
  console.log(`${opt.check ? 'current' : 'written'}: ${range.split(', ').length} ranges, ${range.length} chars`);
}
