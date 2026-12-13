// Jack's ask (2026-12-13): the GP shield itself turns gold. Recolors the site's own shield
// (astro/public/assets/img/favicon.svg's embedded PNG, the header logo) blue -> gold in Chrome's canvas,
// keeping each pixel's lightness, so the dark navy becomes the AA gold #7d6e31 and the light blue bars
// the championship gold #b3a369. Writes shield/<variant>.png + .svg (the .svg wraps the PNG the way
// favicon.svg does) and shield/colors.json (the measured colors, for the contrast table).
// Run: node docs/mockups/gold-plus-badge/shield.mjs
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(join(execSync('npm root -g').toString().trim(), 'playwright-core'));
const here = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(here, '../../../astro/public/assets/img/favicon.svg'), 'utf8');
const src = svg.match(/xlink:href="(data:image\/png;base64,[^"]+)"/)[1];
mkdirSync(join(here, 'shield'), { recursive: true });

const browser = await chromium.launch({ executablePath: process.env.VISUAL_CHECK_EXECUTABLE ?? 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe' });
const page = await browser.newPage();
const out = await page.evaluate(async (src) => {
  const im = new Image(); im.src = src; await im.decode();
  const W = im.naturalWidth, H = im.naturalHeight;
  const rgb2hsl = (r, g, b) => { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; if (mx === mn) return [0, 0, l]; const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [h * 60, s, l]; };
  const hsl2rgb = (h, s, l) => { const k = (n) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l), f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)); return [f(0), f(8), f(4)].map((v) => Math.round(v * 255)); };
  const hex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  // target golds: #7d6e31 = hsl(47, .44, .34), #b3a369 = hsl(47, .33, .56)
  const sat = (l) => Math.max(0.3, Math.min(0.46, 0.44 + (0.33 - 0.44) * (l - 0.34) / 0.22));
  const variants = {
    flat: (h, s, l) => [47, sat(l), Math.max(0, l - 0.03)],
    // brighter, warmer "medal" gold: more saturation, a top-to-bottom sheen
    metal: (h, s, l, y) => [44, Math.min(0.62, sat(l) + 0.16), Math.max(0, Math.min(0.92, l + 0.0 - 0.10 * y / H))],
  };
  const res = {};
  for (const [name, fn] of Object.entries(variants)) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const x = c.getContext('2d'); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, W, H), p = d.data, hist = {}; const core = [];
    for (let i = 0; i < p.length; i += 4) {
      if (p[i + 3] < 8) continue;
      const [h, s, l] = rgb2hsl(p[i], p[i + 1], p[i + 2]);
      if (h < 185 || h > 250 || s < 0.15) { if (p[i + 3] > 250) { const k = hex([p[i], p[i + 1], p[i + 2]].map((v) => v & 0xf8)); hist[k] = (hist[k] || 0) + 1; } continue; }
      const [r, g, b] = hsl2rgb(...fn(h, s, l, Math.floor(i / 4 / W)));
      if (p[i + 3] > 250 && l < 0.4) core.push([r, g, b]);
      p[i] = r; p[i + 1] = g; p[i + 2] = b;
      if (p[i + 3] > 250) { const k = hex([r, g, b].map((v) => v & 0xf8)); hist[k] = (hist[k] || 0) + 1; }
    }
    x.putImageData(d, 0, 0);
    if (name === 'metal') {
      // 'plus': the metal shield with a "+" coin hanging off its top-right corner, clear of the letters (#7d6e31 coin, white "+": 5.1:1, white ring)
      const c2 = document.createElement('canvas'); c2.width = Math.round(W * 1.2); c2.height = H; // room for the coin past the rim
      const y = c2.getContext('2d'); y.drawImage(c, 0, 0);
      const cx = W * 1.04, cy = H * 0.13, r = W * 0.16, t = r * 0.2, a = r * 0.58;
      y.beginPath(); y.arc(cx, cy, r, 0, 2 * Math.PI); y.fillStyle = '#ffffff'; y.fill();
      y.beginPath(); y.arc(cx, cy, r * 0.84, 0, 2 * Math.PI); y.fillStyle = '#7d6e31'; y.fill();
      y.fillStyle = '#ffffff'; y.fillRect(cx - a, cy - t, 2 * a, 2 * t); y.fillRect(cx - t, cy - a, 2 * t, 2 * a);
      res.plus = { url: c2.toDataURL('image/png'), top: [] };
    }
    // the navy's lightest 2% after recoloring: the worst-case letter and rim color
    const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
    core.sort((a, b) => lum(a) - lum(b));
    const worstDark = hex(core[Math.floor(core.length * 0.98)]);
    res[name] = { url: c.toDataURL('image/png'), top: Object.entries(hist).sort((a, b) => b[1] - a[1]).slice(0, 6), worstDark };
    if (res.plus && !res.plus.worstDark) res.plus.worstDark = worstDark;
  }
  return { W, H, res };
}, src);
await browser.close();

const colors = {}, worst = {};
for (const [name, { url, top, worstDark }] of Object.entries(out.res)) {
  writeFileSync(join(here, 'shield', `gp-shield-gold-${name}.png`), Buffer.from(url.split(',')[1], 'base64'));
  // the plus PNG is 1.2x wider (the coin): widen the wrapper to match, or the coin is squeezed
  const filled = svg.replace(src, url);
  const wrap = name === 'plus' ? filled.replaceAll('width="687"', 'width="824"').replace('viewBox="0 0 687 878"', 'viewBox="0 0 824 878"') : filled;
  writeFileSync(join(here, 'shield', `gp-shield-gold-${name}.svg`), wrap);
  colors[name] = top; worst[name] = worstDark;
}
writeFileSync(join(here, 'shield', 'colors.json'), JSON.stringify({ size: [out.W, out.H], worstDark: worst, colors }, null, 1));
console.log(JSON.stringify(worst));
