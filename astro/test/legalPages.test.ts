import './helpers/basketballPreview';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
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
import { legalReady, privacyParts, TERMS_VERSION, termsVersion } from '../src/utils/legalPages';

const PART_FLAGS = ['starred-players-sync', 'bball-starred-players', 'nba', 'gop-plus', 'follow-alerts', 'web-push', 'pwa', 'data-error-report'];
const STARS = { 'starred-players-sync': true, 'bball-starred-players': true, nba: true, 'gop-plus': true };
const PUSH = { 'web-push': true, pwa: true };
const ALERTS = { ...PUSH, 'follow-alerts': true, 'gop-plus': true };
// the shape of a pair (65 and 32 bytes), which is what turns the bell on; not a real one
const VAPID = { VAPID_PUBLIC_KEY: Buffer.alloc(65, 4).toString('base64url'), VAPID_PRIVATE_KEY: Buffer.alloc(32, 1).toString('base64url') };
const flags = (on: boolean) => Object.fromEntries(PART_FLAGS.map((f) => [f, on]));
const ALL_SECRETS = {
    GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', TURNSTILE_SITE_KEY: 'c', TURNSTILE_SECRET_KEY: 'd',
    SDV_ADMIN_TOKEN: 'f', ACCOUNT_CLEANUP: '1', ...VAPID,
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
    });
    test('ready means a real date and an address', () => {
        expect(legalReady('January 1, 2030', '1 Main St, Tallahassee, FL 32301')).toBe(true);
        for (const date of [null, '', 'soon', '2030-01-01', 'February 30, 2030']) expect(legalReady(date, '1 Main St'), String(date)).toBe(false);
        for (const address of [null, '', '  ']) expect(legalReady('January 1, 2030', address), String(address)).toBe(false);
    });
    test.each(['terms', 'privacy'] as const)('off: /%s goes to the 404 page', async (name) => {
        // Astro.rewrite, which a container has no route for
        await expect(page(name, { preview: true, flagOverrides: { 'legal-pages': false } })).rejects.toThrow('/404');
        await expect(page(name, {})).rejects.toThrow('/404');
    });
});

describe('the terms a buyer agrees to', () => {
    // A sale records the version alone (gop_terms), so one version must always mean one text. If this fails you changed
    // /terms: give the text a new version in utils/legalPages.ts, then put the new pair here, and keep git's copy of the old.
    test('a version names one text', () => {
        const text = readFileSync(new URL('../src/pages/terms.astro', import.meta.url), 'utf8').split('<div class="container')[1].replace(/\s+/g, ' ');
        expect([TERMS_VERSION, createHash('sha256').update(text).digest('hex').slice(0, 16)]).toEqual(['draft-2026-12-26', '76b069c4a5cdd5e0']);
        // the checkout box leaves these to the terms, where a card above Section 8 calls them out
        expect(text).toMatch(/8\. Disputes<\/h2> <div class="card mb-3"> <div class="card-body"> <p class="mb-0"><strong>Please read this section\. It affects your rights\.<\/strong> [^<]*Leon County, Florida[^<]*class action[^<]*jury trial/);
        expect(text).toContain('state or federal courts in Leon County, Florida');
    });
    test("checkout goes public only with the pages it links: 'legal-pages' first, and Pro's own terms", () => {
        for (const flag of ['gop-plus', 'pro'] as const) if (FLAGS[flag] === 'on') expect(FLAGS['legal-pages'], flag).toBe('on');
        if (FLAGS.pro !== 'on') return;
        // Pro has its own contract: the page, and a Pro form that links it and posts its version, not the shared one
        expect(existsSync(new URL('../src/pages/pro/terms.astro', import.meta.url))).toBe(true);
        expect(readFileSync(new URL('../src/components/routes/PricingRoute.astro', import.meta.url), 'utf8')).toContain('/pro/terms');
    });
    test('a mistyped effective date keeps the draft version instead of breaking the pages', () => {
        expect(termsVersion('January 1, 2030')).toBe('2030-01-01');
        for (const date of [null, 'soon', 'Janury 41, 2030']) expect(termsVersion(date), String(date)).toMatch(/^draft-/);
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
        ['starred players', STARS, {}, 'Starred basketball players'],
        ['followed teams', ALERTS, {}, 'Alerts for teams and players you follow'],
        ['final scores', PUSH, VAPID, 'Final-score notifications'],
        ['offline pages', { pwa: true }, {}, 'so they load without a connection'],
        ['data error reports', { 'data-error-report': true }, {}, 'Data error reports'],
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
        const google = "you sign in on Google's own site";
        const makers = "your browser's maker (such as Google, Apple, Mozilla or Microsoft) delivers them";
        const named = async (over: Record<string, boolean>) => {
            const body = await text('privacy', shown(over));
            return [line, google, makers].map((s) => body.includes(s));
        };
        expect(await named({})).toEqual([false, false, false]);
        expect(await named(ALERTS)).toEqual([true, false, true]);
        Object.assign(secrets, VAPID);
        expect(await named(PUSH)).toEqual([true, false, true]);
        for (const k of Object.keys(secrets)) delete secrets[k];
        Object.assign(secrets, { GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b' });
        expect(await named({})).toEqual([true, true, false]);
    });

    // the API host reports to it whatever the Worker's own secrets say
    test('privacy: the optional Season Finder reader explains the transfer and cache', async () => {
        const body = await text('privacy', shown({}));
        expect(body).toContain('When an administrator requests an AI interpretation');
        expect(body).toContain('Anthropic to suggest search filters');
        expect(body).toContain('seven days');
        expect(body).toContain('Leave personal information out of searches');
    });

    test('privacy: Sentry is always named', async () => {
        expect(await text('privacy', shown({}))).toContain('Sentry (error reports;');
    });

    // a cached copy would miss a feature turned on since
    test.each(['terms', 'privacy'] as const)('/%s sets no cache time', (name) => {
        expect(readFileSync(new URL(`../src/pages/${name}.astro`, import.meta.url), 'utf8')).not.toContain('cache?.set');
    });
});

describe('privacyParts', () => {
    test('half a pair is off', () => {
        for (const k of ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) expect(parts({}, { [k]: 'x' }).google).toBe(false);
        for (const k of ['TURNSTILE_SITE_KEY', 'TURNSTILE_SECRET_KEY']) expect(parts({}, { [k]: 'x' }).turnstile).toBe(false);
    });
    // each needs everything its own code needs (utils/plus.ts, utils/followAlerts.ts, components/game/PushFollow.astro)
    test.each([['stars', STARS, {}], ['alerts', ALERTS, {}], ['push', PUSH, VAPID]] as const)('%s: any one prerequisite missing is off', (key, need, secret) => {
        expect(parts(need, secret)[key]).toBe(true);
        for (const f of Object.keys(need)) expect(parts({ ...need, [f]: false }, secret)[key], f).toBe(false);
        for (const k of Object.keys(secret)) {
            expect(parts(need, { ...secret, [k]: '' })[key], k).toBe(false);
            expect(parts(need, { ...secret, [k]: 'not a key' })[key], k).toBe(false);
        }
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
