/** A logo drawn at 32px or less asks for the 100px copy (`smallTeamLogo`, ~5 KB), not the 500px original (~40 KB). */
import { globSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { smallTeamLogo, teamLogoUrl } from '../src/utils/league';

const SRC = new URL('../src/', import.meta.url).pathname;
// each `<img ...>` with its attributes; a `>` inside `{...}` (an arrow function, a comparison) does not end the tag
const images = (src: string) => [...src.matchAll(/<img\b(?:\{(?:[^{}]|\{[^{}]*\})*\}|[^>{])*>/g)].map((m) => m[0]);
const width = (img: string) => Number(img.match(/\swidth=(?:["']|\{)?\s*(\d+)/)?.[1] ?? NaN);
const fullSize = (img: string) => /\bsrc=(?:\{|["'`])[^>]*\bteamLogoUrl\(/.test(img);
const wrong = (src: string) => images(src).filter((img) => width(img) <= 32 && fullSize(img));

test('no image of 32px or less loads the full-size logo', () => {
    // the football game page is left out: its logos are in every saved copy of a final and share one URL with the heading's
    const files = globSync('**/*.{astro,svelte}', { cwd: SRC }).map((f) => f.replaceAll('\\', '/')).filter((f) => !f.startsWith('components/game/'));
    expect(files.length).toBeGreaterThan(200);
    expect(files.flatMap((f) => wrong(readFileSync(SRC + f, 'utf8')).map((img) => `${f}: ${img.slice(0, 160)}`))).toEqual([]);
});

test('the check sees what it is for', () => {
    expect(wrong('<img alt="" width="20" src={teamLogoUrl(l, t.id, false)}>')).toHaveLength(1);
    expect(wrong('<img class={a > b ? "x" : "y"}\n width={24}\n src={teamLogoUrl(l, t.id, false)} />')).toHaveLength(1);
    expect(wrong('<img width="50" src={teamLogoUrl(l, t.id, false)}>')).toHaveLength(0);
    expect(wrong('<img width="20" src={smallTeamLogo(l, t.id)}>')).toHaveLength(0);
});

test('the small copy is the same logo at 100px', () => {
    const { pathname } = new URL(teamLogoUrl('cfb', 52, false));
    const small = new URL(smallTeamLogo('cfb', 52));
    expect(small.searchParams.get('img')).toBe(pathname);
    expect([small.searchParams.get('w'), small.searchParams.get('h')]).toEqual(['100', '100']);
});
