// Writes artifact/index.html: the review page for the owner and Jack (published as a claude.ai artifact
// with shots/*.png beside it). Run after build.mjs and shoot.mjs (shots into ./shots).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VARIANTS } from './badges.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const contrast = JSON.parse(readFileSync(join(here, 'contrast.json'), 'utf8'));
const letter = { pill: 'A pill', outline: 'B outline', mark: 'C mark' };
const SCENES = [['header', 'Menu entry, in place of “ (Plus)”'], ['card', 'Plus card (/pricing) and the paywall box'], ['hero', '/plus page heading']];
const img = (f, alt) => `<a href="shots/${f}.png" target="_blank" rel="noopener"><img src="shots/${f}.png" alt="${alt}" loading="lazy"></a>`;
const pair = (k, s, dev) => `<div class="pair">${['light', 'dark'].map((m) => `<figure>${img(`${k}-${s}-${dev}-${m}`, `${k} ${s} ${dev} ${m}`)}<figcaption>${dev === 'mobile' ? '375 px' : '1280 px'}, ${m}</figcaption></figure>`).join('')}</div>`;

const section = ([k, v]) => `
<section id="${k}">
  <h2>${v.name}</h2>
  <p>${v.blurb}</p>
  ${img(`${k}-specimen`, `${v.name} at 14, 20, 40 and 72 px, light and dark`)}
  <p class="cap">14, 20, 40 and 72 px tall, on the site's light and dark page colors.</p>
  <ul class="aa">${contrast.filter((c) => c.variant === letter[k]).map((c) => `<li><b>${c.ratio}:1</b> ${c.pair} <span>(needs ${c.min}:1)</span></li>`).join('')}</ul>
  ${SCENES.map(([s, label]) => `<h3>${label}</h3>${pair(k, s, 'mobile')}${pair(k, s, 'desktop')}`).join('')}
</section>`;

const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Gold GP+ badge options</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Chivo:wght@400;700&display=swap" rel="stylesheet">
<style>
:root { --bg: #ffffff; --fg: #1b1b1b; --mute: #5c5f62; --gold: #b3a369; --ink: #7d6e31; --line: #e4e1d6; --band: #f6f3ea; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg: #181a1b; --fg: #e8e6e3; --mute: #a9a59d; --ink: #c9b46b; --line: #34352f; --band: #22231f; } }
:root[data-theme="dark"] { --bg: #181a1b; --fg: #e8e6e3; --mute: #a9a59d; --ink: #c9b46b; --line: #34352f; --band: #22231f; }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.5 Chivo, Arial, sans-serif; }
header, section, footer { max-width: 1240px; margin: 0 auto; padding: 0 16px; }
.top { background: var(--gold); color: #1b1b1b; }
.top header { padding-top: 28px; padding-bottom: 24px; }
h1 { font-size: clamp(32px, 6vw, 48px); line-height: 1.05; margin: 0 0 10px; }
.top p { margin: 0 0 6px; max-width: 70ch; }
nav { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
nav a { color: #1b1b1b; background: #fff8; border: 1.5px solid #7d6e31; border-radius: 22px; padding: 10px 16px; text-decoration: none; font-weight: 700; min-height: 44px; }
nav a:focus-visible, a:focus-visible { outline: 3px solid var(--ink); outline-offset: 2px; }
.compare { background: var(--band); border-bottom: 1px solid var(--line); }
.compare section { padding-top: 18px; padding-bottom: 18px; }
.compare h2 { font-size: 20px; margin: 0 0 8px; }
.row { display: grid; gap: 6px; margin: 10px 0 16px; }
.row img { max-width: 460px; }
@media (min-width: 700px) { .row { grid-template-columns: minmax(0, 10rem) minmax(0, 1fr); align-items: center; } }
section[id] > a > img[alt*="72 px"] { max-width: 460px; }
.row b { color: var(--ink); }
img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: 6px; }
section[id] { padding-top: 28px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
section h2 { font-size: 28px; line-height: 1.1; margin: 0 0 6px; color: var(--ink); }
h3 { font-size: 17px; margin: 22px 0 8px; }
.cap, figcaption, .aa span { color: var(--mute); font-size: 13px; }
.aa { padding-left: 18px; margin: 10px 0; font-size: 15px; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
figure { margin: 0; }
footer { padding-top: 20px; padding-bottom: 40px; color: var(--mute); font-size: 14px; }
footer code { font-size: 13px; }
</style></head><body>
<div class="top"><header>
  <h1>Three gold GP+ badges for Plus</h1>
  <p>Pick one for Game on Paper Plus. Each replaces the “ (Plus)” text in the menus and heads the Plus card and the /plus page. All three use the site's own gold (the championship pages' #b3a369, with #7d6e31 where gold is text on white) and pass WCAG AA in light and dark.</p>
  <p>Mockups only: nothing is built or live. Tap any screenshot for full size.</p>
  <nav>${Object.entries(VARIANTS).map(([k, v]) => `<a href="#${k}">${v.name}</a>`).join('')}<a href="#today">Today</a></nav>
</header></div>
<div class="compare"><section>
  <h2>Side by side, menu size to hero size</h2>
  ${Object.entries(VARIANTS).map(([k, v]) => `<div class="row"><b>${v.name}</b>${img(`${k}-specimen`, v.name)}</div>`).join('')}
</section></div>
${Object.entries(VARIANTS).map(section).join('')}
<section id="today">
  <h2>Today, for comparison</h2>
  <p>The menu marks a Plus page with the text “ (Plus)”, and the card and page carry no mark.</p>
  ${pair('today', 'header', 'mobile')}${pair('today', 'header', 'desktop')}
</section>
<footer>
  <p>How these were made: a static copy of the site's header, the /pricing Plus card, the Plus paywall box and the /plus page heading, styled by the site's own CSS (Bootstrap 5.0.2, base.css, nav-header.css, dark-game.css), shot in Chrome at 375 and 1280 px with light and dark emulated. Prices shown are the planned $55 a year and $6 a month. Contrast is WCAG 2.x, computed from the hex values.</p>
  <p>Sources: <code>docs/mockups/gold-plus-badge/</code> on branch <code>claude/gold-plus-badge-mockup-b49f4c</code> (badges.mjs holds the three SVGs).</p>
</footer>
</body></html>`;
mkdirSync(join(here, 'artifact'), { recursive: true });
writeFileSync(join(here, 'artifact', 'index.html'), html);
console.log('wrote artifact/index.html');
