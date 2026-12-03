import { brotliDecompressSync } from 'node:zlib';

// A small WOFF2 reader for the font tests (bootstrapIconsSubset, chivoWoff2): the table directory, the Brotli stream,
// and each table's bytes. glyf/loca are stored transformed (WOFF2 section 5); for those it returns the transformed
// bytes and marks them, which is enough to read the glyf stream header.

// WOFF2's known-tag table, by the 6-bit index in each directory entry's flags
const KNOWN = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep',
  'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS',
  'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln',
  'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf',
  'Silf', 'Glat', 'Gloc', 'Feat', 'Sill'];

export interface Woff2Table { data: Buffer; transformed: boolean }
export interface Woff2 { flavor: number; tables: Map<string, Woff2Table> }

/** Parses a WOFF2, throwing on a bad signature, a header length that isn't the file's, or a stream of the wrong size. */
export function readWoff2(buf: Buffer): Woff2 {
  if (buf.toString('latin1', 0, 4) !== 'wOF2') throw new Error('not a WOFF2');
  if (buf.readUInt32BE(8) !== buf.length) throw new Error(`header length ${buf.readUInt32BE(8)} != file size ${buf.length}`);
  const flavor = buf.readUInt32BE(4), numTables = buf.readUInt16BE(12), compressedSize = buf.readUInt32BE(20);
  let at = 48;
  const base128 = () => { let v = 0; for (;;) { const b = buf[at++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } };
  const dir: { tag: string; length: number; transformed: boolean }[] = [];
  for (let i = 0; i < numTables; i++) {
    const flags = buf[at++];
    let tag = KNOWN[flags & 0x3f];
    if ((flags & 0x3f) === 0x3f) { tag = buf.toString('latin1', at, at + 4); at += 4; }
    const version = flags >> 6, orig = base128();
    // glyf/loca are transformed at version 0; every other table at any version but 0
    const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
    dir.push({ tag, length: transformed ? base128() : orig, transformed });
  }
  // the decompressed stream holds the tables back to back, in directory order, unpadded
  const data = brotliDecompressSync(buf.subarray(at, at + compressedSize));
  const total = dir.reduce((s, t) => s + t.length, 0);
  if (data.length !== total) throw new Error(`stream is ${data.length} B, tables add up to ${total} B`);
  const tables = new Map<string, Woff2Table>();
  let off = 0;
  for (const t of dir) { tables.set(t.tag, { data: data.subarray(off, off + t.length), transformed: t.transformed }); off += t.length; }
  return { flavor, tables };
}

/** An untransformed table's bytes (throws if it is missing or stored transformed). */
export function table(font: Woff2, tag: string): Buffer {
  const t = font.tables.get(tag);
  if (!t) throw new Error(`no ${tag} table`);
  if (t.transformed) throw new Error(`${tag} is stored transformed`);
  return t.data;
}
