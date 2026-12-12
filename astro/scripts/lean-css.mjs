// The game page's one stylesheet for the 'lean-game-css' flag: bootstrap.min.css, base.css, nav-header.css and
// dark-game.css, in that order, without the rules whose selectors name a class, id or tag that no file the page
// can render mentions. The page then makes one render-blocking request instead of four: 261 KB of CSS becomes 93 KB,
// and on the wire (production's brotli) about 46 KB becomes about 21 KB
// (ClaudeCowork specs/2026-12-05-gop-render-blocking-css-design.md).
//
//   node scripts/lean-css.mjs          writes public/assets/css/game-lean.css
//   node scripts/lean-css.mjs --check  exits 1 when that file is stale (test/leanCss.test.ts runs the same check)
//   node scripts/lean-css.mjs --prune  writes it from today's sources alone, dropping what no page mentions (see Add-only)
//
// "Mentions" is PurgeCSS's token scan over every file GamePage.astro reaches through relative imports (`?raw` ones
// too), plus every public/assets/js script those files link (Bootstrap's bundle adds show, collapsing, tooltip and
// the like at runtime). A class built from a prefix at runtime (`pi-${kind}`) is not a token, so SAFELIST keeps each prefix
// the four sheets style. Whole-line comments in the scanned source are skipped, so prose in a comment (a flag's
// description in features.ts) neither keeps a rule nor makes the sheet stale.
// A new class used on the game page needs a regenerate; the test fails until it has one, and the deploy regenerates
// before it builds (.github/workflows/deploy.yml), so main never ships a stale sheet.
// Add-only: the committed sheet's own selectors count as mentioned too, so a regenerate keeps every rule the last
// published sheet had that the four source sheets still have (a token scan, so it can keep a few more). A final game page caches for a year and links the hash it was rendered with; after a deploy that
// hash is answered with the current sheet (utils/assetUrl.ts staleAssetResponse), which must still style it. A rule
// leaves only through `--prune` (a sheet from today's sources alone), and a pruned sheet ships only with a purge of
// the cached final game pages once its deploy is out (purge-game-cache, tags=game-completed; CLAUDE.md, Feature flags).
// Inputs and output are LF, so a Windows checkout (CRLF) writes the same bytes as CI.
import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PurgeCSS } from 'purgecss';

const ASTRO = dirname(dirname(fileURLToPath(import.meta.url)));

export const SHEETS = ['bootstrap.min.css', 'base.css', 'nav-header.css', 'dark-game.css'];
export const OUTPUT = 'public/assets/css/game-lean.css';
const ENTRY = 'src/components/game/GamePage.astro';
// class prefixes the page builds at runtime that the four sheets style; and the elements browser extensions inject
// that dark-game.css darkens (iframes, an iframe notification bar, Edge Translate's panel)
export const SAFELIST = [/^hulk-bg-level-/, /^pi-/, /^play-/, 'iframe', 'bit-notification-bar-iframe', 'edge-translate-panel-body'];

const lf = (s) => s.replace(/\r\n/g, '\n');
// whole-line comments (`//`, `/*`, a block comment's `*` lines) and HTML comments; a comment after code on the same
// line stays, so no token on a code line is ever lost
const withoutComments = (s) => s.replace(/<!--[\s\S]*?-->/g, '').split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');

