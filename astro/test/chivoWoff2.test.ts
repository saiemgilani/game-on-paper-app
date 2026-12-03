import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { CHIVO, FACES } from '../scripts/chivo-woff2.mjs';

// Every page preloads Chivo Regular and Bold. They ship as WOFF2 (scripts/chivo-woff2.mjs): 44 KB instead of 109 KB.
// The conversion must be lossless, so each WOFF2 is decoded here and compared with its TTF: every table byte for
// byte except glyf/loca (WOFF2 stores those transformed; fontTools checks their outlines and hinting when generating)
// and head, whose flags gain bit 11 and whose checksum follows.

// WOFF2's known-tag table, by the 6-bit index in each directory entry's flags
const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS',
  'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln',
  'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf',
  'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

/** A WOFF2's tables by tag; a transformed table maps to null. */
function woff2Tables(buf: Buffer): Map<string, Buffer | null> {
  expect(buf.toString('latin1', 0, 4)).toBe('wOF2');
  const numTables = buf.readUInt16BE(12), compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => { let v = 0; for (;;) { const b = buf[at++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } };
  const dir: { tag: string; length: number; transformed: boolean }[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[at++];
    let tag = KNOWN[flags & 0x3f];
    if ((flags & 0x3f) === 0x3f) { tag = buf.toString('latin1', at, at + 4); at += 4; }
    const version = flags >> 6, orig = base128();
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    dir.push({ tag, length: transformed ? base128() : orig, transformed });
  }
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  const out = new Map<string, Buffer | null>();
  let off = 0;
  for (const t of dir) { out.set(t.tag, t.transformed ? null : data.subarray(off, off + t.length)); off += t.length; }
  return out;
}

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
    const t = sfntTables(ttf), w = woff2Tables(woff2);

    it(`${face}: the same tables, all but glyf/loca/head byte for byte`, () => {
      expect([...w.keys()].sort()).toEqual([...t.keys()].sort());
      for (const [tag, data] of t) {
        if (tag === 'glyf' || tag === 'loca' || tag === 'head') continue;
        expect(w.get(tag), tag).not.toBeNull();
        expect(Buffer.compare(w.get(tag)!, data), tag).toBe(0);
      }
      expect(w.get('glyf')).toBeNull(); // stored transformed, as WOFF2 does
    });

    it(`${face}: head differs only in the lossless-transform flag and the checksum`, () => {
      const a = t.get('head')!, b = w.get('head')!;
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
