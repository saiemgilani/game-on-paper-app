/**
 * /pricing and /pro list the odds pieces every Pro plan opens (utils/proOdds.ts proOddsItems): the odds board and the
 * basketball game page's Lines and Props panels and the NFL game page's props panel (ACC-2026-0367), each only while its
 * own flag is on for the viewer (owner 2026-12-11 23:05 ET, "Add when the flags go public"), so nothing changes for the
 * public until a flag launches.
 */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { FLAGS, isFlagLive } from '../src/utils/features';
import { proOddsItems } from '../src/utils/proOdds';
import { PLUS_VIEWER, PRO_VIEWER } from './helpers/viewers';

const ODDS = ['pro-odds', 'bball-lines', 'bball-props', 'nfl-props'] as const;
const WORDS = {
    'pro-odds': /^The odds board: /, 'bball-lines': /^Lines and markets on basketball game pages/, 'bball-props': /^Player props on (?!NFL)/,
    'nfl-props': /^Player props on NFL game pages/,
};
const saved = Object.fromEntries([...ODDS, 'pro', 'nba', 'wnba', 'mbb', 'wbb', 'nfl'].map((f) => [f, FLAGS[f]]));
afterEach(() => { for (const [k, v] of Object.entries(saved)) FLAGS[k] = v; });

describe('proOddsItems', () => {
    const on = (...off: string[]) => (f: string) => !off.includes(f);
    test('each piece is listed exactly while its own flag is on', () => {
        expect(proOddsItems(on()).map((i) => ODDS.find((f) => WORDS[f].test(i)))).toEqual([...ODDS]);
        for (const flag of ODDS) {
            const items = proOddsItems(on(flag));
            expect(items.some((i) => WORDS[flag].test(i)), flag).toBe(false);
            expect(items, flag).toHaveLength(ODDS.length - 1);
        }
        expect(proOddsItems(on(...ODDS))).toEqual([]);
    });
    test('a panel only with a league it renders on live; props name only the live props leagues', () => {
        expect(proOddsItems(on('nba', 'wnba', 'mbb', 'wbb', 'nfl')).map((i) => i.split(':')[0])).toEqual(['The odds board']);
        // the NFL panel with the NFL live alone
        expect(proOddsItems(on('nba', 'wnba', 'mbb', 'wbb')).map((i) => i.split(':')[0])).toEqual(['The odds board', 'Player props on NFL game pages with lines on file']);
        // women's college has no props upstream: with it the only league live, Lines alone
        const wbb = proOddsItems(on('nba', 'wnba', 'mbb'));
        expect(wbb.some((i) => WORDS['bball-lines'].test(i))).toBe(true);
        expect(wbb.some((i) => WORDS['bball-props'].test(i))).toBe(false);
        expect(proOddsItems(on('wnba')).find((i) => WORDS['bball-props'].test(i))).toMatch(/^Player props on NBA and Men's College Basketball game pages/);
    });
});

describe('the pages list them per flag, the same for every viewer', () => {
    const render = async (file: string, locals: Record<string, unknown>) => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: Page } = await import(/* @vite-ignore */ file);
        return container.renderToString(Page, { request: new Request(`https://gameonpaper.com${file.includes('pricing') ? '/pricing' : '/pro'}`), locals: locals as any });
    };
    const listed = (html: string) => !html.includes('id="pro-odds-includes"') ? [] : [...html.split('id="pro-odds-includes"')[1].split('</ul>')[0].matchAll(/<li>([^<]*)<\/li>/g)]
        .map((m) => m[1].replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    const VIEWERS = { free: {}, plus: { plus: PLUS_VIEWER }, pro: { pro: PRO_VIEWER }, admin: { adminAuthed: true } };

    test.each(['off', 'preview', 'on'] as const)('flags %s', async (state) => {
        FLAGS['pro'] = 'on'; FLAGS['nba'] = 'on'; FLAGS['nfl'] = 'on';
        for (const f of ODDS) FLAGS[f] = state;
        for (const [who, viewer] of Object.entries(VIEWERS)) {
            for (const preview of [false, true]) {
                const locals = { ...viewer, preview };
                const live = state === 'on' || (state === 'preview' && preview);
                const want = live ? proOddsItems((f) => isFlagLive(f, locals)) : [];
                expect(want, `${who}, preview ${preview}`).toHaveLength(live ? ODDS.length : 0);
                const pricing = await render('../src/pages/pricing.astro', locals);
                expect(listed(pricing), `pricing, ${who}, preview ${preview}`).toEqual(want);
                // nothing at all, not an empty list under its heading, while no piece is on
                expect(pricing.includes('Every plan also includes'), `pricing heading, ${who}, preview ${preview}`).toBe(live);
                // /pro renders for a Pro viewer only (the rest are sent to /pricing)
                if (who === 'pro') {
                    const pro = await render('../src/pages/pro/index.astro', locals);
                    expect(listed(pro), `/pro, preview ${preview}`).toEqual(want);
                    expect(pro.includes('Also in your plan'), `/pro heading, preview ${preview}`).toBe(live);
                }
            }
        }
    }, 120_000);
    test("an admin's per-request override lists or drops one piece; a public flag off is never listed", async () => {
        FLAGS['pro'] = 'on'; FLAGS['nba'] = 'on';
        for (const f of ODDS) FLAGS[f] = 'on';
        FLAGS['nfl'] = 'on';
        const items = listed(await render('../src/pages/pricing.astro', { adminAuthed: true, flagOverrides: { 'bball-props': false, 'nfl-props': false } }));
        expect(items.map((i) => i.split(' ')[0])).toEqual(['The', 'Lines']);
        FLAGS['bball-lines'] = 'off';
        expect(listed(await render('../src/pages/pricing.astro', { preview: true })).some((i) => WORDS['bball-lines'].test(i))).toBe(false);
    }, 60_000);
});
