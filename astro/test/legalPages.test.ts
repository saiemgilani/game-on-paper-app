import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';

// /terms and /privacy ('legal-pages') and their footer line.
const secrets: Record<string, string> = {};
vi.mock('astro:env/server', async (orig) => ({
    ...await orig<Record<string, unknown>>(),
    getSecret: (name: string) => secrets[name],
}));

import { FLAGS } from '../src/utils/features';
import { EFFECTIVE_DATE, legalReady, MAILING_ADDRESS, privacyParts } from '../src/utils/legalPages';

const PART_FLAGS = ['starred-players-sync', 'gop-plus', 'follow-alerts', 'web-push', 'pwa', 'data-error-report'];
const flags = (on: boolean) => Object.fromEntries(PART_FLAGS.map((f) => [f, on]));
const ALL_SECRETS = {
    GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', TURNSTILE_SITE_KEY: 'c', TURNSTILE_SECRET_KEY: 'd',
    SENTRY_DSN: 'e', SDV_ADMIN_TOKEN: 'f', ACCOUNT_CLEANUP: '1',
};
const parts = (over: Record<string, boolean>, s: Record<string, string> = {}, locals = {}) =>
    privacyParts({ flagOverrides: { ...flags(false), ...over }, ...locals } as any, (n) => s[n]);

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
afterEach(() => { for (const k of Object.keys(secrets)) delete secrets[k]; });

