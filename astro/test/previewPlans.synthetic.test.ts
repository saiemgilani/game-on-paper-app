// Launch simulation. Flag overrides belong to each request, never to the registry.
import type { AstroGlobal } from 'astro';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, describe, expect, test, vi } from 'vitest';
import Pricing from '../src/components/routes/PricingRoute.astro';
import { digestEnabled, PRO_SEASON, runProDigest } from '../src/resources/pro';
import { prepareLineupBuilder } from '../src/routes/basketball/lineupBuilder';
import { prepareTeamTonight } from '../src/routes/basketball/teamTonight';
import { isFeatureEnabled, isFeaturePublic, isFlagLive } from '../src/utils/features';
import { isPlusGatedPage, playerSectionLocked, plusTeaserPage } from '../src/utils/plus';
import { proAllows, PRO_TIERS } from '../src/utils/pro';
import { privacyParts } from '../src/utils/legalPages';
import { memEnv, SESSION, PRO_BUCKET } from './helpers/memKV';

const fake = vi.hoisted(() => ({
    prices: {} as Record<string, string>, checkout: false, impact: vi.fn(),
}));
vi.mock('astro:env/server', () => ({ getSecret: (key: string) => fake.prices[key] }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('../src/resources/billing', () => ({ billingConfigured: () => fake.checkout }));
vi.mock('../src/resources/sdv', () => ({ retrieveRows: async () => [] }));
vi.mock('../src/resources/currentImpact', () => ({ retrieveImpactUpdate: fake.impact }));
vi.mock('../src/static/teams.json', () => ({ default: { teams: [] } }));

afterEach(() => {
    fake.checkout = false;
    fake.prices = {};
    fake.impact.mockReset();
    delete memEnv.PRO_DIGEST_ENABLED;
    SESSION.m.clear();
    PRO_BUCKET.m.clear();
});

const switches = [
    'season-finder-v2', 'team-season-finder', 'season-finder-ask', 'game-finder', 'nfl-target-depth',
    'team-leaders', 'special-teams-leaders', 'coach-all-time', 'plus-teasers', 'legal-pages', 'pro-budget',
    'bball-player-roles', 'bball-matchup-projection', 'bball-player-table', 'bball-lineup-builder', 'bball-team-tonight',
    'cfb-roster-board', 'team-compare', 'team-series', 'cfb-conference-compare', 'team-history',
    'cfb-position-rooms', 'cfb-player-scores', 'cfb-depth-chart', 'cfb-coach-wins', 'cfb-coach-records',
    'cfb-line-board', 'cfb-bracket-picker', 'cfb-playoff-history', 'chart-embeds', 'data-error-report',
];
const viewer = (tier: 'free' | 'plus' | typeof PRO_TIERS[number]) => {
    const plan = { tier, expires: '2099-01-01' };
    return { plus: tier === 'free' ? undefined : plan, pro: tier === 'free' || tier === 'plus' ? undefined : plan };
};
const launch = Object.fromEntries([...switches, 'gop-plus', 'pro', 'nfl', 'nba', 'stat-search',
    'bball-current-impact', 'bball-play-styles', 'coaches'].map(flag => [flag, true]));

describe('preview visibility is separate from plan entitlement', () => {
    test.each(switches)('%s can be inspected but a plan never promotes it', flag => {
        for (const tier of ['free', 'plus', ...PRO_TIERS] as const) {
            const plan = viewer(tier);
            expect(isFeatureEnabled(flag, plan)).toBe(false);
            const preview = { ...plan, preview: true, flagOverrides: {} };
            expect(isFlagLive(flag, preview)).toBe(true);
            expect(isFeaturePublic(flag, preview)).toBe(false);
            expect(isFeatureEnabled(flag, { ...preview, flagOverrides: { [flag]: false } })).toBe(false);
        }
    });

    test.each(['free', 'plus', ...PRO_TIERS] as const)('%s sees the correct depth during a joint launch', tier => {
        const locals = { ...viewer(tier), flagOverrides: launch };
        expect(playerSectionLocked(locals)).toBe(tier === 'free');
        for (const flag of ['bball-player-table', 'bball-current-impact', 'bball-play-styles']) {
            expect(isFeatureEnabled(flag, locals)).toBe(tier !== 'free');
        }
        // The two-team projection switch is separate from the paid impact sections.
        expect(isFeatureEnabled('bball-matchup-projection', locals)).toBe(true);
    });

    test.each(PRO_TIERS)('%s requires separate roster and portal permissions', tier => {
        const paid = { tier, expires: '2099-01-01' };
        expect(proAllows(paid, '/pro/budget')).toBe(tier === 'pro' || tier === 'program');
        expect(proAllows(paid, '/pro/portal')).toBe(false);
        expect(proAllows({ ...paid, addons: ['portal'] }, '/pro/portal')).toBe(true);
    });

    test.each([prepareLineupBuilder, prepareTeamTonight])('locked NBA route %s skips the ratings read', async prepare => {
        const context = (impact: boolean) => ({
            locals: { flagOverrides: { ...launch, 'bball-current-impact': impact } },
            response: { headers: new Headers() }, url: new URL('https://offline.invalid/'),
        }) as unknown as AstroGlobal;
        expect(await prepare(context(true))).toEqual({ locked: true });
        expect(await prepare(context(false))).toEqual({ notFound: true });
        expect(fake.impact).not.toHaveBeenCalled();
    });

    test.each(['', '/nfl'])('%s football teaser and finder paths have different gates', prefix => {
        const locals = { flagOverrides: launch };
        for (const path of ['/games/find', '/search/team-seasons', '/search/seasons']) {
            expect(isPlusGatedPage(prefix + path, locals)).toBe(true);
            expect(plusTeaserPage(prefix + path, locals)).toBe(false);
        }
        for (const url of ['/leaders/teams?view=programs', '/leaders/special-teams?view=punting', '/coaches/pace?view=seasons']) {
            const { pathname, searchParams } = new URL(prefix + url, 'https://offline.invalid');
            expect(isPlusGatedPage(pathname, locals, searchParams)).toBe(true);
            expect(plusTeaserPage(pathname, locals, searchParams)).toBe(true);
            expect(plusTeaserPage(pathname, { flagOverrides: { ...launch, 'plus-teasers': false } }, searchParams)).toBe(false);
        }
    });

    test('whole-board gates take over only once Plus launches', () => {
        for (const url of ['/head-coaches/records', '/lines', '/rooms?room=receivers']) {
            const { pathname, searchParams } = new URL(url, 'https://offline.invalid');
            expect(isPlusGatedPage(pathname, { flagOverrides: launch }, searchParams), url).toBe(true);
            expect(isPlusGatedPage(pathname, { flagOverrides: { ...launch, 'gop-plus': false } }, searchParams), url).toBe(false);
        }
    });
});

test('only the explicit portal-window setting enables delivery', () => {
    for (const value of [undefined, '0', 'yes', 'true', 1, '1']) {
        memEnv.PRO_DIGEST_ENABLED = value;
        expect(digestEnabled()).toBe(value === '1');
    }
});

test('portal mail rechecks the add-on and selects only yesterday in UTC', async () => {
    const entrants = ['2030-01-02', '2030-01-03', '2030-01-04'].map((entered, index) => ({
        entered, name: 'Synthetic ' + index, position: 'WR', from_team: 'Test',
    }));
    await PRO_BUCKET.put('pro/' + PRO_SEASON + '/portal/board.json', JSON.stringify({ rendered: 'test', entrants }));
    const accounts = [
        { tier: 'pro', addons: ['portal'] }, { tier: 'pro', addons: [] },
        { tier: 'plus', addons: [] }, { tier: 'pro', addons: ['portal'], expires: '2000-01-01' },
    ];
    for (const [index, account] of accounts.entries()) {
        const address = 'reader' + index + '@example.org';
        await SESSION.put('pro:ent:' + address, JSON.stringify({ expires: '2099-01-01', ...account }));
        await SESSION.put('pro:filters:' + address, JSON.stringify({ pos: 'WR' }));
    }
    const delivered: { to: string; text: string }[] = [];
    const sent = await runProDigest('2030-01-03', '2030-01-04', 'https://offline.invalid', async ({ to, text }) => {
        delivered.push({ to, text });
        return true;
    });
    expect(sent).toBe(1);
    expect(delivered.map(row => row.to)).toEqual(['reader0@example.org']);
    expect(delivered[0].text).toContain('Synthetic 1');
    expect(delivered[0].text).not.toMatch(/Synthetic [02]/);
});

test('report disclosure and the challenge require separate setup checks', () => {
    const locals = { flagOverrides: { 'data-error-report': true } };
    const partial = privacyParts(locals, name => name === 'TURNSTILE_SITE_KEY' ? 'synthetic' : undefined);
    expect(partial).toMatchObject({ dataReports: true, turnstile: false });
    const both = (name: string) => name.startsWith('TURNSTILE_') ? 'synthetic' : undefined;
    expect(privacyParts(locals, both)).toMatchObject({ dataReports: true, turnstile: true });
    expect(privacyParts({ flagOverrides: { 'data-error-report': false } }, both).dataReports).toBe(false);
});

test.each([false, true])('Plus card keeps annual and monthly values aligned, checkout %s', async checkout => {
    fake.prices = { PLUS_PRICE_MONTHLY: '$6/mo', PLUS_PRICE_ANNUAL: '$55/yr' };
    fake.checkout = checkout;
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const locals = { league: 'cfb', preview: true, flagOverrides: { pro: false, 'gop-plus': true } } as unknown as App.Locals;
    const html = await container.renderToString(Pricing, { locals, request: new Request('https://offline.invalid/pricing') });
    const table = html.split('id="plus-card"')[1].split('</table>')[0];
    expect(table).toMatch(/Annual[\s\S]*Monthly/);
    expect(table).toMatch(/\$55\/yr[\s\S]*\$6\/mo/);
    expect(table).not.toContain('data-price-placeholder');
    expect(html.includes('id="plus-checkout"')).toBe(checkout);
    if (checkout) {
        expect(table).toMatch(/\$55\/yr[\s\S]*value="gop_plus_annual"[\s\S]*\$6\/mo[\s\S]*value="gop_plus_monthly"/);
        expect(html).toContain('$6 a month or $55 a year');
    } else {
        expect(table.match(/Coming soon/g)).toHaveLength(2);
        expect(table).not.toContain('Subscribe');
    }
});
