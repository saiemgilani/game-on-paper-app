// Writes svg/<variant>.svg and mock-<variant>.html (plus mock-today.html, the " (Plus)" text of today).
// The mocks link the site's own CSS from astro/public, in GenericPage's order, and copy the markup of
// Header.astro (football, Tools menu open), pricing.astro's #plus card, PlusTeaser.astro and plus/index.astro.
// Run: node docs/mockups/gold-plus-badge/build.mjs
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { VARIANTS, SHIELDS, VARS_CSS, standalone } from './badges.mjs';
const ALL = { ...VARIANTS, ...SHIELDS };

const here = dirname(fileURLToPath(import.meta.url));
const pub = '../../../astro/public';
mkdirSync(join(here, 'svg'), { recursive: true });

const page = (key) => {
  const v = ALL[key];
  const menu = v ? ' ' + v.svg(v.menuPx ?? 14) : ' (Plus)';          // replaces plusMark's ' (Plus)'
  const inline = (px) => (v ? v.svg(px) + ' ' : '');      // before "Game on Paper Plus"
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>GP+ mock: ${v ? v.name : 'today'}</title>
<link href="${pub}/assets/css/bootstrap.min.css" rel="stylesheet">
<link href="${pub}/assets/css/base.css" rel="stylesheet">
<link href="${pub}/assets/css/nav-header.css" rel="stylesheet">
<link href="${pub}/assets/css/dark-game.css" rel="stylesheet">
<style>${VARS_CSS}
/* mock only: hold the open Tools menu inside the header shot */
#scene-header { padding-bottom: 1px; min-height: 380px; }
.scene { padding-top: 1rem; }
</style></head>
<body>
<div id="scene-header">
<header class="p-2 border-bottom">
  <nav class="navbar navbar-expand-sm bg-body-tertiary">
    <div class="container">
      <a href="#" class="fs-4 blog-header-logo text-decoration-none text-reset me-2"><img src="${v?.logo ?? pub + '/assets/img/favicon.svg'}" height="25px" class="align-self-center me-2"/>Game on Paper</a>
      <button class="btn btn-sm btn-outline-primary d-inline d-sm-none" type="button" aria-label="Toggle navigation">&#9776;</button>
      <div class="collapse navbar-collapse show" id="navOptions">
        <ul class="navbar-nav me-auto mb-2 mb-lg-0">
          <li><a href="#" class="nav-link px-2 link-secondary">Scoreboard</a></li>
          <li class="nav-item dropdown"><a class="nav-link px-2 link-secondary dropdown-toggle" href="#">Leaderboards</a></li>
          <li class="nav-item dropdown"><a class="nav-link px-2 link-secondary dropdown-toggle" href="#">Charts</a></li>
          <li class="nav-item dropdown"><a class="nav-link px-2 link-secondary dropdown-toggle" href="#">Seasons</a></li>
          <li><a href="#" class="nav-link px-2 link-secondary">Teams</a></li>
          <li class="nav-item dropdown">
            <a class="nav-link px-2 link-secondary dropdown-toggle show" href="#" aria-expanded="true">Tools</a>
            <ul class="dropdown-menu show" data-bs-popper="static">
              <li><a href="#" class="dropdown-item">Matchup Builder</a></li>
              <li><a href="#" class="dropdown-item">Season Search${menu}</a></li>
              <li><a href="#" class="dropdown-item">Game Finder${menu}</a></li>
              <li><a href="#" class="dropdown-item">Player Compare</a></li>
              <li><a href="#" class="dropdown-item">Glossary</a></li>
              <li><a href="#" class="dropdown-item">Data &amp; Sources</a></li>
              <li><a href="#" class="dropdown-item">Changelog</a></li>
            </ul>
          </li>
        </ul>
        <form class="col-auto mb-3 mt-1 mb-lg-0 me-lg-3"><a href="#" class="btn btn-md btn-outline-primary league-switch">CFB &rarr;</a></form>
      </div>
    </div>
  </nav>
</header>
</div>

<div class="scene" id="scene-card">
  <div class="container mb-4" id="plus">
    <h2 class="fs-3 d-flex align-items-center flex-wrap gap-2">${inline(28)}Game on Paper Plus</h2>
    <p>For fans who want the numbers to keep. Already subscribed? <a href="#">Sign in</a> or <a href="#">manage your plan</a>.</p>
    <div class="table-responsive">
      <table class="table table-sm" id="plus-card">
        <thead><tr><th class="text-left">Plan</th><th class="text-left">Includes</th><th class="text-center">Annual</th><th class="text-center">Monthly</th></tr></thead>
        <tbody><tr>
          <td class="text-left">${v ? v.svg(18) : '<strong>Plus</strong>'}<br /><span class="text-muted text-small">Fans, writers and students</span></td>
          <td class="text-left"><ul class="mb-1 ps-3"><li>CSV export of the play-by-play and box score from college football and NFL game pages</li><li>My teams on the scoreboards synced to your account</li><li>The searchable fourth-down decision history</li><li>Advanced team boards, Season Search and Game Finder</li></ul>Every Pro plan includes Plus.</td>
          <td class="text-center"><span class="numeral">$55</span><br /><a class="btn btn-sm btn-outline-secondary" href="#">Subscribe</a></td>
          <td class="text-center"><span class="numeral">$6</span><br /><a class="btn btn-sm btn-outline-secondary" href="#">Subscribe</a></td>
        </tr></tbody>
      </table>
    </div>
  </div>
  <div class="container mb-4">
    <div class="border rounded p-3" id="plus-teaser">
      <p class="mb-2 d-flex align-items-center flex-wrap gap-1"><strong>See the rest of the 2025 rankings with ${inline(16)}Game on Paper Plus.</strong></p>
      <p class="mb-0"><a class="btn btn-sm btn-outline-secondary me-2" href="#">See Plus plans</a><span class="text-small text-muted">Already subscribed? <a href="#">Sign in</a></span></p>
    </div>
  </div>
</div>

<div class="scene" id="scene-hero">
  <div class="container mb-4" id="plus-home">
    <div class="d-flex align-items-center flex-wrap gap-2 mb-3">
      <h1 class="fs-3 mb-0 d-flex align-items-center gap-2">${inline(40)}Game on Paper Plus</h1>
      <form class="ms-auto mb-0 d-flex align-items-center gap-2">
        <span class="text-muted text-small d-none d-md-inline">fan@example.com</span>
        <button class="btn btn-sm btn-outline-secondary" type="button">Sign out</button>
      </form>
    </div>
    <p>Your plan: Plus, through 2027-12-13. <a href="#">Manage your plan</a>.</p>
    <h2 class="fs-4 mt-4">What Plus opens</h2>
    <ul><li><strong>CSV export.</strong> Every game page has a "Download CSV" line under the header.</li>
    <li><strong>My teams sync.</strong> Your starred teams follow you to every browser.</li></ul>
  </div>
</div>
</body></html>`;
};

// specimen: every badge at menu to hero size, on the site's light (#fff) and dark (#181a1b, dark-game.css) bodies
const sizes = [14, 20, 40, 72];
const specimen = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<link href="${pub}/assets/css/bootstrap.min.css" rel="stylesheet"><link href="${pub}/assets/css/base.css" rel="stylesheet">
<style>${VARS_CSS}
body { margin: 0; background: #fff; }
.row2 { display: inline-flex; flex-direction: column; } .panel { padding: 14px 18px; display: flex; align-items: center; gap: 22px; color: #212529; background: #fff; }
.panel.dk { background: #181a1b; color: #d1cdc7; --gp-ink: #b3a369; --gp-edge: transparent; }
</style></head><body>
${Object.entries(ALL).map(([k, v]) => `<div class="row2" id="spec-${k}">
  <div class="panel">${sizes.map((s) => v.svg(s)).join('')}</div>
  <div class="panel dk">${sizes.map((s) => v.svg(s)).join('')}</div></div>`).join('\n')}
</body></html>`;
writeFileSync(join(here, 'specimen.html'), specimen);

// WCAG 2.x contrast of every glyph/edge against what it sits on
const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const cr = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return ((x + 0.05) / (y + 0.05)).toFixed(2); };
const checks = [
  ['A pill', 'GP+ on gold fill (both modes)', '#1b1b1b', '#b3a369', 4.5],
  ['A pill', 'edge vs white page (light)', '#7d6e31', '#ffffff', 3],
  ['A pill', 'gold fill vs dark page (dark)', '#b3a369', '#181a1b', 3],
  ['B outline', 'GP+ and outline on white (light)', '#7d6e31', '#ffffff', 4.5],
  ['B outline', 'GP+ and outline on #f8f9fa (light, table stripe)', '#7d6e31', '#f8f9fa', 4.5],
  ['B outline', 'GP+ and outline on dark page (dark)', '#b3a369', '#181a1b', 4.5],
  ['C mark', 'GP in body text (light)', '#212529', '#ffffff', 4.5],
  ['C mark', 'GP in body text (dark)', '#d1cdc7', '#181a1b', 4.5],
  ['C mark', '"+" on gold coin (both modes)', '#1b1b1b', '#b3a369', 4.5],
  ['C mark', 'coin edge vs white page (light)', '#7d6e31', '#ffffff', 3],
  ['C mark', 'coin vs dark page (dark)', '#b3a369', '#181a1b', 3],
  // shields: the lightest 2% of the recolored navy (shield/colors.json worstDark), the worst-case letter and rim
  ['S1 shield', 'GP letters on the shield\'s white (both modes)', '#796930', '#f8f8f0', 4.5],
  ['S1 shield', 'shield white vs dark page (dark)', '#f8f8f0', '#181a1b', 3],
  ['S1 shield', 'gold rim vs white page (light)', '#796930', '#ffffff', 3],
  ['S2 shield', 'GP letters on the shield\'s white (both modes)', '#836920', '#f8f8f0', 4.5],
  ['S2 shield', 'shield white vs dark page (dark)', '#f8f8f0', '#181a1b', 3],
  ['S2 shield', 'gold rim vs white page (light)', '#836920', '#ffffff', 3],
  ['S3 shield', 'GP letters on the shield\'s white (both modes)', '#836920', '#f8f8f0', 4.5],
  ['S3 shield', '"+" on its coin (both modes)', '#ffffff', '#7d6e31', 4.5],
  ['S3 shield', 'shield white vs dark page (dark)', '#f8f8f0', '#181a1b', 3],
].map(([variant, pair, fg, bg, min]) => ({ variant, pair, fg, bg, ratio: cr(fg, bg), min, pass: cr(fg, bg) >= min }));
writeFileSync(join(here, 'contrast.json'), JSON.stringify(checks, null, 1));
if (checks.some((c) => !c.pass)) { console.error('contrast FAIL', checks.filter((c) => !c.pass)); process.exitCode = 1; }

for (const key of ['today', ...Object.keys(ALL)]) writeFileSync(join(here, `mock-${key}.html`), page(key));
for (const key of Object.keys(VARIANTS)) writeFileSync(join(here, 'svg', `gp-plus-${key}.svg`), standalone(key));
console.log('wrote', Object.keys(VARIANTS).length + 1, 'mocks and', Object.keys(VARIANTS).length, 'svgs');