const page = async (name: 'terms' | 'privacy', locals: Record<string, unknown>) => {
    const { default: Page } = name === 'terms' ? await import('../src/pages/terms.astro') : await import('../src/pages/privacy.astro');
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${name}`), locals: renderLocals({ league: 'cfb', ...locals }) });
};
/** The page's own block, as text: up to the footer's first script. */
const text = async (name: 'terms' | 'privacy', locals: Record<string, unknown>) => {
    const html = withoutRoot(await (await page(name, locals)).text());
    const from = html.indexOf('data-flag="legal-pages"');
    expect(from).toBeGreaterThan(0);
    return html.slice(from, html.indexOf('<script', from)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
};

describe('the flag', () => {
    // the page must not go public saying "to be set"
    test("is not 'on' while the date or the address is missing", () => {
        if (FLAGS['legal-pages'] === 'on') expect(legalReady()).toBe(true);
        expect(legalReady()).toBe(EFFECTIVE_DATE !== null && MAILING_ADDRESS !== null);
    });
    test.each(['terms', 'privacy'] as const)('off: /%s goes to the 404 page', async (name) => {
        // Astro.rewrite, which a container has no route for
        await expect(page(name, { preview: true, flagOverrides: { 'legal-pages': false } })).rejects.toThrow('/404');
        await expect(page(name, {})).rejects.toThrow('/404');
    });
});

describe('the pages', () => {
    const shown = (over: Record<string, boolean>) => ({ preview: true, flagOverrides: { ...flags(false), ...over } });

    test.each(['terms', 'privacy'] as const)('/%s: one title, no unfilled marker, and a draft says so', async (name) => {
        for (const on of [false, true]) {
            if (on) Object.assign(secrets, ALL_SECRETS);
            const body = await text(name, shown(flags(on)));
            expect(body).not.toMatch(/\{\{|\}\}|\[\[|\]\]|\*\*|\bundefined\b|\bnull\b|\bNaN\b|\bfalse\b|\btrue\b/);
            expect(body.includes('Draft: not in effect yet.')).toBe(!legalReady());
            expect(body.includes('(to be set)')).toBe(!legalReady());
        }
        const html = await (await page(name, shown({}))).text();
        expect(html.match(/<h1/g)).toHaveLength(1);
        expect(html).toContain(`<link rel="canonical" href="https://gameonpaper.com/${name}"`);
    });

    test('the terms link to what they name', async () => {
        const html = await (await page('terms', shown({}))).text();
        for (const href of ['/privacy', '/account', '/pricing#plus', 'mailto:support@gameonpaper.com']) expect(html).toContain(`href="${href}"`);
    });

    // [what turns the part on, a phrase only that part has]
    const PARTS: [string, Record<string, boolean>, Record<string, string>, string][] = [
        ['Google sign-in', {}, { GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' }, "you sign in on Google's own site"],
        ['the bot check', {}, { TURNSTILE_SITE_KEY: 'c', TURNSTILE_SECRET_KEY: 'd' }, 'Cloudflare Turnstile'],
        ['starred players', { 'starred-players-sync': true, 'gop-plus': true }, {}, 'Starred basketball players'],
        ['followed teams', { 'follow-alerts': true }, {}, 'Alerts for teams and players you follow'],
        ['final scores', { 'web-push': true }, {}, 'Final-score notifications'],
        ['offline pages', { pwa: true }, {}, 'so they load without a connection'],
        ['data error reports', { 'data-error-report': true }, {}, 'Data error reports'],
        ['Sentry', {}, { SENTRY_DSN: 'e' }, 'Sentry'],
        ['the feedback copy', {}, { SDV_ADMIN_TOKEN: 'f' }, 'a copy of the feedback you send'],
        ['the clean-up', {}, { ACCOUNT_CLEANUP: '1' }, 'for 12 months after it ends'],
    ];
    test.each(PARTS)('privacy: %s shows only while it is on', async (_name, over, secret, phrase) => {
        expect(await text('privacy', shown({}))).not.toContain(phrase);
        Object.assign(secrets, secret);
        expect(await text('privacy', shown(over))).toContain(phrase);
    });

    test('privacy: one answer on how long an account is kept', async () => {
        const kept = 'Until you delete your account, except billing records';
        expect(await text('privacy', shown({}))).toContain(kept);
        secrets.ACCOUNT_CLEANUP = 'count'; // only logs: nothing is deleted
        expect(await text('privacy', shown({}))).toContain(kept);
        secrets.ACCOUNT_CLEANUP = '1';
        expect(await text('privacy', shown({}))).not.toContain(kept);
    });

    test('privacy: the companies that act for the reader go with the features that use them', async () => {
        const line = 'companies that act for you rather than us';
        expect(await text('privacy', shown({}))).not.toContain(line);
        expect(await text('privacy', shown({ 'web-push': true }))).toContain(line);
    });
});

describe('privacyParts', () => {
    test('half a pair is off', () => {
        for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) expect(parts({}, { [k]: 'x' }).google).toBe(false);
        for (const k of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']) expect(parts({}, { [k]: 'x' }).turnstile).toBe(false);
        expect(parts({ 'starred-players-sync': true }).stars).toBe(false);
        expect(parts({ 'gop-plus': true }).stars).toBe(false);
    });
    test('all on, all off', () => {
        expect(new Set(Object.values(parts(flags(true), ALL_SECRETS)))).toEqual(new Set([true]));
        expect(new Set(Object.values(parts({})))).toEqual(new Set([false]));
    });
    // a preview viewer reads the public's policy, not one about features the public doesn't have
    test('a preview cookie turns nothing on', () => {
        const previewed = privacyParts({ preview: true } as any, () => undefined);
        const visitor = privacyParts({} as any, () => undefined);
        expect(previewed).toEqual(visitor);
    });
});

describe('the footer line', () => {
    const footer = async (locals: Record<string, unknown>, url = 'https://gameonpaper.com/teams') => {
        const { default: Footer } = await import('../src/components/Footer.astro');
        return container.renderToString(Footer, { request: new Request(url), locals: renderLocals(locals) });
    };
    test('off: nothing', async () => {
        for (const locals of [{ league: 'cfb' }, { league: 'nfl', preview: true, flagOverrides: { 'legal-pages': false } }]) {
            const html = await footer(locals);
            expect(html).not.toContain('legal-pages');
            expect(html).not.toMatch(/href="\/(terms|privacy)"/);
        }
    });
    test.each(['cfb', 'nfl', 'nba'])('[%s] preview: the same two links in every league', async (league) => {
        const html = await footer({ league, preview: true });
        expect(html.match(/href="\/terms"/g)).toHaveLength(1);
        expect(html.match(/href="\/privacy"/g)).toHaveLength(1);
    });
    test("an admin's view rides along", async () => {
        expect(await footer({ league: 'cfb', preview: true, adminAuthed: true }, 'https://gameonpaper.com/teams?flags=legal-pages:on')).toMatch(/href="\/terms\?flags=legal-pages/);
    });
});

describe('the sitemap', () => {
    test('lists both only once public', async () => {
        const { GET } = await import('../src/pages/sitemap.xml');
        const was = FLAGS['legal-pages'];
        const list = async () => (await ((GET as any)({} as any) as Response).text()).match(/<loc>https:\/\/gameonpaper\.com\/(terms|privacy)<\/loc>/g) ?? [];
        try {
            FLAGS['legal-pages'] = 'preview';
            expect(await list()).toHaveLength(0);
            FLAGS['legal-pages'] = 'on';
            expect(await list()).toHaveLength(2);
        } finally { FLAGS['legal-pages'] = was; }
    });
});
