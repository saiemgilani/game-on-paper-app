import { describe, expect, test } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { above, countViolations, lintedFiles, type Counts } from './helpers/designLint';

// The mechanical half of docs/design-conventions.md §11: no new color literal, font, margin or padding outside
// Bootstrap's classes, or xs class. What was here when the lint arrived is in design-lint-baseline.json, file by file,
// and a file may not go above it.
//   UPDATE_DESIGN_BASELINE=1 npx vitest run test/designLint.test.ts   after removing some, so they can't come back
// A higher number in that file's diff is a new exception: say why in the pull request.

const ASTRO = fileURLToPath(new URL('..', import.meta.url));
const BASELINE = fileURLToPath(new URL('./design-lint-baseline.json', import.meta.url));

describe('countViolations', () => {
    test.each<[string, string, Counts]>([
        ['a.css', '.x{color:#AF52DE}', { hex: 1 }],
        ['a.css', '.x{border:1px solid #fff;color: #AF52DE80}', { hex: 2 }],
        ['a.astro', '<a href="#add">', {}],
        ['a.astro', "<a href='#fed'>", {}],
        ['a.astro', '<a href={`#abc`}>', {}],
        ['a.astro', '<a href="#fed-cup">', {}],
        ['a.astro', '<div id="fed">', {}],
        ['a.astro', '<td bgcolor="#fff">', { hex: 1 }],
        ['a.ts', 'const c = "#fff"', { hex: 1 }],
        ['a.ts', "document.querySelector<HTMLElement>('#feed'); el.closest('#bad'); const l = { href: '#fade' }; if (location.hash === '#decade') go();", {}],
        ['a.astro', '<button data-bs-target="#feed"><p>Ranked #125 in EPA, pick #100</p>', {}],
        ['a.ts', "todo: 'on since #742 (#381)'; f();// #592", {}],
        ['a.astro', '<path fill="url(#fade)" clip-path="url(#bad)"/>', {}],
        ['a.css', '.x{color:#333;border:1px solid #111}', { hex: 2 }],
        ['a.astro', '<path fill="#333"/><input accept="image/*"><i style="color:#ff0000"/>{/* x */}', { hex: 2 }],
        ['a.ts', '// the fix in #592\n/* and #106 */ const n = 1; // #abc', {}],
        ['a.ts', "const u = 'https://x.org/a'; const c = '#ffffff';", { hex: 1 }],
        ['a.css', '/* gop-tokens */\n:root { --gop-dark-bg: #181a1b; }\n/* end gop-tokens */\n.x{color:var(--gop-dark-bg)}', {}],
        ['a.css', '.x{color: rgba(0,0,0,.1)}', { rgb: 1 }],
        ['a.css', '.x{color: hsl(0 0% 0%)} .y{color: color-mix(in srgb, red, blue)}', { rgb: 2 }],
        ['a.css', '.x{font-family: Inter}', { fontFamily: 1 }],
        ['a.astro', '<text font-family="Inter">', { fontFamily: 1 }],
        ['a.css', '@font-face { font-family: "Chivo"; }\n.x{font-family: var(--gop-font-sans)} .y{font-family: inherit}', {}],
        ['a.astro', '<p style="margin-top: 4px">', { inlineSpacing: 1 }],
        ['a.astro', '<p style={`color: red; padding: ${n}px`}>', { inlineSpacing: 1 }],
        ['a.astro', '<p style={`width: ${w}px; margin-top: 4px`}><p style={"padding: 0; margin: 0"}>', { inlineSpacing: 3 }],
        ['a.svelte', '<p style:margin-top="4px" class="x">', { inlineSpacing: 1 }],
        ['a.astro', '<p style="margin: 0"><style>.x { margin: 0; padding-top : 4px; scroll-margin: 1px }</style>', { inlineSpacing: 1, sheetSpacing: 2 }],
        ['a.css', '.x{margin:0;--my-padding:1px}', { sheetSpacing: 1 }],
        ['a.astro', '<p class="mt-2" style="width: 4px">', {}],
        ['a.astro', '<p class="col-xs-6 d-xs-none">', { xsInfix: 2 }],
        ['a.astro', '<p class="btn-xs">', {}],
        ['src/nba/data/wbbTeams.ts', "color: '#AF52DE'", {}],
        ['src/components/charts/X.svelte', "const c = '#AF52DE';\n<p style=\"margin: 0\">", { inlineSpacing: 1 }],
    ])('%s: %s', (path, text, counts) => expect(countViolations(path, text)).toEqual(counts));

    test('a file above the baseline fails, a new file starts at zero, and fewer passes', () => {
        expect(above({ a: { hex: 2 }, b: { rgb: 1 }, c: { hex: 1 } }, { a: { hex: 3 }, b: {}, d: { fontFamily: 1 } })).toEqual(['a:hex 2 -> 3', 'd:fontFamily 0 -> 1']);
    });
});

test('no new one-off style: no count is above the baseline', () => {
    const now = Object.fromEntries(Object.entries(lintedFiles(ASTRO)).map(([f, text]) => [f, countViolations(f, text)] as const)
        .filter(([, counts]) => Object.keys(counts).length));
    expect(Object.keys(now).length).toBeGreaterThan(10); // the walk found the site
    if (process.env.UPDATE_DESIGN_BASELINE) writeFileSync(BASELINE, `${JSON.stringify(now, null, 1)}\n`);
    expect(above(JSON.parse(readFileSync(BASELINE, 'utf8')), now),
        'use a --gop-* token (public/assets/css/gop-tokens.css), a Bootstrap class or a hulk-* class: docs/design-conventions.md §2-4').toEqual([]);
});
