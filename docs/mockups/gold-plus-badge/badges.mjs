// Gold GP+ badge mockups (mockup only: nothing here ships). The golds are the site's own:
// championship.css's #b3a369, and its AA text twin #7d6e31 ('championship-gold-contrast').
// Colors come from CSS custom properties so one SVG serves light and dark; each fill has a
// light-mode fallback for a bare SVG file.
//   --gp-gold  pill/coin fill      #b3a369 both modes
//   --gp-ink   gold text/outline   #7d6e31 light (5.1:1 on white), #b3a369 dark (7.0:1 on #181a1b)
//   --gp-edge  pill/coin edge      #7d6e31 light (keeps the pale fill off white), none dark
//   --gp-on    text on gold        #1b1b1b (6.9:1 on #b3a369)
export const VARS_CSS = `
:root { --gp-gold: #b3a369; --gp-ink: #7d6e31; --gp-edge: #7d6e31; --gp-on: #1b1b1b; }
@media (prefers-color-scheme: dark) { :root { --gp-ink: #b3a369; --gp-edge: transparent; } }
.gp-badge { display: inline-block; vertical-align: -0.15em; overflow: visible; }`;

const PLUS = (cx, cy, r, color) => {
  // a "+" drawn as a path, so it is crisp at 14px and needs no font
  const a = r * 0.55, t = r * 0.17;
  return `<path style="fill:${color}" d="M${cx - t} ${cy - a}h${2 * t}v${a - t}h${a - t}v${2 * t}h-${a - t}v${a - t}h-${2 * t}v-${a - t}h-${a - t}v-${2 * t}h${a - t}z"/>`;
};
const GP = (x, y, size, color, len) =>
  `<text x="${x}" y="${y}" style="fill:${color};font-family:Chivo,'Chivo Fallback',Arial,sans-serif;font-weight:700;font-size:${size}px" textLength="${len}" lengthAdjust="spacingAndGlyphs">GP</text>`;
const open = (w, h, px, label) =>
  `<svg class="gp-badge" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" height="${px}" width="${(px * w / h).toFixed(1)}" role="img" aria-label="${label}"><title>${label}</title>`;

export const VARIANTS = {
  // A: filled gold pill, dark "GP+"
  pill: {
    name: 'A · Gold pill',
    blurb: 'Filled gold pill, near-black GP+. Loudest of the three; reads as a "tier" badge.',
    svg: (px, label = 'Plus') => open(42, 18, px, label)
      + `<rect x="0.6" y="0.6" width="40.8" height="16.8" rx="8.4" style="fill:var(--gp-gold,#b3a369);stroke:var(--gp-edge,#7d6e31);stroke-width:1.2"/>`
      + GP(6, 13.9, 14, 'var(--gp-on,#1b1b1b)', 20)
      + PLUS(32.5, 9, 8.5, 'var(--gp-on,#1b1b1b)')
      + '</svg>',
  },
  // B: gold outline pill, gold "GP+"
  outline: {
    name: 'B · Gold outline',
    blurb: 'Gold outline and gold GP+, no fill. Quieter; sits in a menu like a tag.',
    svg: (px, label = 'Plus') => open(42, 18, px, label)
      + `<rect x="0.8" y="0.8" width="40.4" height="16.4" rx="8.2" style="fill:none;stroke:var(--gp-ink,#7d6e31);stroke-width:1.6"/>`
      + GP(6, 13.9, 14, 'var(--gp-ink,#7d6e31)', 20)
      + PLUS(32.5, 9, 8.5, 'var(--gp-ink,#7d6e31)')
      + '</svg>',
  },
  // C: "GP" in the text color, with a small gold coin "+" raised like a superscript
  mark: {
    name: 'C · Gold plus mark',
    blurb: 'GP in the page\'s own text color with a small gold "+" coin raised like a superscript. Closest to the wordmark.',
    svg: (px, label = 'Plus') => open(38, 20, px, label)
      + GP(0, 18, 18, 'currentColor', 23)
      + `<circle cx="30.5" cy="7.5" r="7" style="fill:var(--gp-gold,#b3a369);stroke:var(--gp-edge,#7d6e31);stroke-width:1.1"/>`
      + PLUS(30.5, 7.5, 8.6, 'var(--gp-on,#1b1b1b)')
      + '</svg>',
  },
};

/** A standalone .svg file: the badge plus its own light/dark custom properties. */
export function standalone(key, px = 40) {
  return VARIANTS[key].svg(px, 'Game on Paper Plus')
    .replace('<title>', `<style>${VARS_CSS.replace(/:root/g, 'svg')}</style><title>`);
}

// Jack's ask (2026-12-13): the GP shield itself turns gold (shield.mjs recolors the site's header logo).
// For a Plus viewer the header logo would be the gold shield; elsewhere it marks Plus like the badges above.
const shield = (file, name, blurb) => ({
  name, blurb, logo: `shield/${file}.png`, menuPx: 18, // a 14px shield blurs its letters
  svg: (px, label = 'Plus') => `<img class="gp-badge" src="shield/${file}.png" height="${px}" alt="${label}" title="${label}">`,
});
export const SHIELDS = {
  'shield-flat': shield('gp-shield-gold-flat', 'S1 · Gold shield', 'The site\'s GP shield with its blues turned to the site\'s golds: the navy to #7d6e31, the light blue to #b3a369.'),
  'shield-metal': shield('gp-shield-gold-metal', 'S2 · Gold shield, bright', 'The same shield in a warmer, brighter gold with a light top-to-bottom sheen, closer to a medal.'),
  'shield-plus': shield('gp-shield-gold-plus', 'S3 · Gold shield with +', 'S2 with a small "+" coin on the corner, so the mark still says GP+ where it stands alone.'),
};
