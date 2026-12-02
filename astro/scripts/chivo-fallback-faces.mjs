// Generate the metric-matched "Chivo Fallback" / "Chivo Fallback Roboto" @font-face rules in nav-header.css and
// index.css. Text laid out before Chivo arrives uses these faces; when each matches Chivo's width, the swap moves
// nothing (phone CLS). A single scale per face can only match an average, and Chivo differs from Arial very unevenly
// (0.95x in capitals, 1.09x in lowercase, 1.11x in digits, 0.79x in %), so each weight is split by unicode-range into
// lowercase (plus every glyph without a face of its own), capitals, digits, and the punctuation numbers use, grouped
// where their ratios agree within 5%.
//
//   node scripts/chivo-fallback-faces.mjs --arial <Arial.ttf> --arial-bold <Arial Bold.ttf> \
//     --roboto <Roboto-Regular.ttf> --roboto-bold <Roboto-Bold.ttf> [--write]
//
// Liberation Sans is metric-identical to Arial, so either measures the same. Prints the rules; --write replaces the
// block in both stylesheets (from its comment to `.blog-header {`). Needs playwright-core and Chrome (scripts/lib/browser.mjs).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { loadChromium, launchOptions } from './lib/browser.mjs';

const { values: opt } = parseArgs({ options: {
  arial: { type: 'string' }, 'arial-bold': { type: 'string' }, roboto: { type: 'string' }, 'roboto-bold': { type: 'string' },
  write: { type: 'boolean', default: false },
} });
for (const k of ['arial', 'arial-bold', 'roboto', 'roboto-bold']) if (!opt[k]) { console.error(`--${k} <font file> is required`); process.exit(2); }
const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));
const CHIVO = join(ASTRO, 'public', 'assets', 'fonts', 'chivo');

const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', LOWER = 'abcdefghijklmnopqrstuvwxyz', DIGITS = '0123456789';
// the punctuation numbers and stat lines use, each a candidate face of its own
const PUNCT = ' %.,/:+-−·±()';
// English letter frequency (%), weighting the lowercase face
const FREQ = { a: 8.2, b: 1.5, c: 2.8, d: 4.3, e: 12.7, f: 2.2, g: 2, h: 6.1, i: 7, j: 0.15, k: 0.77, l: 4, m: 2.4, n: 6.7, o: 7.5, p: 1.9, q: 0.095, r: 6, s: 6.3, t: 9.1, u: 2.8, v: 0.98, w: 2.4, x: 0.15, y: 2, z: 0.074 };
// a fallback that ever shows should not draw a glyph more than 1.5x its size (the slash is 2.16x Arial's)
const CAP = 1.5, TOL = 1.05;
// Chivo's ascent and descent (em); each face's overrides are these over its scale, so all keep Chivo's line box
const ASCENT = 0.94, DESCENT = 0.25;

const data = (p) => `url(data:font/ttf;base64,${readFileSync(p).toString('base64')})`;
const css = [['C', 400, join(CHIVO, 'Chivo-Regular.ttf')], ['C', 700, join(CHIVO, 'Chivo-Bold.ttf')],
  ['A', 400, opt.arial], ['A', 700, opt['arial-bold']], ['R', 400, opt.roboto], ['R', 700, opt['roboto-bold']]]
  .map(([f, w, p]) => `@font-face{font-family:${f};src:${data(p)};font-weight:${w}}`).join('');
const chromium = await loadChromium();
const browser = await chromium.launch(launchOptions());
const page = await browser.newPage();
await page.setContent(`<style>${css}</style>`);
const W = await page.evaluate(async (chars) => {
  for (const f of ['C', 'A', 'R']) for (const w of [400, 700]) await document.fonts.load(`${w} 100px ${f}`);
  const c = document.createElement('canvas').getContext('2d'); const r = {};
  for (const f of ['C', 'A', 'R']) for (const w of [400, 700]) { c.font = `${w} 1000px ${f}`; for (const ch of chars) r[`${f}${w}${ch}`] = c.measureText(ch).width; }
  return r;
}, UPPER + LOWER + DIGITS + PUNCT);
await browser.close();

