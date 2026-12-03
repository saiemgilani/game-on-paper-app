import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ICONS, parseUpstream, RESERVE } from '../scripts/bootstrap-icons-subset.mjs';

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

/** A WOFF2 font's tables by known-tag index (0 cmap, 1 head, 2 hhea, 3 hmtx, ...); a transformed table maps to null. */
function woff2Tables(buf: Buffer): Map<number, Buffer | null> {
  expect(buf.toString('latin1', 0, 4)).toBe('wOF2');
  const numTables = buf.readUInt16BE(12);
  const compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => { let v = 0; for (;;) { const b = buf[at++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } };
  const dir: { tag: number; length: number; transformed: boolean }[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[at++];
    const tag = flags & 0x3f;
    if (tag === 0x3f) at += 4;
    const version = flags >> 6;
    const orig = base128();
    // glyf/loca are transformed at version 0; every other table at any version but 0
    const transformed = tag === 10 || tag === 11 ? version !== 3 : version !== 0;
    dir.push({ tag, length: transformed ? base128() : orig, transformed });
  }
  // the decompressed stream holds the tables back to back, in directory order, unpadded
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  const out = new Map<number, Buffer | null>();
  let off = 0;
  for (const t of dir) { out.set(t.tag, t.transformed ? null : data.subarray(off, off + t.length)); off += t.length; }
  return out;
}

/** Each glyph's advance width over the em. hmtx lists numberOfHMetrics advances; later glyphs repeat the last. */
function woff2Advances(buf: Buffer): number[] {
  const t = woff2Tables(buf);
  const [head, hhea, hmtx, maxp] = [t.get(1), t.get(2), t.get(3), t.get(4)];
  expect(head && hhea && hmtx && maxp, 'head, hhea, maxp and an untransformed hmtx').toBeTruthy();
  const upm = head!.readUInt16BE(18), metrics = hhea!.readUInt16BE(34);
  return Array.from({ length: maxp!.readUInt16BE(4) }, (_, g) => hmtx!.readUInt16BE(Math.min(g, metrics - 1) * 4) / upm);
}

/** The codepoints a WOFF2 font's cmap maps to a glyph (format 4 and 12 subtables). */
function woff2Codepoints(buf: Buffer): Set<number> {
  const cmap = woff2Tables(buf).get(0);
  expect(cmap, 'the font has an untransformed cmap').toBeTruthy();
  if (!cmap) return new Set();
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

  it('reserves each icon its exact width before the font arrives', () => {
    // min-width: 1em changes nothing once the font is in only if every icon glyph advances exactly 1em
    // (glyph 0 is .notdef, which no codepoint maps to)
    const advances = woff2Advances(subsetFont);
    expect(advances).toHaveLength(ICONS.length + 1);
    expect(new Set(advances.slice(1))).toEqual(new Set([1]));
    expect(subsetCss).toContain(RESERVE);
    // after the base rule, so it applies to the same selectors
    expect(subsetCss.indexOf(RESERVE)).toBeGreaterThan(subsetCss.indexOf(base));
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
