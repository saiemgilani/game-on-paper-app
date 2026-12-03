// Write public/assets/fonts/chivo/Chivo-{Regular,Bold}.woff2 from the TTFs next to them.
// Every page preloads both faces (src/middleware.ts FONT_PRELOAD_LINK); as TTF they were 57.6 KB and 51.4 KB,
// as WOFF2 23.3 KB and 20.9 KB. The conversion is lossless: fontTools keeps every table, glyph outline and
// hinting instruction; only head.flags gains bit 11 (lossless WOFF2 transform) and head's checksum follows.
// The TTFs stay: they are the @font-face fallback source and scripts/chivo-fallback-faces.mjs measures them.
//
//   node scripts/chivo-woff2.mjs [--python <python with fonttools[woff]>] [--check]
//
// Made with fonttools 4.69.1 and brotli 1.2.1; another version can encode the same font into different bytes,
// which --check reports as stale. --check is a local tool, not a CI gate: CI runs test/chivoWoff2.test.ts, which
// checks the WOFF2s against the TTFs without Python.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));
export const CHIVO = join(ASTRO, 'public', 'assets', 'fonts', 'chivo');
export const FACES = ['Chivo-Regular', 'Chivo-Bold'];

// recalcTimestamp=False keeps head.modified, so the output depends only on the TTF. The WOFF2 is then reloaded and
// every glyph compared with the TTF's (contours, flags, components, instructions); any difference exits 3.
const CONVERT = `import sys
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1], recalcTimestamp=False)
f.flavor = 'woff2'
f.save(sys.argv[2])
a, b = TTFont(sys.argv[1]), TTFont(sys.argv[2])
if a.getGlyphOrder() != b.getGlyphOrder():
    sys.exit('glyph order differs')
ga, gb = a['glyf'], b['glyf']
def key(g, glyf):
    prog = g.program.getBytecode() if hasattr(g, 'program') else b''
    if g.numberOfContours > 0:
        return (g.numberOfContours, list(g.coordinates), list(g.flags), g.endPtsOfContours, prog)
    if g.numberOfContours < 0:
        return (g.numberOfContours, [(c.glyphName, c.x, c.y, c.flags) for c in g.components], prog)
    return (0,)
bad = [n for n in a.getGlyphOrder() if key(ga[n], ga) != key(gb[n], gb)]
if bad:
    print('glyphs differ after the WOFF2 round trip:', ' '.join(bad[:10]), file=sys.stderr)
    sys.exit(3)`;

function convert(python, ttf) {
  const dir = mkdtempSync(join(tmpdir(), 'chivo-woff2-'));
  try {
    const out = join(dir, 'out.woff2');
    try {
      execFileSync(python, ['-I', '-c', CONVERT, ttf, out], { stdio: ['ignore', 'inherit', 'inherit'] });
    } catch (e) {
      const why = e.code === 'ENOENT' ? `no Python at "${python}"` : `the conversion failed (exit ${e.status})`;
      console.error(`${ttf}: ${why}. Pass --python <a python with fontTools>, e.g. after uv pip install "fonttools[woff]==4.69.1".`);
      process.exit(1);
    }
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { values: opt } = parseArgs({ options: { python: { type: 'string', default: 'python' }, check: { type: 'boolean', default: false } } });
  // convert (and verify) both faces before writing either; each write goes to a temp file, then is renamed over
  const out = FACES.map((face) => ({ path: join(CHIVO, `${face}.woff2`), woff2: convert(opt.python, join(CHIVO, `${face}.ttf`)) }));
  const stale = [];
  for (const { path, woff2 } of out) {
    if (opt.check) {
      let current = null;
      try { current = readFileSync(path); } catch { /* missing */ }
      if (!current?.equals(woff2)) stale.push(path);
    } else {
      writeFileSync(`${path}.tmp`, woff2);
      renameSync(`${path}.tmp`, path);
      console.log(`${path}: ${woff2.length} B`);
    }
  }
  if (stale.length) { console.error(`stale: ${stale.join(', ')}`); process.exit(1); }
  if (opt.check) console.log('Chivo WOFF2 files are current');
}