const hex = (n) => n.toString(16).toUpperCase().padStart(4, '0');
const ranges = (chars) => {
  const cps = [...new Set([...chars].map((c) => c.codePointAt(0)))].sort((a, b) => a - b); const out = [];
  for (let i = 0; i < cps.length;) { let j = i; while (j + 1 < cps.length && cps[j + 1] === cps[j] + 1) j++;
    out.push(i === j ? `U+${hex(cps[i])}` : `U+${hex(cps[i])}-${hex(cps[j])}`); i = j + 1; }
  return out.join(', ');
};
const name = (ch) => ch === ' ' ? 'space' : /[\x21-\x7e]/.test(ch) ? ch : `U+${hex(ch.codePointAt(0))}`;
const pct = (x) => `${(x * 100).toFixed(2)}%`;
const SRC = {
  A: { 400: 'local("Arial"), local("ArialMT"), local("Liberation Sans"), local("LiberationSans")', 700: 'local("Arial Bold"), local("Arial-BoldMT"), local("Liberation Sans Bold"), local("LiberationSans-Bold")' },
  R: { 400: 'local("Roboto"), local("Roboto-Regular")', 700: 'local("Roboto Bold"), local("Roboto-Bold")' },
};
const FAMILY = { A: 'Chivo Fallback', R: 'Chivo Fallback Roboto' };
let faces = '';
for (const f of ['A', 'R']) for (const w of [400, 700]) {
  const wsum = (chars, wt) => [...chars].reduce((s, ch) => s + W[`C${w}${ch}`] * wt(ch), 0) / [...chars].reduce((s, ch) => s + W[`${f}${w}${ch}`] * wt(ch), 0);
  const list = [{ label: 'lowercase and every glyph without a face below', range: null, scale: wsum(LOWER, (c) => FREQ[c]) },
    { label: 'capitals', range: ranges(UPPER), scale: wsum(UPPER, () => 1) },
    { label: 'digits', range: ranges(DIGITS), scale: wsum(DIGITS, () => 1) }];
  // punctuation, sorted by ratio; a group grows while its largest ratio is within TOL of its smallest
  const ps = [...PUNCT].map((ch) => ({ ch, r: Math.min(W[`C${w}${ch}`] / W[`${f}${w}${ch}`], CAP) })).sort((a, b) => a.r - b.r);
  let group = [];
  const flush = () => { if (!group.length) return; const chars = group.map((x) => x.ch).join('');
    list.push({ label: [...chars].map(name).join(' '), range: ranges(chars), scale: Math.min(wsum(chars, () => 1), CAP) }); group = []; };
  for (const x of ps) { if (group.length && x.r / group[0].r > TOL) flush(); group.push(x); }
  flush();
  for (const x of list) {
    faces += `@font-face {\n  font-family: "${FAMILY[f]}";\n  src: ${SRC[f][w]};\n  font-weight: ${w};\n` +
      (x.range ? `  unicode-range: ${x.range}; /* ${x.label} */\n` : `  /* ${x.label} */\n`) +
      `  size-adjust: ${pct(x.scale)};\n  ascent-override: ${pct(ASCENT / x.scale)};\n  descent-override: ${pct(DESCENT / x.scale)};\n  line-gap-override: 0%;\n}\n\n`;
  }
}

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 12);
const inputs = [['Chivo-Regular', join(CHIVO, 'Chivo-Regular.ttf')], ['Chivo-Bold', join(CHIVO, 'Chivo-Bold.ttf')], ['Arial', opt.arial],
  ['Arial Bold', opt['arial-bold']], ['Roboto', opt.roboto], ['Roboto Bold', opt['roboto-bold']]].map(([n, p]) => `${n} ${sha(p)}`).join(', ');
const COMMENT = `/* "Chivo Fallback": the local Arial (or its metric twin Liberation Sans), scaled to take Chivo's room glyph class by
   glyph class, so text laid out before Chivo arrives (font-display auto lays it out in the fallback, invisible, for up to
   3s) wraps where Chivo will and the swap moves nothing. One scale per face can only match an average, and the classes
   differ: Chivo is 0.95x Arial in capitals but 1.09x in lowercase, 1.11x in digits, 0.79x in % and 0.72x in the middle
   dot, so a basketball stat line ("1,297/3,061 FG", middle dot, "42.4% FG%" ...) ran 10% wider in the fallback and lost
   a line on the swap. Each weight is split by unicode-range into lowercase (plus every glyph without a face of its own,
   declared first: the last-declared face that covers a glyph wins), capitals, digits, and the punctuation numbers use
   (space . , : % / + - U+2212 U+00B7 U+00B1 ( )), grouped where their ratios agree within 5%. size-adjust is Chivo's
   advance width over the fallback's, measured in Chrome (lowercase weighted by English letter frequency, the other
   classes evenly), capped at 150%: the slash is 2.16x, and a fallback that ever shows should not draw it twice Chivo's
   height. The ascent and descent overrides are Chivo's own 0.94 / 0.25 em over the scale, so every face keeps Chivo's
   line box where they are supported (Chrome, Firefox; Safari ignores them, and with a fixed line-height lays a line out
   on its first font's metrics anyway). The space's face is the "first available font", so during the fallback ch units
   resolve to its scaled "0" (0.48em, Chivo's is 0.62em): a ch width moves at the swap. Generated by
   scripts/chivo-fallback-faces.mjs (regenerate there, never by hand) from these fonts, by sha256:
   ${inputs}.
   "Chivo Fallback Roboto" is the same for Android, which ships Roboto and no Arial: next in each stack, so used only
   where neither Arial nor Liberation Sans is installed. */
`;
const END = '/* end of the generated "Chivo Fallback" faces */';
const block = COMMENT + faces + END + '\n';
if (!opt.write) { process.stdout.write(block); process.exit(0); }
for (const file of ['nav-header.css', 'index.css']) {
  const path = join(ASTRO, 'public', 'assets', 'css', file);
  const src = readFileSync(path, 'utf8');
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const start = src.indexOf('/* "Chivo Fallback": the local Arial');
  const endAt = src.indexOf(END, start);
  if (start < 0 || endAt < 0) throw new Error(`${file}: the generated block (its comment through "${END}") was not found`);
  const end = endAt + END.length + (src.startsWith('\r\n', endAt + END.length) ? 2 : src.startsWith('\n', endAt + END.length) ? 1 : 0);
  // only comments and @font-face rules may be replaced: anything else in the span is someone's rule
  const rest = src.slice(start, end).replace(/\/\*[^]*?\*\//g, '').replace(/@font-face\s*\{[^}]*\}/g, '').trim();
  if (rest) throw new Error(`${file}: the generated block holds more than faces, refusing to overwrite: ${rest.slice(0, 120)}`);
  writeFileSync(path, src.slice(0, start) + block.replace(/\n/g, eol) + src.slice(end));
  console.log(`${file}: ${(block.match(/@font-face/g) ?? []).length} faces`);
}
