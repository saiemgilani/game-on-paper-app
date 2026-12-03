import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ICONS, parseUpstream } from '../scripts/bootstrap-icons-subset.mjs';

// Bootstrap Icons is cut down to the icons the site draws (scripts/bootstrap-icons-subset.mjs): the full package was
// an 87 KB stylesheet bundled into every page's CSS and a 134 KB font every page downloaded for the header's menu icon.
// An icon missing from the subset draws nothing, so every `bi-*` class in src must be in it.

const SRC = fileURLToPath(new URL('../src/', import.meta.url));
const PUBLIC_JS = fileURLToPath(new URL('../public/assets/js/', import.meta.url));
const STYLES = new URL('../src/styles/', import.meta.url);
// a Windows checkout (core.autocrlf) may hold the CSS with CRLF
const subsetCss = readFileSync(new URL('bootstrap-icons-subset.css', STYLES), 'utf8').replace(/\r\n/g, '\n');
const subsetFont = readFileSync(new URL('bootstrap-icons-subset.woff2', STYLES));
const upstreamCss = readFileSync(new URL('../node_modules/bootstrap-icons/font/bootstrap-icons.css', import.meta.url), 'utf8');

// class names built at runtime (`bi-arrow-${dir}`, 'bi-arrow-' + dir), with every value the code can give them
const DYNAMIC: Record<string, string[]> = { 'arrow-': ['up', 'down'] };
// names that appear in one file but are deliberately not drawn from the font: name -> that file
const NOT_ICONS: Record<string, string> = {
  // ShareButton inlines share.svg because blocker lists hide `.bi-share`; its comment names the class
  share: "ShareButton.svelte",
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(astro|svelte|[cm]?[jt]sx?|mdx?|json|html|css)$/.test(name) ? [p] : [];
  });
}

/** The codepoints a WOFF2 font's cmap maps to a glyph (format 4 and 12 subtables). */
function woff2Codepoints(buf: Buffer): Set<number> {
  expect(buf.toString('latin1', 0, 4)).toBe('wOF2');
  const numTables = buf.readUInt16BE(12);
  const compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => { let v = 0; for (;;) { const b = buf[at++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } };
  const tables: { tag: number; length: number }[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[at++];
    const tag = flags & 0x3f;
    if (tag === 0x3f) at += 4;
    const version = flags >> 6;
    const orig = base128();
    // glyf/loca are transformed at version 0; every other table at any version but 0
    const transformed = tag === 10 || tag === 11 ? version !== 3 : version !== 0;
    tables.push({ tag, length: transformed ? base128() : orig });
  }
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  let off = 0;
  for (const t of tables) { if (t.tag === 0) break; off += t.length; }
  expect(tables.some((t) => t.tag === 0), 'the font has a cmap').toBe(true);
  const cmap = data.subarray(off);
  const out = new Set<number>();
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

describe('Bootstrap Icons subset', () => {
  const { banner, base, codes } = parseUpstream(upstreamCss);
  const subset = new Map([...subsetCss.matchAll(/^\.bi-([a-z0-9-]+)::before \{ content: "\\([0-9a-f]+)"; \}$/gm)].map((m) => [m[1], m[2]]));

  it('has a rule for every icon class in src, and nothing else', () => {
    const used = new Set<string>();
    // the raw text, comments included: a name flagged by mistake fails here visibly, a missed one would not
    for (const file of [...sourceFiles(SRC), ...sourceFiles(PUBLIC_JS)]) {
      if (file.endsWith('bootstrap-icons-subset.css')) continue;
      for (const m of readFileSync(file, 'utf8').matchAll(/\bbi-([a-z0-9-]*)(\$\{|['"`]\s*\+)?/g)) {
        if (!m[2] && m[1] && !m[1].endsWith('-')) { if (!(Object.hasOwn(NOT_ICONS, m[1]) && file.endsWith(NOT_ICONS[m[1]]))) used.add(m[1]); continue; }
        expect(Object.hasOwn(DYNAMIC, m[1]), `${file}: bi-${m[1]}… is built at runtime; list its values in DYNAMIC`).toBe(true);
        for (const v of DYNAMIC[m[1]]) used.add(m[1] + v);
      }
    }
    expect([...used].filter((n) => !subset.has(n)), 'icons used in src but missing from the subset').toEqual([]);
    expect([...subset.keys()].sort()).toEqual([...used].sort());
    expect([...subset.keys()]).toEqual(ICONS);
  });

  it("keeps upstream's codepoints, base rule and license banner", () => {
    for (const [name, cp] of subset) expect(cp, name).toBe(codes.get(name));
    expect(subsetCss.startsWith(banner)).toBe(true);
    expect(subsetCss).toContain(base);
    expect(subsetCss).toContain('font-display: block;');
    expect(subsetCss).toContain('src: url("./bootstrap-icons-subset.woff2") format("woff2");');
  });

  it('ships a font with exactly those glyphs', () => {
    const cps = [...woff2Codepoints(subsetFont)].sort((a, b) => a - b);
    expect(cps).toEqual(ICONS.map((n) => parseInt(codes.get(n)!, 16)).sort((a, b) => a - b));
    expect(subsetFont.length).toBeLessThan(4096);
  });

  it('the cmap reader reads the full upstream font', () => {
    const full = woff2Codepoints(readFileSync(new URL('../node_modules/bootstrap-icons/font/fonts/bootstrap-icons.woff2', import.meta.url)));
    expect(full.size).toBe(codes.size);
    for (const cp of codes.values()) expect(full.has(parseInt(cp, 16))).toBe(true);
  });

  it('no page loads the full package', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => /bootstrap-icons\/font|assets\/css\/bootstrap-icons/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
