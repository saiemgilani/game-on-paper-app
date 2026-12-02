/**
 * Phone CLS from late-arriving Chivo (the heading and table font). Three parts, each pinned here:
 *  1. a "Chivo Fallback" face (local Arial, scaled to Chivo's measured width and metrics) sits second in every
 *     Chivo stack, so text laid out before Chivo lands wraps where Chivo will;
 *  2. the middleware sends a Link preload for both Chivo faces with every HTML response, so the font is fetched
 *     with the page instead of after the stylesheet (the markup stays byte for byte as it was);
 *  3. a player board's title, which sits right at a phone column's width, keeps two lines' room on xs.
 * The CLS itself is browser layout, measured on the PR (throttled phone, logos held): vitest pins the parts.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';

// the middleware has two return paths, one with this Worker's telemetry off and one with it on
const secrets = vi.hoisted(() => ({}) as Record<string, string | undefined>); // vi.mock factories run before module code
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', () => ({ env: {} }));

import { FONT_PRELOAD_LINK, onRequest, withFontPreload } from '../src/middleware';

const css = (file: string) => readFileSync(new URL(`../public/assets/css/${file}`, import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');

/** Every @font-face block for `family`, as { descriptor -> value }. */
function faces(text: string, family: string) {
    return [...text.matchAll(/@font-face\s*\{([^}]*)\}/g)]
        .map((m) => Object.fromEntries([...m[1].matchAll(/([\w-]+)\s*:\s*([^;]+);/g)].map((d) => [d[1], d[2].trim()])))
        .filter((f) => f['font-family']?.replace(/['"]/g, '') === family);
}

describe('Chivo Fallback', () => {
    for (const file of ['nav-header.css', 'index.css']) {
        const NUM = 'U+0025, U+002B-003A, U+2212'; // % + , - . / 0-9 : and the minus sign
        // Chivo : fallback width, measured in Chrome over the text eight boards set in Chivo (see the CSS comment).
        // Regular splits numbers from words; bold is one face (the boards set no digits in bold).
        for (const [family, REG, BOLD, sizes] of [
            ['Chivo Fallback', 'local("Arial"), local("ArialMT"), local("Liberation Sans"), local("LiberationSans")',
                'local("Arial Bold"), local("Arial-BoldMT"), local("Liberation Sans Bold"), local("LiberationSans-Bold")', ['103.54%', '105.79%', '100.54%']],
            ['Chivo Fallback Roboto', 'local("Roboto"), local("Roboto-Regular")', 'local("Roboto Bold"), local("Roboto-Bold")', ['105.26%', '107.40%', '106.87%']],
        ] as const) {
            test(`${file}: "${family}": regular words, regular numbers and bold faces, sized to Chivo`, () => {
                const f = faces(css(file), family);
                expect(f.map((x) => [x['font-weight'], x['unicode-range'] ?? 'all', x.src, x['size-adjust']])).toEqual([
                    ['400', 'all', REG, sizes[0]], ['400', NUM, REG, sizes[1]], ['700', 'all', BOLD, sizes[2]],
                ]);
                // every face keeps Chivo's own line box (0.94 / 0.25 em): the overrides undo its size-adjust
                for (const x of f) {
                    const scale = parseFloat(x['size-adjust']) / 100;
                    expect(parseFloat(x['ascent-override']) * scale, JSON.stringify(x)).toBeCloseTo(94, 1);
                    expect(parseFloat(x['descent-override']) * scale, JSON.stringify(x)).toBeCloseTo(25, 1);
                    expect(x['line-gap-override']).toBe('0%');
                }
            });
        }

        test(`${file}: every stack that names Chivo has both fallbacks right after it (Arial first, then Android's Roboto)`, () => {
            const rules = css(file).replace(/@font-face\s*\{[^}]*\}/g, ''); // a face names its own family, not a stack
            const stacks = [...rules.matchAll(/font-family:\s*([^;]+);/g)].map((m) => m[1].trim())
                .filter((s) => /^["']Chivo["']\s*,/.test(s) || s === '"Chivo"');
            expect(stacks.length).toBeGreaterThan(0);
            for (const s of stacks) expect(s, s).toMatch(/^"Chivo", "Chivo Fallback", "Chivo Fallback Roboto"/);
        });
    }
});

describe('Chivo preload', () => {
    const ctx = (path: string): any => ({
        request: new Request(`https://gameonpaper.com${path}`),
        locals: {},
        cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    });

    test.each([['off', undefined], ['on', 'test-ingest-key']])('an HTML page carries a Link preload for both faces (Worker telemetry %s)', async (_label, key) => {
        secrets.GOP_INGEST_KEY = key;
        vi.stubGlobal('fetch', async () => new Response('{}')); // the telemetry path posts its rows; nothing leaves the test
        try {
            const res: Response = await (onRequest as any)(ctx('/year/2026/players/passing'),
                async () => new Response('<html></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } }));
            expect(res.headers.get('Link')).toBe(FONT_PRELOAD_LINK);
        } finally {
            secrets.GOP_INGEST_KEY = undefined;
            vi.unstubAllGlobals();
        }
    });

    test('the preload names both faces, CORS mode, as fonts', () => {
        for (const face of ['Chivo-Regular', 'Chivo-Bold']) {
            expect(FONT_PRELOAD_LINK).toContain(`</assets/fonts/chivo/${face}.ttf>; rel=preload; as=font; type="font/ttf"; crossorigin`);
        }
    });

    test('the preloaded URLs are the ones the @font-face rules fetch (else the font downloads twice)', () => {
        const urls = [...FONT_PRELOAD_LINK.matchAll(/<([^>]+)>/g)].map((m) => m[1]);
        for (const file of ['base.css', 'nav-header.css', 'index.css']) {
            const srcs = faces(css(file), 'Chivo').map((f) => f.src.match(/url\('?\.\.(\/fonts\/[^')]+)'?\)/)?.[1]);
            expect(srcs.map((s) => `/assets${s}`), file).toEqual(urls);
        }
    });

    test('a Link header the page already set is kept, and the preload is added to it', () => {
        const res = withFontPreload(new Response('<html></html>', { headers: { 'content-type': 'text/html', Link: '</x.css>; rel=preload; as=style' } }));
        expect(res.headers.get('Link')).toBe(`</x.css>; rel=preload; as=style, ${FONT_PRELOAD_LINK}`);
    });

    test('JSON, images and immutable responses are left alone', async () => {
        expect(withFontPreload(new Response('{}', { headers: { 'content-type': 'application/json' } })).headers.get('Link')).toBeNull();
        const redirect = Response.redirect('https://gameonpaper.com/', 302);
        expect(() => withFontPreload(redirect)).not.toThrow();
    });
});

describe('team board team cell', () => {
    test('logo and team name (NFL abbreviation, CFB school) stay on one line (the column narrowed ~2px when Chivo loaded)', () => {
        const table = readFileSync(new URL('../src/components/leaderboards/TeamLeaderboardTable.astro', import.meta.url), 'utf8');
        const cell = table.match(/<td class="([^"]*)" colspan="1">\s*<a href="\$\{leaguePath\(Astro\.locals\.league, `\/year\/\$\{season\}\/team\/\$\{team\.team_id\}`\)\}"><img class="img-fluid team-logo-/);
        expect(cell?.[1]).toBe('text-left text-nowrap');
    });
});

describe('coaches board school cell', () => {
    test('a season row\'s school (logo + name) stays on one line, qualified and partial rows alike', () => {
        const table = readFileSync(new URL('../src/components/leaderboards/CoachLeaderboardTable.astro', import.meta.url), 'utf8');
        const cells = [...table.matchAll(/<td class="([^"]*)" colspan="1">\s*<a href=\{teamHref\(row\)\}><img class=\{`img-fluid team-logo-/g)].map((m) => m[1]);
        expect(cells).toEqual(['text-left text-nowrap', 'text-left text-nowrap']);
    });
});

describe('player and week board name and school cells', () => {
    const src = (f: string) => readFileSync(new URL(`../src/components/leaderboards/${f}`, import.meta.url), 'utf8');
    test('the season player board: name and school stay on one line', () => {
        const t = src('PlayerLeaderboardTable.astro');
        expect(t).toMatch(/<td class="text-left text-nowrap" colspan="1"><PlayerLink id=\{p\.player_id\}/);
        expect(t).toMatch(/<td class="text-left text-nowrap" colspan="1"><a href=\{leaguePath\(Astro\.locals\.league, `\/year\/\$\{allTime \? p\.season : season\}\/team\//);
    });
    test('the week board: name and school stay on one line', () => {
        const t = src('WeeklyLeaderboardTable.astro');
        expect(t).toContain('<td class="text-left text-nowrap" colspan="1"><PlayerLink id={r.player_id} season={season}>');
        expect(t).toMatch(/<td class="text-left text-nowrap" colspan="1"><a href=\{lp\(`\/year\/\$\{season\}\/team\//);
    });
});

describe('player board title', () => {
    test('the title carries board-title, and base.css gives it two lines on xs', () => {
        const page = readFileSync(new URL('../src/components/leaderboards/PlayerLeaderboardPage.astro', import.meta.url), 'utf8');
        expect(page).toContain('<h1 class="h3 board-title">{copy.h1(season, league)}</h1>');
        const base = css('base.css');
        const xs = base.match(/@media \(max-width: 575\.98px\) \{\s*\.board-title \{([^}]*)\}\s*\}/);
        expect(xs?.[1].trim()).toBe('min-height: calc(2 * 1.2em);');
    });
});
