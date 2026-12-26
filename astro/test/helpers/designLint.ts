import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Rule = 'hex' | 'rgb' | 'fontFamily' | 'inlineSpacing' | 'sheetSpacing' | 'xsInfix';
export type Counts = Partial<Record<Rule, number>>;

/** What docs/design-conventions.md §11 forbids and a pattern can see. Named colors (red) and font shorthands are not seen. */
const RULES: Record<Rule, RegExp> = {
    // a color literal: not a link or a selector ("#add", querySelector('#fed')), nor a number in prose (rank #125)
    hex: /(?<!\b(?:href|id|for|hash|[\w-]*target)["']?\s*[=:!]+\s*\{?\s*["'`]?)(?<!\burl\(["']?)(?<!\b(?:querySelector(?:All)?|closest|matches)(?:<[^>]*>)?\(["'`])(?<=^|[\s:(,'"`=])(?:#(?:[0-9a-f]{8}|[0-9a-f]{6})|#(?!\d+\b)[0-9a-f]{3,4}|(?<=[:=]\s*["'`]?|solid )#\d{3})\b(?!-)/gim,
    rgb: /\b(?:rgba?|hsla?|oklch|oklab|color-mix)\(/gi,
    fontFamily: /\bfont-?family["']?\s*[:=](?!\s*(?:var\(--gop-|inherit))/gi,
    inlineSpacing: /(?<![\w-])(?:margin|padding)/gi, // counted inside style attributes only
    sheetSpacing: /(?<![\w-])(?:margin|padding)[a-z-]*\s*:/gi, // counted inside sheets and <style> blocks only
    xsInfix: /\b(?:col|d|w|h|fs|m[tbsexy]?|p[tbsexy]?|text|float|order|offset|flex|justify-content|align-items|g[xy]?|table-responsive)-xs(?:-[\w-]+)?\b/g, // Bootstrap 5 has no xs infix
};
/** Each inline style: style="…", style={"…"}, style={`…${n}px…`}, style={{ … }} and Svelte's style:margin-top. */
const INLINE_STYLES = /(?<![\w-])style\s*=\s*(?:"[^"]*"|'[^']*'|\{\s*`[^`]*`|\{\s*"[^"]*"|\{\s*'[^']*'|\{[^}]*\})|(?<![\w-])style:[\w-]+/g;

const COLORS: Rule[] = ['hex', 'rgb'];
/** Colors that are data (each team's own) or a chart library's input, which cannot be CSS tokens. The other rules still hold there. */
const EXEMPT: [RegExp, Rule[]][] = [
    [/^src\/nba\/data\/\w*[tT]eams\.ts$/, COLORS],
    [/^src\/(?:components\/|nba\/)charts\//, COLORS],
];

/** Violations by rule, zero counts left out. Comments, @font-face and the copied token blocks do not count. */
export function countViolations(path: string, text: string): Counts {
    const css = path.endsWith('.css');
    const code = text
        .replace(/\/\* gop-tokens \*\/[^]*?\/\* end gop-tokens \*\//g, '')
        .replace(css ? /\/\*[^]*?\*\//g : /(?<![\w*/'"`])\/\*[^]*?\*\/|<!--[^]*?-->/g, '') // not the /* of accept="image/*" or 'a/**/*.json'
        .replace(css ? /$^/g : /(^|[\s;{},)])\/\/.*$/gm, '$1')
        .replace(/@font-face\s*\{[^}]*\}/g, '');
    const exempt = EXEMPT.filter(([file]) => file.test(path)).flatMap(([, rules]) => rules);
    const scope: Partial<Record<Rule, string>> = {
        inlineSpacing: css ? '' : (code.match(INLINE_STYLES) ?? []).join('\n'),
        sheetSpacing: css ? code : (code.match(/<style\b[^>]*>[^]*?<\/style>/g) ?? []).join('\n'),
    };
    return Object.fromEntries((Object.entries(RULES) as [Rule, RegExp][])
        .filter(([rule]) => !exempt.includes(rule))
        .map(([rule, re]) => [rule, (scope[rule] ?? code).match(re)?.length ?? 0] as const)
        .filter(([, n]) => n > 0));
}

/** The files the rules cover: the site's markup, scripts and styles, and its hand-written sheets (the -lean.css sheets are generated from them). */
export function lintedFiles(astro: string): Record<string, string> {
    const src = readdirSync(join(astro, 'src'), { recursive: true, encoding: 'utf8' })
        .filter((f) => /\.(astro|svelte|ts|js|mjs|css)$/.test(f)).map((f) => `src/${f.replace(/\\/g, '/')}`);
    const css = readdirSync(join(astro, 'public/assets/css'))
        .filter((f) => f.endsWith('.css') && !/^(bootstrap|gop-tokens)|-lean\.css$/.test(f)).map((f) => `public/assets/css/${f}`);
    return Object.fromEntries([...src, ...css].sort().map((f) => [f, readFileSync(join(astro, f), 'utf8')]));
}

/** Every count above the baseline. A lower one passes: two pull requests that each remove one would otherwise break main. */
export function above(baseline: Record<string, Counts>, now: Record<string, Counts>): string[] {
    return Object.keys(now).sort().flatMap((file) => (Object.keys(RULES) as Rule[])
        .filter((rule) => (now[file]![rule] ?? 0) > (baseline[file]?.[rule] ?? 0))
        .map((rule) => `${file}:${rule} ${baseline[file]?.[rule] ?? 0} -> ${now[file]![rule]}`));
}
