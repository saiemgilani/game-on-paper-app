// Write public/assets/fonts/chivo/Chivo-{Regular,Bold}.woff2 from the TTFs next to them.
// Every page preloads both faces (src/middleware.ts FONT_PRELOAD_LINK); as TTF they were 57.6 KB and 51.4 KB,
// as WOFF2 23.3 KB and 20.9 KB. The conversion is lossless: fontTools keeps every table, glyph outline and
// hinting instruction; only head.flags gains bit 11 (lossless WOFF2 transform) and head's checksum follows.
// The TTFs stay: they are the @font-face fallback source and scripts/chivo-fallback-faces.mjs measures them.
//
//   node scripts/chivo-woff2.mjs [--python <python with fonttools[woff]>] [--check]
//
// Made with fonttools 4.69.1 and brotli 1.2.1; another version can encode the same font into different bytes,
// which --check reports as stale. test/chivoWoff2.test.ts checks the tables against the TTFs without Python.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));
export const CHIVO = join(ASTRO, 'public', 'assets', 'fonts', 'chivo');
export const FACES = ['Chivo-Regular', 'Chivo-Bold'];

// recalcTimestamp=False keeps head.modified, so the output depends only on the TTF
const CONVERT = `import sys
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1], recalcTimestamp=False)
f.flavor = 'woff2'
f.save(sys.argv[2])`;

function convert(python, ttf) {
  const dir = mkdtempSync(join(tmpdir(), 'chivo-woff2-'));
  try {
    const out = join(dir, 'out.woff2');
    execFileSync(python, ['-c', CONVERT, ttf, out], { stdio: ['ignore', 'inherit', 'inherit'] });
    return readFileSync(out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { values: opt } = parseArgs({ options: { python: { type: 'string', default: 'python' }, check: { type: 'boolean', default: false } } });
  const stale = [];
  for (const face of FACES) {
    const woff2 = convert(opt.python, join(CHIVO, `${face}.ttf`));
    const path = join(CHIVO, `${face}.woff2`);
    if (opt.check) {
      let current = null;
      try { current = readFileSync(path); } catch { /* missing */ }
      if (!current?.equals(woff2)) stale.push(path);
    } else {
      writeFileSync(path, woff2);
      console.log(`${path}: ${woff2.length} B`);
    }
  }
  if (stale.length) { console.error(`stale: ${stale.join(', ')}`); process.exit(1); }
  if (opt.check) console.log('Chivo WOFF2 files are current');
}
