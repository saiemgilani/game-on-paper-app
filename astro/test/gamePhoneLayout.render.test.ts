import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';

// 'game-phone-layout' (#540 review, follow-up 4): on phones, Team Stats as tabs, one sticky span bar and an away/home
// player toggle (components/game/GamePhoneLayout.astro). The contract:
// - off, nothing of it renders: no wrapper, bar, tabs, toggle, script, `data-ptab` or island prop;
// - on, everything it adds is phone-only, and the page with those additions taken out is the flag-off page byte for
//   byte, so from 768px up (where they are display:none or unstyled) the page is today's.
// Real processed games (fixtures/README.md): two with quarter/half spans (cfb 401752696, nfl 401873094) and two
// from before the processor sent them (cfb 401729745, nfl 401772944), where there is no bar to render.
const CASES = {
    cfb: { league: 'cfb', id: 401752696, file: 'game-401752696.json.gz' },
    nfl: { league: 'nfl', id: 401873094, file: 'game-401873094-nfl.json.gz' },
    'cfb-nospans': { league: 'cfb', id: 401729745, file: 'game-401729745.json.gz' },
    'nfl-nospans': { league: 'nfl', id: 401772944, file: 'game-401772944-nfl.json.gz' },
} as const;
type Case = keyof typeof CASES;
const payload = Object.fromEntries(Object.values(CASES).map((c) => [c.id, gunzipSync(readFileSync(new URL(`./fixtures/${c.file}`, import.meta.url))).toString()]));
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const hit = Object.values(CASES).find((c) => String(url).includes(`/${c.league}/${c.id}/process`));
        if (!hit) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(payload[hit.id], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
}));

let container: AstroContainer;
const games: Record<string, any> = {};
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    for (const [k, c] of Object.entries(CASES)) games[k] = await retrieveProcessedGame(c.id, 30, c.league === 'nfl' ? 'nfl' : undefined);
});

async function render(k: Case, on: boolean, flags: Record<string, boolean> = {}) {
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const { league, id } = CASES[k];
    const prefix = league === 'nfl' ? '/nfl' : '';
    const html = await container.renderToString(Page, {
        props: { id, game: structuredClone(games[k]) },
        request: new Request(`https://gameonpaper.com${prefix}/game/${id}`),
        locals: { league, flagOverrides: { 'game-phone-layout': on, ...flags } } as any,
    });
    // an island's uid is random per render
    return html.replace(/ uid="[^"]*"/g, ' uid=""');
}

