import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHIVO, FACES } from '../scripts/chivo-woff2.mjs';
import { readWoff2, table } from './helpers/woff2';

// Every page preloads Chivo Regular and Bold. They ship as WOFF2 (scripts/chivo-woff2.mjs): 44 KB instead of 109 KB.
// The conversion must be lossless, so each WOFF2 is decoded here and compared with its TTF: every table byte for
// byte except glyf/loca and head. WOFF2 stores glyf/loca transformed: here their stream header is checked against
// maxp/head, and scripts/chivo-woff2.mjs reloads every WOFF2 it writes and compares each glyph's outline, flags,
// components and instructions with the TTF. head's flags gain bit 11 and its checksum follows.

/** A TTF's tables by tag. */
function sfntTables(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  for (let i = 0; i < buf.readUInt16BE(4); i++) {
    const rec = 12 + i * 16;
    const off = buf.readUInt32BE(rec + 8), len = buf.readUInt32BE(rec + 12);
    out.set(buf.toString('latin1', rec, rec + 4), buf.subarray(off, off + len));
  }
  return out;
}

const css = (file: string) => readFileSync(new URL(`../public/assets/css/${file}`, import.meta.url), 'utf8');

describe('Chivo WOFF2', () => {
  for (const face of FACES) {
    const ttf = readFileSync(join(CHIVO, `${face}.ttf`));
    const woff2 = readFileSync(join(CHIVO, `${face}.woff2`));
    const t = sfntTables(ttf), font = readWoff2(woff2), w = font.tables;

    it(`${face}: the same tables, all but glyf/loca/head byte for byte`, () => {
      expect(font.flavor).toBe(ttf.readUInt32BE(0)); // the sfnt version the WOFF2 decodes to
      expect([...w.keys()].sort()).toEqual([...t.keys()].sort());
      for (const [tag, data] of t) {
        if (tag === 'glyf' || tag === 'loca' || tag === 'head') continue;
        expect(Buffer.compare(table(font, tag), data), tag).toBe(0);
      }
    });

    it(`${face}: the transformed glyf stream holds every glyph, with the TTF's loca format`, () => {
      const glyf = w.get('glyf')!;
      expect(glyf.transformed).toBe(true);
      expect(w.get('loca')!.transformed).toBe(true);
      // transformed glyf header: reserved, optionFlags, numGlyphs, indexFormat (WOFF2 section 5.1)
      expect(glyf.data.readUInt16BE(4)).toBe(t.get('maxp')!.readUInt16BE(4));
      expect(glyf.data.readUInt16BE(6)).toBe(t.get('head')!.readInt16BE(50));
    });

    it(`${face}: head differs only in the lossless-transform flag and the checksum`, () => {
      const a = t.get('head')!, b = table(font, 'head');
      expect(b.length).toBe(a.length);
      expect(b.readUInt16BE(16)).toBe(a.readUInt16BE(16) | 0x0800); // flags: bit 11 set
      const blank = (h: Buffer) => { const c = Buffer.from(h); c.writeUInt32BE(0, 8); c.writeUInt16BE(0, 16); return c; };
      expect(Buffer.compare(blank(b), blank(a))).toBe(0); // everything else, head.modified included
    });

    it(`${face}: is well under half the TTF`, () => {
      expect(woff2.length).toBeLessThan(ttf.length * 0.45);
    });
  }

  it('each stylesheet fetches the WOFF2 first and keeps the TTF of the same face as the fallback', () => {
    for (const file of ['base.css', 'index.css', 'nav-header.css']) {
      const srcs = [...css(file).matchAll(/font-family: ['"]Chivo['"];\r?\n\s*src: ([^;]+);/g)].map((m) => m[1]);
      expect(srcs, file).toEqual(FACES.map((f) =>
        `url('../fonts/chivo/${f}.woff2') format('woff2'), url('../fonts/chivo/${f}.ttf') format('truetype')`));
    }
  });
});
