// astro/test/headerLeagueSwitch.test.ts
// The Header's league switch lists a league only when that league's flag is on for the request:
// 'cfb' has no flag and is always listed, every other league follows its flag ('nfl', 'nba', 'wnba',
// 'mbb', 'wbb'). Checked from every league's own Header, with the flags set per request the way an
// admin's ?flags= override sets them, so the test does not move when a flag's default state flips.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

import Header from '../src/components/Header.astro';
import { FLAGS } from '../src/utils/features';
import { LEAGUES, leaguePath, type League } from '../src/utils/league';

const ALL = Object.keys(LEAGUES) as League[];
const FLAGGED = ALL.filter((lg) => lg !== 'cfb');

let container: AstroContainer;
// the Header carries the site-search island (a Svelte component) for a preview viewer
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const render = (league: League, locals: { preview?: boolean; flagOverrides?: Record<string, boolean> }) =>
    container.renderToString(Header, { locals: { league, ...locals } as any });

/** The leagues the switch offers, in order: the one button's target, or the dropdown's entries. */
function switchLeagues(html: string): League[] {
    const at = html.indexOf('league-switch');
    if (at < 0) return [];
    const form = html.slice(html.lastIndexOf('<form', at), html.indexOf('</form>', at));
    const byPath = new Map(ALL.map((lg) => [leaguePath(lg, '/'), lg]));
    return [...form.matchAll(/href="([^"?]*)/g)].map((m) => {
        const lg = byPath.get(m[1]);
        if (!lg) throw new Error(`the switch links to ${m[1]}, which is no league's home`);
        return lg;
    });
}

/** What the switch should offer: every other league that is cfb or has its flag on, in LEAGUES order. */
const expected = (viewer: League, on: Set<League>) => ALL.filter((lg) => lg !== viewer && (lg === 'cfb' || on.has(lg)));

/** The flag sets each viewer is checked against: all on, all off, and each league off on its own. */
const flagSets: Array<[string, Set<League>]> = [
    ['every league on', new Set(FLAGGED)],
    ['every league off', new Set()],
    ...FLAGGED.map((off): [string, Set<League>] => [`${off} off, the rest on`, new Set(FLAGGED.filter((lg) => lg !== off))]),
    ...FLAGGED.map((on): [string, Set<League>] => [`only ${on} on`, new Set([on])]),
];

describe('the Header lists a league only when its flag is on', () => {
    for (const viewer of ALL) {
        for (const [name, on] of flagSets) {
            test(`${viewer} Header, ${name}`, async () => {
                const flagOverrides = Object.fromEntries(FLAGGED.map((lg) => [lg, on.has(lg)]));
                // a public render (no preview cookie): the overrides alone decide
                const html = await render(viewer, { preview: false, flagOverrides });
                expect(switchLeagues(html)).toEqual(expected(viewer, on));
            });
        }
    }

    test('one other league is a single button; two or more are a dropdown', async () => {
        const one = await render('cfb', { preview: false, flagOverrides: { nfl: true, nba: false, wnba: false, mbb: false, wbb: false } });
        expect(one).toMatch(/<a href="\/nfl" class="[^"]*league-switch"/);
        expect(one).not.toMatch(/league-switch dropdown-toggle/);
        const many = await render('cfb', { preview: false, flagOverrides: Object.fromEntries(FLAGGED.map((lg) => [lg, true])) });
        expect(many).toMatch(/league-switch dropdown-toggle/);
        // and with no other league on, no switch at all
        const none = await render('cfb', { preview: false, flagOverrides: Object.fromEntries(FLAGGED.map((lg) => [lg, false])) });
        expect(none).not.toContain('league-switch');
    });

    // Above lg everything is in one row, and the brand used to give way first: "Game on / Paper" from 1200 to 1399px.
    test('from lg the brand stays on one line and a menu too wide for the row wraps', () => {
        const css = readFileSync(new URL('../src/components/Header.astro', import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');
        const block = css.match(/@media \(min-width: 992px\) \{([^]*?)\n    \}/)?.[1] ?? '';
        expect(block).toMatch(/\.navbar > \.container, #navOptions \{ flex-wrap: wrap; \}/);
        expect(block).toMatch(/\.blog-header-logo \{ white-space: nowrap; \}/);
    });

    // the week is the longest label on the scoreboard's picker ("Bowls (Dec 13-Jan 27)"), so it gives way last
    test('the scoreboard picker never shrinks its week menu', () => {
        for (const file of ['index.css', 'schedule-lean.css']) {
            const css = readFileSync(new URL(`../public/assets/css/${file}`, import.meta.url), 'utf8');
            expect(css, file).toMatch(/\.form-picker > \.row > :has\(> #weekSelect\) \{\s*flex-shrink: 0;/);
        }
    });

    // A phone's collapsed navbar makes the switch's .dropdown span the row, so the menu's dropdown-menu-end put it
    // against the far edge of the screen, away from its button. Both stylesheets that pages with a Header load
    // (GenericPage's nav-header.css, SchedulePage's index.css) open it under the button instead, below sm only.
    test('on a phone the switch menu opens under its button, in both Header stylesheets', () => {
        for (const file of ['nav-header.css', 'index.css']) {
            const text = readFileSync(new URL(`../public/assets/css/${file}`, import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');
            const rule = text.match(/@media \(max-width: 575\.98px\) \{\s*\.navbar \.league-switch \+ \.dropdown-menu\[data-bs-popper\] \{([^}]*)\}/);
            expect(rule?.[1].replace(/\s+/g, ' ').trim(), file).toBe('left: 0; right: auto;');
        }
    });

    test('with no override, a public viewer gets exactly the leagues whose flag is on', async () => {
        const on = new Set(FLAGGED.filter((lg) => FLAGS[lg] === 'on'));
        for (const viewer of ALL) {
            expect(switchLeagues(await render(viewer, { preview: false })), viewer).toEqual(expected(viewer, on));
        }
    });

    test('a preview viewer also gets the leagues in preview, and never a league that is off', async () => {
        const on = new Set(FLAGGED.filter((lg) => FLAGS[lg] === 'on' || FLAGS[lg] === 'preview'));
        for (const viewer of ALL) {
            expect(switchLeagues(await render(viewer, { preview: true })), viewer).toEqual(expected(viewer, on));
        }
        // an off flag stays off for a preview viewer too
        const html = await render('cfb', { preview: true, flagOverrides: { wnba: false } });
        expect(switchLeagues(html)).not.toContain('wnba');
    });
});