const PHONE_SCRIPT = /<script type="module" src="[^"]*\/GamePhoneBlock\.astro\?[^"]*"><\/script>/;
const PHONE_PROP = ',&quot;phoneTabs&quot;:[0,true]';

/**
 * The flag-on page with everything the flag adds taken out, by source offsets (so the rest is untouched bytes): the
 * wrapper's tags (its children stay), its style / noscript / bar, the tab strip, the team toggle, every `data-ptab`
 * attribute, the island's `phoneTabs` prop and the block's script.
 */
function withoutPhone(html: string): string {
    const dom = new JSDOM(html, { includeNodeLocations: true });
    const doc = dom.window.document;
    const cuts: [number, number][] = [];
    const whole = (el: Element) => { const l = dom.nodeLocation(el)!; cuts.push([l.startOffset, l.endOffset]); };
    const wrappers = [...doc.querySelectorAll('[data-gp-phone]')];
    expect(wrappers).toHaveLength(1);
    const wrap = wrappers[0];
    const wl = dom.nodeLocation(wrap) as any;
    cuts.push([wl.startTag.startOffset, wl.startTag.endOffset], [wl.endTag.startOffset, wl.endTag.endOffset]);
    for (const el of wrap.querySelectorAll(':scope > style, :scope > noscript, :scope > .gp-bar')) whole(el);
    for (const el of doc.querySelectorAll('.gp-tabs, .gp-teams')) whole(el);
    for (const el of doc.querySelectorAll('[data-ptab]')) {
        const a = (dom.nodeLocation(el) as any).attrs['data-ptab'];
        cuts.push([a.startOffset - 1, a.endOffset]); // with the space before it
    }
    // each cut also takes the indentation and line break the component's tag sat on, as Astro left them
    let out = html;
    for (const [s, e] of cuts.sort((a, b) => b[0] - a[0])) {
        let start = s, end = e;
        const lineStart = out.lastIndexOf('\n', start - 1) + 1;
        if (/^[ \t]*$/.test(out.slice(lineStart, start)) && out[end] === '\n') { start = lineStart; end += 1; }
        out = out.slice(0, start) + out.slice(end);
    }
    expect(out.split(PHONE_PROP)).toHaveLength(2);
    expect(out).toMatch(PHONE_SCRIPT);
    return out.replace(PHONE_PROP, '').replace(PHONE_SCRIPT, '');
}

describe('game-phone-layout', () => {
    test('is a preview flag', () => {
        expect(FLAGS['game-phone-layout']).toBe('preview');
    });

    for (const league of Object.keys(CASES) as Case[]) {
        const spans = !league.endsWith('nospans');
        test(`[${league}] off: nothing of it renders`, async () => {
            const off = await render(league, false);
            for (const needle of ['data-gp-phone', 'gp-phone', 'gp-bar', 'gp-tabs', 'gp-teams', 'data-gp-tab', 'data-gp-team', 'data-ptab', 'phoneTabs', 'id="gp-span"', 'GamePhoneBlock']) {
                expect(off, needle).not.toContain(needle);
            }
        });

        test(`[${league}] on: the page minus its phone-only additions is the flag-off page, byte for byte`, async () => {
            const [on, off] = await Promise.all([render(league, true), render(league, false)]);
            expect(on).not.toBe(off);
            expect(withoutPhone(on)).toBe(off);
        });

        test(`[${league}] on, player-quarter-filter off: the same, and the bar still drives Team Stats`, async () => {
            const flags = { 'player-quarter-filter': false };
            const [on, off] = await Promise.all([render(league, true, flags), render(league, false, flags)]);
            expect(withoutPhone(on)).toBe(off);
            expect(on.includes('id="gp-span"')).toBe(spans);
            expect(on).not.toContain('data-player-span=');
        });

        test(`[${league}] on: every addition is phone-only and the server state is the script's start`, async () => {
            const html = await render(league, true);
            const doc = new JSDOM(html).window.document;
            const wrap = doc.querySelector('[data-gp-phone]')!;
            // Box Score tab, away team, full game: what the script assumes, so nothing moves when it runs
            expect(wrap.getAttribute('data-tab')).toBe('box');
            expect(wrap.getAttribute('data-team')).toBe('away');
            // the wrapper holds Team Stats, the decision summary and the player sections, in today's order
            expect([...wrap.querySelectorAll(':scope > .row')].map((r) => r.id || r.querySelector('[id$="-panel"]')?.id))
                .toEqual(expect.arrayContaining(['team-stats-panel', 'player-stats']));
            // the visible additions are all hidden from md up
            for (const el of wrap.querySelectorAll('.gp-bar, .gp-tabs, .gp-teams')) expect(el.classList.contains('d-md-none'), el.className).toBe(true);
            // every style rule is inside a phone-width media query (the noscript one too)
            const css = [...wrap.querySelectorAll(':scope > style')].map((s) => s.textContent).join('\n')
                + (wrap.querySelector(':scope > noscript')?.textContent ?? '');
            const outside = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media \(max-width: 767\.98px\)( and \(prefers-color-scheme: dark\))? \{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').replace(/<\/?style>/g, '').trim();
            expect(outside).toBe('');
            // the bar's options are the Team Stats select's, in its order; a game without spans has no bar (and keeps its
            // one-option select, as the page had)
            const opts = (sel: string) => [...doc.querySelectorAll(`${sel} option`)].map((o) => `${o.getAttribute('value')}:${o.textContent}`);
            expect(wrap.classList.contains('gp-has-bar')).toBe(spans);
            if (spans) {
                expect(opts('#gp-span').length).toBeGreaterThan(1);
                expect(opts('#gp-span')).toEqual(opts('#span-stats'));
                expect(doc.querySelector('#gp-span option[selected]')?.getAttribute('value')).toBe('all');
                // and the player windows' lists (player-quarter-filter is on)
                expect(opts('[data-player-span-bar] select').slice(0, opts('#gp-span').length)).toEqual(opts('#gp-span'));
            } else {
                expect(doc.querySelector('#gp-span')).toBeNull();
            }
            // tabs: Box Score first and pressed; every tab names tables, every tagged table names a tab
            const tabs = [...wrap.querySelectorAll('[data-gp-tab]')];
            expect(tabs.map((b) => b.textContent)).toEqual(['Box Score', 'Advanced', 'Drives', 'Special Teams']);
            expect(tabs.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false', 'false']);
            const tagged = new Set([...wrap.querySelectorAll('[data-ptab]')].map((t) => t.getAttribute('data-ptab')));
            expect([...tagged].sort()).toEqual(tabs.map((b) => b.getAttribute('data-gp-tab')).sort());
            // every Team Stats table is in a tab
            const teamStats = doc.querySelector('#team-stats')!;
            const untagged = [...teamStats.querySelectorAll('.table-responsive')].filter((t) => !t.closest('[data-ptab]'));
            expect(untagged.map((t) => t.querySelector('caption, th')?.textContent?.trim())).toEqual([]);
            // the team toggle: away first, pressed, one button per player section
            const teams = [...wrap.querySelectorAll('[data-gp-team]')];
            expect(teams.map((b) => [b.getAttribute('data-gp-team'), b.getAttribute('aria-pressed')])).toEqual([['away', 'true'], ['home', 'false']]);
            expect(wrap.querySelector('#player-stats #away-stats-panel')).not.toBeNull();
            expect(wrap.querySelector('#player-stats #home-stats-panel')).not.toBeNull();
            expect(html).toMatch(PHONE_SCRIPT);
        });
    }
});