/** Every .astro/.svelte/.ts/.js/.mjs file reachable from `entries` through relative imports. */
export function reachableFiles(entries) {
    const seen = new Set();
    const stack = [...entries];
    while (stack.length) {
        const file = stack.pop();
        if (seen.has(file)) continue;
        seen.add(file);
        const src = readFileSync(file, 'utf8');
        for (const m of src.matchAll(/(?:import|export)[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s+['"](\.{1,2}\/[^'"]+)['"]/g)) {
            // `?raw` and other query suffixes (an inline script read as text) name the same file
            const base = resolve(dirname(file), (m[1] || m[2] || m[3]).replace(/\?.*$/, ''));
            const hit = [base, ...['.ts', '.js', '.mjs', '.astro', '.svelte', '/index.ts', '/index.js'].map((e) => base + e)]
                .find((p) => existsSync(p) && statSync(p).isFile());
            if (hit && /\.(astro|svelte|ts|js|mjs)$/.test(hit)) stack.push(hit);
        }
    }
    return [...seen].sort();
}

/** The public/assets/js scripts the reachable files link (`assetUrl('/assets/js/x.js')`, a plain src), sorted. */
export function pageScripts(astro, files) {
    const names = new Set();
    for (const f of files) for (const m of readFileSync(f, 'utf8').matchAll(/\/assets\/js\/([\w.-]+\.js)\b/g)) names.add(m[1]);
    return [...names].sort().map((n) => join(astro, 'public/assets/js', n)).filter((p) => existsSync(p));
}

/** A sheet's selectors (each rule's prelude; at-rules', comments and declarations left out), one per line. */
export const selectorText = (css) => [...lf(css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)]
    .map((m) => m[1].trim()).filter((s) => !s.startsWith('@')).join('\n');

/** The committed sheet, LF; '' when there is none. */
export const publishedLeanCss = (astro = ASTRO) => (existsSync(join(astro, OUTPUT)) ? lf(readFileSync(join(astro, OUTPUT), 'utf8')) : '');

/**
 * The sheet's text, LF. `previous` is the last published sheet (Add-only, above): its selectors are scanned as page
 * content, so every rule it kept is kept again, from today's source sheets; '' builds from today's sources alone.
 */
export async function buildLeanCss(astro = ASTRO, previous = publishedLeanCss(astro)) {
    const files = reachableFiles([join(astro, ENTRY)]);
    const content = [
        ...files.map((f) => ({ raw: withoutComments(lf(readFileSync(f, 'utf8'))), extension: f.split('.').pop() })),
        ...pageScripts(astro, files).map((f) => ({ raw: lf(readFileSync(f, 'utf8')), extension: 'js' })),
        ...(previous ? [{ raw: selectorText(previous), extension: 'css' }] : []),
    ];
    let out = '';
    for (const sheet of SHEETS) {
        const raw = lf(readFileSync(join(astro, 'public/assets/css', sheet), 'utf8')).replace(/\/\*# sourceMappingURL=[^*]*\*\/\s*/g, '');
        const [result] = await new PurgeCSS().purge({ content, css: [{ raw }], safelist: { standard: SAFELIST } });
        // bootstrap's @charset stays the file's first bytes, so a browser still reads it
        out += `${out ? `/* ${sheet} */\n` : ''}${lf(result.css).trim()}\n`;
    }
    return out + '/* Generated by scripts/lean-css.mjs from ' + SHEETS.join(', ') + '. Do not edit: run `node scripts/lean-css.mjs`. */\n';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const current = publishedLeanCss();
    const css = await buildLeanCss(ASTRO, process.argv.includes('--prune') ? '' : current);
    const path = join(ASTRO, OUTPUT);
    if (process.argv.includes('--check')) {
        if (current !== css) {
            console.error(`${OUTPUT} is stale: run \`node scripts/lean-css.mjs\` in astro/ and commit it.`);
            process.exit(1);
        }
        console.log(`${OUTPUT} is current.`);
    } else {
        // a temp file renamed over the sheet: an interrupted run leaves the old sheet whole, never a truncated one
        // (public/ ships as is, so a failed rename removes the temp file rather than leave it to deploy)
        writeFileSync(`${path}.tmp`, css);
        try {
            renameSync(`${path}.tmp`, path);
        } catch (e) {
            rmSync(`${path}.tmp`, { force: true });
            throw e;
        }
        console.log(`wrote ${OUTPUT} (${css.length} bytes)`);
    }
}
