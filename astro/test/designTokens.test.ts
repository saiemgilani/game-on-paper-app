import { describe, expect, test } from 'vitest';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOKENS } from './helpers/gopTokens';
import { reachableFiles } from '../scripts/lean-css.mjs';

// public/assets/css/gop-tokens.css names the site's shared colors. A sheet that reads some starts with a copy of those,
// so it never depends on another sheet, which a browser may hold from an older deploy (that file's header).
//   UPDATE_DESIGN_TOKENS=1 npx vitest run test/designTokens.test.ts   writes the copies again

const ASTRO = fileURLToPath(new URL('..', import.meta.url));
const CSS = join(ASTRO, 'public/assets/css');
const read = (file: string) => readFileSync(join(CSS, file), 'utf8').replace(/\r\n/g, '\n');
const BLOCK = /\/\* gop-tokens \*\/\n[^]*?\/\* end gop-tokens \*\/\n/;
const used = (text: string) => new Set([...text.matchAll(/var\(\s*(--gop-[\w-]+)/g)].map((m) => m[1]!));
const defined = (text: string) => [...text.matchAll(/(--gop-[\w-]+)\s*:/g)].map((m) => m[1]!);

const sheets = readdirSync(CSS).filter((f) => f.endsWith('.css') && !/^(bootstrap|gop-tokens)|-lean\.css$/.test(f));
const readers = sheets.filter((f) => used(read(f)).size);
/** The block `file` must start with: the tokens it reads, in gop-tokens.css's order. */
const blockFor = (file: string) => {
    const names = used(read(file));
    return `/* gop-tokens */\n:root {\n${[...TOKENS].filter(([n]) => names.has(n)).map(([n, v]) => `  ${n}: ${v};\n`).join('')}}\n/* end gop-tokens */\n`;
};

describe('design tokens', () => {
    test('the hand-written sheets read them', () => expect(readers).toEqual(expect.arrayContaining(['nav-header.css', 'dark-game.css', 'dark-index.css'])));

    test.each(readers)('%s starts with a copy of the tokens it reads, and defines none elsewhere', (file) => {
        const block = blockFor(file);
        if (process.env.UPDATE_DESIGN_TOKENS) writeFileSync(join(CSS, file), block + read(file).replace(BLOCK, ''));
        const css = read(file);
        expect(css.slice(0, block.length)).toBe(block);
        expect(defined(css.slice(block.length))).toEqual([]);
        expect([...used(css)].filter((n) => !TOKENS.has(n))).toEqual([]);
    });

    test.each(['game-lean.css', 'site-lean.css', 'schedule-lean.css'])('%s, a generated sheet, defines every token it reads', (file) => {
        const css = read(file);
        const names = new Set(defined(css));
        expect(names.size).toBeGreaterThan(10);
        expect([...used(css)].filter((n) => !names.has(n))).toEqual([]);
    });

    test('a style in src reads only tokens its page carries: nav-header.css everywhere but the scoreboards, which link index.css', () => {
        const files = readdirSync(join(ASTRO, 'src'), { recursive: true, encoding: 'utf8' }).filter((f) => /\.(astro|svelte|ts|css)$/.test(f));
        const names = files.flatMap((f) => [...used(readFileSync(join(ASTRO, 'src', f), 'utf8'))]);
        const carried = new Set(defined(read('nav-header.css')));
        expect(names.filter((n) => !carried.has(n))).toEqual([]);
        const scoreboard = new Set(defined(read('index.css')));
        const onScoreboard = reachableFiles([join(ASTRO, 'src/components/schedule/SchedulePage.astro')]).flatMap((f) => [...used(readFileSync(f, 'utf8'))]);
        expect(onScoreboard.filter((n) => !scoreboard.has(n))).toEqual([]);
        const links = files.filter((f) => readFileSync(join(ASTRO, 'src', f), 'utf8').includes('/assets/css/gop-tokens.css'));
        expect(links, 'the sheets carry it: no page links it').toEqual([]);
    });

    test('every token is defined once and read by a sheet', () => {
        expect(defined(read('gop-tokens.css').replace(/\/\*[^]*?\*\//g, ''))).toEqual([...TOKENS.keys()]);
        const names = new Set(readers.flatMap((f) => [...used(read(f))]));
        expect([...TOKENS.keys()].filter((n) => !names.has(n))).toEqual([]);
    });
});
