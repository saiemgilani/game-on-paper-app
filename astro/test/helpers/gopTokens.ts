import { readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(`../../public/assets/css/${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

/** Each --gop-* name in public/assets/css/gop-tokens.css and its value. */
export const TOKENS = new Map([...read('gop-tokens.css').matchAll(/^\s*(--gop-[\w-]+):\s*([^;]+);/gm)].map((m) => [m[1]!, m[2]!]));

/** `css` as a browser resolves it: each var(--gop-*) replaced by its token's value (an unknown one throws), without the copied token block. */
export const withTokens = (css: string) => css.replace(/\/\* gop-tokens \*\/[^]*?\/\* end gop-tokens \*\/\r?\n/, '').replace(/var\((--gop-[\w-]+)\)/g, (_, name: string) => {
    const value = TOKENS.get(name);
    if (value === undefined) throw new Error(`${name} is not in gop-tokens.css`);
    return value;
});
