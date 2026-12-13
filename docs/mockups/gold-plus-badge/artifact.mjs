// Writes artifact/index.html: the review page for the owner and Jack (published as a claude.ai artifact
// with shots/*.png beside it). Run after shield.mjs, build.mjs and shoot.mjs (shots into ./artifact/shots).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VARIANTS, SHIELDS } from './badges.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const contrast = JSON.parse(readFileSync(join(here, 'contrast.json'), 'utf8'));
const letter = { pill: 'A pill', outline: 'B outline', mark: 'C mark', 'shield-flat': 'S1 shield', 'shield-metal': 'S2 shield', 'shield-plus': 'S3 shield' };
const SCENES = [['header', 'Menu entry, in place of “ (Plus)”'], ['card', 'Plus card (/pricing) and the paywall box'], ['hero', '/plus page heading']];
const img = (f, alt) => `<a href="shots/${f}.png" target="_blank" rel="noopener"><img src="shots/${f}.png" alt="${alt}" loading="lazy"></a>`;
const pair = (k, s, dev) => `<div class="pair">${['light', 'dark'].map((m) => `<figure>${img(`${k}-${s}-${dev}-${m}`, `${k} ${s} ${dev} ${m}`)}<figcaption>${dev === 'mobile' ? '375 px' : '1280 px'}, ${m}</figcaption></figure>`).join('')}</div>`;
const isShield = (k) => k.startsWith('shield');

const section = ([k, v]) => `
<section id="${k}">
  <h2>${v.name}</h2>
  <p>${v.blurb}</p>
  <div class="spec">${img(`${k}-specimen`, `${v.name} at 14, 20, 40 and 72 px, light and dark`)}</div>
  <p class="cap">14, 20, 40 and 72 px tall, on the site's light and dark page colors.${isShield(k) ? ' In the menus below it is 18 px: at 14 px the letters blur.' : ''}</p>
  <ul class="aa">${contrast.filter((c) => c.variant === letter[k]).map((c) => `<li><b>${c.ratio}:1</b> ${c.pair} <span>(needs ${c.min}:1)</span></li>`).join('')}</ul>
  ${SCENES.map(([s, label]) => `<h3>${s === 'header' && isShield(k) ? 'Header logo (a Plus viewer\'s) and menu entries' : label}</h3>${pair(k, s, 'mobile')}${pair(k, s, 'desktop')}`).join('')}
</section>`;

const compare = (title, set) => `<h2>${title}</h2>${Object.entries(set).map(([k, v]) => `<div class="row"><b>${v.name}</b>${img(`${k}-specimen`, v.name)}</div>`).join('')}`;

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
.compare h2 { font-size: 20px; margin: 14px 0 8px; }
.row { display: grid; gap: 6px; margin: 10px 0 16px; }
.row img, .spec img { max-width: 460px; }
@media (min-width: 700px) { .row { grid-template-columns: minmax(0, 12rem) minmax(0, 1fr); align-items: center; } }
.row b { color: var(--ink); }
img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: 6px; }
section[id] { padding-top: 28px; padding-bottom: 8px; border-bottom: 1px solid var(--line); }
section h2 { font-size: 28px; line-height: 1.1; margin: 0 0 6px; color: var(--ink); }
.group { max-width: 1240px; margin: 0 auto; padding: 28px 16px 0; font-size: 15px; color: var(--mute); }
h3 { font-size: 17px; margin: 22px 0 8px; }
.cap, figcaption, .aa span { color: var(--mute); font-size: 13px; }
.aa { padding-left: 18px; margin: 10px 0; font-size: 15px; }
.pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-bottom: 12px; }
figure { margin: 0; }
footer { padding-top: 20px; padding-bottom: 40px; color: var(--mute); font-size: 14px; }
footer code { font-size: 13px; }
</style></head><body>
<div class="top"><header>
  <h1>Gold GP+ options for Plus</h1>
  <p>New, after Jack's note: the GP shield itself turns gold (S1 to S3). For a Plus viewer the header logo becomes the gold shield, and the same shield marks Plus pages in the menus, on the Plus card and on the /plus page. The first three badge options (A to C) are further down.</p>
  <p>Every option uses the site's own golds (the championship pages' #b3a369, and #7d6e31 where gold sits on white) and passes WCAG AA in light and dark. Mockups only: nothing is built or live. Tap any screenshot for full size.</p>
  <nav>${Object.entries({ ...SHIELDS, ...VARIANTS }).map(([k, v]) => `<a href="#${k}">${v.name.split(' · ')[0]}</a>`).join('')}<a href="#today">Today</a></nav>
</header></div>
<div class="compare"><section>
  ${compare('Gold shield, menu size to hero size', SHIELDS)}
  ${compare('Earlier badge options', VARIANTS)}
</section></div>
<p class="group">Gold shield options (Jack's direction)</p>
${Object.entries(SHIELDS).map(section).join('')}
<p class="group">Earlier badge options</p>
${Object.entries(VARIANTS).map(section).join('')}
<section id="today">
  <h2>Today, for comparison</h2>
  <p>The blue shield in the header, and the text “ (Plus)” after a Plus page in the menu. The card and page carry no mark.</p>
  ${pair('today', 'header', 'mobile')}${pair('today', 'header', 'desktop')}
</section>
<footer>
  <p>How these were made: the gold shields are the site's own header logo (favicon.svg) recolored pixel by pixel, blue to gold at the same lightness. The mockups are a static copy of the site's header, the /pricing Plus card, the Plus paywall box and the /plus page heading, styled by the site's own CSS (Bootstrap 5.0.2, base.css, nav-header.css, dark-game.css), shot in Chrome at 375 and 1280 px with light and dark emulated. Prices shown are the planned $55 a year and $6 a month. Contrast is WCAG 2.x; a shield's letter color is its lightest 2% of pixels, the worst case.</p>
  <p>Sources: <code>docs/mockups/gold-plus-badge/</code> on branch <code>claude/gold-plus-badge-mockup-b49f4c</code> (shield.mjs makes the gold shields, badges.mjs holds the badge SVGs).</p>
</footer>
</body></html>`;
mkdirSync(join(here, 'artifact'), { recursive: true });
writeFileSync(join(here, 'artifact', 'index.html'), html);
console.log('wrote artifact/index.html');
