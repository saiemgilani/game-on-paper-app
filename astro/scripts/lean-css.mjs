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
// --prune also drops rules other cached pages may use: while any page rendered with 'lean-site-css' on may still be cached
// (the flag on, or turned off since the last such purge), purge every page after it (tags=league-flip).
// Inputs and output are LF, so a Windows checkout (CRLF) writes the same bytes as CI.
//
// Every run also writes the two sheets of the 'lean-site-css' flag (SITE), under the same rules but for two things:
//   site-lean.css      the same four sheets for every other page, matched against ALL of src/ and public/assets/js, so
//                      the pages share one file and a second page view downloads none of it
//   schedule-lean.css  the scoreboard's three (bootstrap.min, index, dark-index), matched against what it renders
// Their comments and indentation are dropped, and a class built at runtime needs no SAFELIST entry: a prefix found in
// the source right before a `${`, a Svelte `{` or a `+` (`row-cols-lg-${n}`) keeps every class that starts with it.
import { existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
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

export const SITE = [
    { output: 'public/assets/css/site-lean.css', sheets: SHEETS, files: (astro) => sourceFiles(join(astro, 'src')), scripts: allScripts },
    {
        output: 'public/assets/css/schedule-lean.css', sheets: ['bootstrap.min.css', 'index.css', 'dark-index.css'],
        files: (astro) => reachableFiles([join(astro, 'src/components/schedule/SchedulePage.astro')]), scripts: pageScripts,
    },
];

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

/** Every file under `dir` that can name a class: components, scripts and the Markdown pages. */
function sourceFiles(dir) {
    return readdirSync(dir, { recursive: true }).map((f) => join(dir, String(f)))
        .filter((f) => /\.(astro|svelte|ts|js|mjs|md|mdx)$/.test(f) && statSync(f).isFile()).sort();
}

function allScripts(astro) {
    const dir = join(astro, 'public/assets/js');
    return readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => join(dir, f));
}

/** The class prefixes the source finishes at runtime: `bg-${kind}`, class="bg-{kind}" (Svelte), 'bg-' + kind. */
export function runtimePrefixes(text) {
    const found = new Set();
    for (const m of text.matchAll(/(?<![\w-])([A-Za-z][\w-]*-)(?:\$?\{|['"]\s*\+)/g)) found.add(m[1]);
    return [...found].sort();
}

/** A sheet's selectors (each rule's prelude; at-rules', comments and declarations left out), one per line. */
export const selectorText = (css) => [...lf(css).replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)]
    .map((m) => m[1].trim()).filter((s) => !s.startsWith('@')).join('\n');

// What `:not()` names is not what a rule styles (PurgeCSS keeps a rule without looking there), so a published sheet's
// `:not(.valid-tooltip)` must not pull `.valid-tooltip`'s own rules in: the second run would write another sheet.
const withoutNot = (selectors) => selectors.replace(/:not\((?:[^()]|\([^()]*\))*\)/g, '');

/** The committed sheet, LF; '' when there is none. */
export const publishedLeanCss = (astro = ASTRO, output = OUTPUT) => (existsSync(join(astro, output)) ? lf(readFileSync(join(astro, output), 'utf8')) : '');

/**
 * The sheet's text, LF. `previous` is the last published sheet (Add-only, above): its selectors are scanned as page
 * content, so every rule it kept is kept again, from today's source sheets; '' builds from today's sources alone.
 */
export async function buildLeanCss(astro = ASTRO, previous = publishedLeanCss(astro)) {
    const files = reachableFiles([join(astro, ENTRY)]);
    return purged(astro, SHEETS, [...files, ...pageScripts(astro, files)], previous, SAFELIST);
}

/** One of SITE's sheets, by the same rules (Add-only included). */
export async function buildSiteCss(site, astro = ASTRO, previous = publishedLeanCss(astro, site.output)) {
    const files = site.files(astro);
    const sources = [...files, ...site.scripts(astro, files)];
    // Bootstrap's own bundle names its tooltip and popover classes this way too, so the scripts are read as well
    const prefixes = runtimePrefixes(sources.map(scanned).join('\n')).map((p) => new RegExp(`^${p}`));
    return purged(astro, site.sheets, sources, previous, [...SAFELIST, ...prefixes], true);
}

const scanned = (f) => {
    const raw = lf(readFileSync(f, 'utf8'));
    return /[\\/]public[\\/]/.test(f) ? raw : withoutComments(raw);
};

async function purged(astro, sheets, sources, previous, safelist, compact = false) {
    const content = [
        ...sources.map((f) => ({ raw: scanned(f), extension: f.split('.').pop() })),
        ...(previous ? [{ raw: withoutNot(selectorText(previous)), extension: 'css' }] : []),
    ];
    let out = '';
    for (const sheet of sheets) {
        let raw = lf(readFileSync(join(astro, 'public/assets/css', sheet), 'utf8')).replace(/\/\*# sourceMappingURL=[^*]*\*\/\s*/g, '');
        if (compact) raw = raw.replace(/\/\*[\s\S]*?\*\//g, '');
        const [result] = await new PurgeCSS().purge({ content, css: [{ raw }], safelist: { standard: safelist } });
        const css = compact ? result.css.replace(/\n\s*/g, '\n') : result.css;
        // bootstrap's @charset stays the file's first bytes, so a browser still reads it
        out += `${out ? `/* ${sheet} */\n` : ''}${lf(css).trim()}\n`;
    }
    return out + '/* Generated by scripts/lean-css.mjs from ' + sheets.join(', ') + '. Do not edit: run `node scripts/lean-css.mjs`. */\n';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const prune = process.argv.includes('--prune');
    const builds = [
        { output: OUTPUT, css: await buildLeanCss(ASTRO, prune ? '' : undefined) },
        ...await Promise.all(SITE.map(async (site) => ({ output: site.output, css: await buildSiteCss(site, ASTRO, prune ? '' : undefined) }))),
    ];
    if (process.argv.includes('--check')) {
        const stale = builds.filter(({ output, css }) => publishedLeanCss(ASTRO, output) !== css);
        for (const { output } of stale) console.error(`${output} is stale: run \`node scripts/lean-css.mjs\` in astro/ and commit it.`);
        if (stale.length) process.exit(1);
        console.log(`${builds.map((b) => b.output).join(', ')} are current.`);
    } else {
        for (const { output, css } of builds) write(join(ASTRO, output), css);
        console.log(builds.map(({ output, css }) => `wrote ${output} (${css.length} bytes)`).join('\n'));
    }
}

/** A temp file renamed over the sheet: an interrupted run leaves the old sheet whole, never a truncated one. */
function write(path, css) {
    writeFileSync(`${path}.tmp`, css);
    try {
        renameSync(`${path}.tmp`, path);
    } catch (e) {
        rmSync(`${path}.tmp`, { force: true }); // public/ ships as is: never leave the temp file to deploy
        throw e;
    }
}
