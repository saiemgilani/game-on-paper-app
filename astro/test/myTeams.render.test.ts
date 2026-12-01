/**
 * 'gop-plus' "My teams" on the real scoreboard render (fixtures/README.md: cfb/scoreboard-2026-w13.json,
 * nfl/scoreboard-20261129.json). The page pays for the bar and one script tag only: the cards are byte-for-byte the
 * flag-off cards, and the browser reads each game's teams, and the dialog's list, from the logos already on the page.
 * Off, nothing Plus-related is rendered at all.
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { initMyTeams, listKey } from '../src/utils/myTeams';
import { cleanAbbreviation } from '../src/utils/misc';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const FIXTURES = { cfb: 'cfb/scoreboard-2026-w13.json', nfl: 'nfl/scoreboard-20261129.json' } as const;
const events = (league: 'cfb' | 'nfl') =>
    JSON.parse(readFileSync(new URL(`./fixtures/${FIXTURES[league]}`, import.meta.url), 'utf8')).content.sbData.events;

async function scoreboard(league: 'cfb' | 'nfl', locals: Record<string, unknown>, games: unknown[] = events(league)) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/`),
        locals: { ...(league === 'nfl' ? { league } : {}), ...locals } as any,
    });
    return html.replace(/ uid="[^"]*"/g, '');  // Astro's island ids are random per render
}
const gz = (s: string) => gzipSync(s, { level: 9 }).length;
// what My teams adds: the bar, and the module script tag for utils/myTeams.ts
const BAR = /<div id="my-teams"[\s\S]*?<\/div>\s*<\/div>/;
const SCRIPT = /<script type="module" src="[^"]*MyTeamsFilter[^"]*"><\/script>/;
const PLUS_MARKERS = ['my-teams', 'MyTeamsFilter', 'data-team-ids', 'data-teams', 'data-my-team', 'gop:myteams'];

describe("'gop-plus' off: nothing Plus-related is rendered", () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the public scoreboard, and a preview viewer with the flag overridden off`, async () => {
            for (const locals of [{}, { preview: true, flagOverrides: { 'gop-plus': false } }]) {
                const html = await scoreboard(league, locals);
                expect(html).toContain('team-logo-');  // the games did render
                for (const m of PLUS_MARKERS) expect(html, `${league} ${JSON.stringify(locals)}`).not.toContain(m);
            }
        }, 60_000);
    }
});

describe("'gop-plus' on: the bar and one script tag, nothing per game or per team", () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the page minus the bar and its script is the flag-off page, byte for byte`, async () => {
            const on = await scoreboard(league, { preview: true });
            const off = await scoreboard(league, { preview: true, flagOverrides: { 'gop-plus': false } });
            expect(on).toMatch(BAR);
            expect(on).toMatch(SCRIPT);
            expect(on.match(/id="my-teams"/g)).toHaveLength(1);
            expect(on.replace(BAR, '').replace(SCRIPT, '')).toBe(off);
            // a fixed cost: about 200 bytes gzipped here (the script tag's dev path is longer than a built /_astro one)
            expect(gz(on) - gz(off)).toBeLessThan(350);
        }, 60_000);
    }

    test('no real team on the page (no games, or only TBD placeholders): no bar', async () => {
        const tbd = structuredClone(events('cfb')[0]);
        for (const c of tbd.competitions[0].competitors) { c.id = '0'; c.team.abbreviation = 'TBD'; }
        for (const games of [[], [tbd]]) {
            const html = await scoreboard('cfb', { preview: true }, games);
            for (const m of PLUS_MARKERS) expect(html).not.toContain(m);
        }
    }, 60_000);
});

describe('the dialog and the filter, run on the rendered scoreboard', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`${league}: the list is every team on the page, from its logos; a saved team filters cards and phone rows`, async () => {
            const html = await scoreboard(league, { preview: true });
            const dom = new JSDOM(html, { url: 'https://gameonpaper.com/' });
            const { document, localStorage, HTMLDialogElement } = dom.window;
            (HTMLDialogElement.prototype as any).showModal = function () { /* jsdom has no dialogs */ };
            initMyTeams(document, () => localStorage, async () => new Response('{}', { status: 401 }));

            const bar = document.getElementById('my-teams')!;
            expect(bar.style.visibility).toBe('');
            const sheet = document.getElementById('my-teams-sheet') as any;
            expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(0);  // built on first open
            (bar.querySelector('[data-my-teams-edit]') as any).click();

            const games: any[] = events(league);
            const expected = [...new Map(games.flatMap((g) => g.competitions[0].competitors)
                .filter((c: any) => c.id && String(c.id) !== '0' && c.team?.abbreviation !== 'TBD')
                .map((c: any) => [String(c.id), cleanAbbreviation(c.team)])).entries()]
                .sort((a, b) => a[1].localeCompare(b[1]));
            const labels = [...sheet.querySelectorAll('label')].map((l: any) => [l.querySelector('input').value, l.textContent.trim()]);
            expect(labels).toEqual(expected);
            for (const img of sheet.querySelectorAll('img')) {
                // the page's own logo: same team-logo-<id> class (dark-mode swap) and the src the card already loaded
                expect(document.querySelector(`.game-banner img.${img.className}, .col-xl-3 img.${img.className}`)!.getAttribute('src')).toBe(img.getAttribute('src'));
            }

            const [pick] = expected[0];
            (sheet.querySelector(`[data-my-team][value="${pick}"]`) as any).checked = true;
            sheet.returnValue = 'save';
            sheet.dispatchEvent(new dom.window.Event('close'));
            expect(JSON.parse(localStorage.getItem(listKey(league))!)).toEqual([pick]);

            const playing = games.filter((g) => g.competitions[0].competitors.some((c: any) => String(c.id) === pick)).length;
            const visible = (sel: string) => [...document.querySelectorAll(sel)].filter((e: any) => !e.hidden);
            expect(visible('.row.mb-3 > .col-xl-3')).toHaveLength(playing);
            expect(visible('.game-compact-list > .game-banner')).toHaveLength(playing);
            for (const g of [...visible('.col-xl-3'), ...visible('.game-banner')]) expect(g.querySelector(`img.team-logo-${pick}`)).not.toBeNull();
            expect(document.querySelectorAll('.row.mb-3 > .col-xl-3')).toHaveLength(games.length);
        }, 60_000);
    }
});
