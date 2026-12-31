import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { loadGzJson, parseTable, tableWithHeading, text } from './helpers/tables';

// TFD-4 conference hub: the URL contract, the season / member / defense / compare logic (against the real Data API
// capture, test/fixtures/cfb-conference-ladder.json.gz), the page and the 'cfb-conference-hub' gate. Expected values
// are from an independent Python pass over the same capture, not from this module.
const fixture = loadGzJson('cfb-conference-ladder.json.gz');
const seen: string[] = [];
let respond: () => Response = () => new Response(JSON.stringify({ data: fixture.data }), { status: 200 });
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (String(url).endsWith('/v1/meta')) return new Response('{}', { status: 200 });
        seen.push(String(url));
        return respond();
    },
}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

import { onRequest } from '../src/middleware';
import { ADMIN_COOKIE, mintAdminCookie } from '../src/utils/adminSession';
import { FLAGS } from '../src/utils/features';
import { conferenceFromSlug, hubSeasons, isConferenceHubPath, members, parseHubRequest, topDefenses } from '../src/utils/conferenceHub';
import { CONFERENCE_LINES, conferenceSeasons } from '../src/utils/conferenceLadder';
import ConferenceHubPage from '../src/components/conferences/ConferenceHubPage.astro';
import ConferenceLadderPage from '../src/components/conferences/ConferenceLadderPage.astro';
import HubRoute from '../src/pages/conference/[slug].astro';
import { GET as sitemap } from '../src/pages/sitemap.xml';

beforeEach(() => { seen.length = 0; respond = () => new Response(JSON.stringify({ data: fixture.data }), { status: 200 }); });

const rows = fixture.data;
const stats = conferenceSeasons(rows);
const q = (s: string) => new URLSearchParams(s);

describe('the URL contract', () => {
    test('paths and slugs', () => {
        for (const p of ['/conference/sec', '/conference/big-ten/', '/conference']) expect(isConferenceHubPath(p), p).toBe(true);
        for (const p of ['/conferences', '/conference/sec/x', '/conferencex/sec', '/']) expect(isConferenceHubPath(p), p).toBe(false);
        expect(CONFERENCE_LINES).toHaveLength(12);
        expect(conferenceFromSlug('big-ten')).toBe('Big Ten');
        expect(conferenceFromSlug('pac-12')).toBe('Pac-12');
        expect(conferenceFromSlug('pac-10')).toBeUndefined();
        expect(conferenceFromSlug('fbs-independents')).toBeUndefined();
    });

    test('the default season is the latest the conference played', () => {
        expect(parseHubRequest('sec', q(''), stats)).toMatchObject({ conference: 'SEC', season: 2026, vs: null });
        expect(parseHubRequest('big-east', q(''), stats)).toMatchObject({ conference: 'Big East', season: 2012 });
        expect(parseHubRequest('western-athletic', q('season=2004'), stats)).toMatchObject({ season: 2004 });
    });

    test("a second conference that played that season; an empty one is none; other keys are not the hub's", () => {
        expect(parseHubRequest('sec', q('season=2025&vs=big-ten'), stats)).toMatchObject({ season: 2025, vs: 'Big Ten' });
        expect(parseHubRequest('sec', q('season=2025&vs='), stats)).toMatchObject({ season: 2025, vs: null });
        // an admin's overrides pass through (the cache key already drops unlisted keys: utils/cacheKey.ts)
        expect(parseHubRequest('sec', q('flags=cfb-conference-hub:on&season=2025&admin_view=preview'), stats)).toMatchObject({ season: 2025 });
    });

    test('anything else redirects to the canonical URL', () => {
        const r = (slug: string, s: string) => parseHubRequest(slug, q(s), stats);
        expect(r('sec', 'season=1999')).toEqual({ redirect: '/conference/sec' });
        expect(r('sec', 'season=02025')).toEqual({ redirect: '/conference/sec' });
        expect(r('sec', 'season=2025&season=2024')).toEqual({ redirect: '/conference/sec' });
        expect(r('big-east', 'season=2013')).toEqual({ redirect: '/conference/big-east' });
        expect(r('sec', 'season=2025&vs=big-east')).toEqual({ redirect: '/conference/sec?season=2025' });
        expect(r('sec', 'season=2025&vs=sec')).toEqual({ redirect: '/conference/sec?season=2025' });
        expect(r('sec', 'season=2025&vs=Big-Ten')).toEqual({ redirect: '/conference/sec?season=2025&vs=big-ten' });
        expect(r('sec', 'season=2025&vs=big-ten&vs=acc')).toEqual({ redirect: '/conference/sec?season=2025' });
        expect(r('sec', 'season=1999&vs=big-ten')).toEqual({ redirect: '/conference/sec' });
        expect(r('SEC', '')).toEqual({ redirect: '/conference/sec' });
        expect(r('nope', '')).toEqual({ notFound: true });
    });
});

describe('the hub numbers', () => {
    test('a season: averages and the rank among its tier', () => {
        const sec = hubSeasons(stats, 'SEC');
        expect(sec).toHaveLength(23);
        expect(sec[0].season).toBe(2026);
        const s25 = sec.find((h) => h.season === 2025)!;
        expect(s25).toMatchObject({ teams: 16, tierName: 'Power 4' });
        expect(s25.values.net_adj_epa).toBeCloseTo(0.196, 3);
        expect(s25.values.adj_off_epa).toBeCloseTo(0.0979, 4);
        expect(s25.values.adj_def_epa).toBeCloseTo(-0.0981, 4);
        expect(s25.ranks.net_adj_epa).toMatchObject({ rank: 1, of: 4 });
        const be = hubSeasons(stats, 'Big East').find((h) => h.season === 2010)!;
        expect(be).toMatchObject({ teams: 8, tierName: 'Group of 5' });
        expect(be.ranks.net_adj_epa).toMatchObject({ rank: 1, of: 6 });
    });

    test('members, best Net first, and the five best defenses', () => {
        const sec = members(rows, 'SEC', 2025);
        expect(sec).toHaveLength(16);
        expect(sec.slice(0, 3).map((r) => r.pos_team)).toEqual(['Texas A&M', 'Vanderbilt', 'Georgia']);
        expect(sec[0].net_adj_epa_rank).toBe(8);
        expect(sec.at(-1)!.pos_team).toBe('Florida');
        expect(topDefenses(sec).map((r) => [r.pos_team, r.adj_def_epa_rank])).toEqual([['Oklahoma', 4], ['Georgia', 10], ['Missouri', 12], ['Texas A&M', 13], ['Texas', 15]]);
        expect(topDefenses(members(rows, 'Mountain West', 2026)).map((r) => r.pos_team).slice(0, 3)).toEqual(['New Mexico', 'North Dakota State', 'Nevada']);
        // the Pac-10 seasons are the Pac-12's
        expect(members(rows, 'Pac-12', 2010)).toHaveLength(10);
    });
});

const render = async (Component: any, props: Record<string, unknown>, url = 'https://gameonpaper.com/conference/sec', flags: Record<string, boolean> = { 'cfb-conference-hub': true }) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    return container.renderToString(Component, { props, request: new Request(url), locals: { league: 'cfb', flagOverrides: flags } as any });
};
const view = (conference: string, season: number, vs: string | null = null) => ({ rows, stats, season, vs, seasons: hubSeasons(stats, conference).map((h) => h.season) });

describe('the page', () => {
    test('SEC 2025 against the Big Ten: KPIs, members, defenses, compare, every season', async () => {
        const html = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025, 'Big Ten'), stamp: null });
        expect(html).toContain('<h1 class="h3">SEC</h1>');
        expect(text(html)).toContain('Season: 2025, a Power 4 conference.');
        const kpi = parseTable(tableWithHeading(html, 'Teams')!);
        expect(kpi.rows[1]).toEqual(['16', '+0.20 1st of 4', '+0.10 1st of 4', '-0.10 1st of 4', 'Texas A&M']);
        const team = parseTable(tableWithHeading(html, 'Team')!);
        expect(team.rows).toHaveLength(17);
        expect(team.rows[1][0]).toBe('Texas A&M');
        expect(team.rows[1][1]).toBe('+0.37 #8');
        expect(team.rowHtml[1]).toContain('href="/year/2025/team/245"');
        expect(team.rowHtml[1]).toMatch(/width="20" height="20"/);
        expect(team.rowHtml[1]).toContain("combiner/i?img=/i/teamlogos/ncaa/500/245.png&amp;h=40&amp;w=40");
        // team 61's name renders lowercase through cleanField, the site's deliberate easter egg (design-conventions §8)
        const def = parseTable(tableWithHeading(html, 'Rk')!);
        expect(def.rows.slice(1).map((r) => [r[1], r[2]])).toEqual([['Oklahoma', '-0.28 #4'], ['georgia', '-0.19 #10'], ['Missouri', '-0.18 #12'], ['Texas A&M', '-0.17 #13'], ['Texas', '-0.17 #15']]);
        const cmp = parseTable(tableWithHeading(html, '2025')!);
        expect(cmp.headers).toEqual(['2025', 'SEC', 'Big Ten']);
        expect(cmp.rows.find((r) => r[0] === 'Teams')).toEqual(['Teams', '16', '18']);
        expect(cmp.rows.find((r) => r[0] === 'Net Adj EPA/Play')).toEqual(['Net Adj EPA/Play', '+0.20 1st of 4', '+0.14 2nd of 4']);
        const seasons = parseTable(tableWithHeading(html, 'Season')!);
        expect(seasons.rows).toHaveLength(24);
        expect(seasons.rows[1][0]).toBe('2026');
        expect(seasons.rows.find((r) => r[0] === '2023')![1]).toBe('Power 5');
        expect(html).toContain('<option value="2025" selected>2025</option>');
        expect(html).toContain('<option value="big-ten" selected>Big Ten</option>');
    }, 30_000);

    // the size rule (utils/conferenceLadder.ts MIN_RANKED_TEAMS), from the ladder's one ranking: the two-team Pac-12 of
    // 2024 and 2025 keeps its averages but has no rank, and says why; expected ranks worked out outside this module (a Python pass over the capture)
    test('the two-team Pac-12 of 2025: averages, "not ranked" and why; ranked again in 2026', async () => {
        const pac = hubSeasons(stats, 'Pac-12');
        for (const season of [2024, 2025]) {
            const h = pac.find((x) => x.season === season)!;
            expect(h).toMatchObject({ teams: 2, tierName: 'Group of 6' });
            expect(Object.values(h.ranks), String(season)).toEqual([null, null, null]);
        }
        expect(pac.find((x) => x.season === 2026)!.ranks.net_adj_epa).toMatchObject({ rank: 1, of: 6 });
        expect(hubSeasons(stats, 'Mountain West').find((x) => x.season === 2025)!.ranks.net_adj_epa).toMatchObject({ rank: 2, of: 5 });

        const html = await render(ConferenceHubPage, { conference: 'Pac-12', view: view('Pac-12', 2025, 'Mountain West'), stamp: null }, 'https://gameonpaper.com/conference/pac-12');
        expect(text(html)).toContain('A conference whose average rests on fewer than 7 FBS teams in a season is not ranked that season.');
        expect(html).toContain('too few teams that season to rank among the season');
        const kpi = parseTable(tableWithHeading(html, 'Teams')!);
        expect(kpi.rows[1].slice(0, 4)).toEqual(['2', '-0.07 not ranked', '-0.10 not ranked', '-0.03 not ranked']);
        expect(text(html)).toContain('Not ranked in 2025: its averages rest on 2 FBS teams, fewer than the 7 a conference needs to be ranked.');
        const cmp = parseTable(tableWithHeading(html, '2025')!);
        expect(cmp.rows.find((r) => r[0] === 'Net Adj EPA/Play')).toEqual(['Net Adj EPA/Play', '-0.07 not ranked', '-0.09 2nd of 5']);
        const seasons = parseTable(tableWithHeading(html, 'Season')!);
        expect(seasons.rows.find((r) => r[0] === '2025')![3]).toBe('-0.07 not ranked');
        expect(seasons.rows.find((r) => r[0] === '2026')![3]).toBe('-0.04 1st of 6');
        expect(seasons.rows.find((r) => r[0] === '2023')![3]).toMatch(/ of 5$/);

        // a ranked conference: no note, and every season of every metric carries a rank
        const sec = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025), stamp: null });
        expect(sec).not.toContain('id="conference-hub-not-ranked"');
        expect(sec).toContain('its rank among the season');
        const secSeasons = parseTable(tableWithHeading(sec, 'Season')!).rows.slice(1);
        expect(secSeasons).toHaveLength(23);
        for (const r of secSeasons) for (const c of r.slice(3)) expect(c, r[0]).toMatch(/ of \d$/);
    }, 30_000);

    test('no second conference: the prompt, not a table; a Group conference across tiers says so', async () => {
        const html = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025), stamp: null });
        expect(text(html)).toContain('Pick a second conference to set its 2025 beside this one.');
        expect(html).toContain('id="conference-hub-compare-empty"');
        const mixed = await render(ConferenceHubPage, { conference: 'Mountain West', view: view('Mountain West', 2026, 'SEC'), stamp: null });
        expect(mixed).toContain("Each rank is among its own tier's conferences.");
        expect(text(mixed)).toContain('Season: 2026, a Group of 6 conference.');
    }, 30_000);

    test('a failed read says the hub is unavailable', async () => {
        const html = await render(ConferenceHubPage, { conference: 'SEC', view: null, stamp: null });
        expect(html).toContain('id="conference-hub-unavailable"');
        expect(html).not.toContain('conference-hub-controls');
    }, 30_000);

    test('the route: one read, and a non-canonical URL is a 302 that keeps the preview surface and admin overrides', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const go = (u: string) => container.renderToResponse(HubRoute, { params: { slug: 'sec' }, request: new Request(u), locals: { league: 'cfb' } as any });
        const ok = await go('https://gameonpaper.com/conference/sec?season=2025');
        expect(ok.status).toBe(200);
        expect(seen.filter((u) => u.includes('/team_summaries'))).toHaveLength(1);
        expect(parseTable(tableWithHeading(await ok.text(), 'Teams')!).rows[1][0]).toBe('16');
        const moved = await go('https://gameonpaper.com/conference/sec?season=1999');
        expect(moved.status).toBe(302);
        expect(moved.headers.get('Location')).toBe('/conference/sec');
        const admin = await go('https://gameonpaper.com/conference/sec?flags=cfb-conference-hub:on&season=1999');
        expect(admin.headers.get('Location')).toBe('/conference/sec?flags=cfb-conference-hub%3Aon');
        const preview = await go('https://gameonpaper.com/preview/conference/sec?season=1999');
        expect(preview.headers.get('Location')).toBe('/preview/conference/sec');
    }, 30_000);

    test('the route: an unknown slug costs no read; a failed read is never cached', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const go = (u: string, slug: string) => container.renderToResponse(HubRoute, { params: { slug }, request: new Request(u), locals: { league: 'cfb' } as any });
        await go('https://gameonpaper.com/conference/nope', 'nope').catch(() => undefined);
        expect(seen.filter((u) => u.includes('/team_summaries'))).toHaveLength(0);
        respond = () => new Response('nope', { status: 500 });
        const down = await go('https://gameonpaper.com/conference/sec', 'sec');
        expect(down.headers.get('Cache-Control')).toBe('no-store');
        expect(await down.text()).toContain('id="conference-hub-unavailable"');
    }, 30_000);

    test("the form keeps an admin's overrides, and the ladder link waits for the ladder's flag", async () => {
        // 'cfb-conference-ladder' is public, so the ladder-off render turns it off by override
        const html = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025), stamp: null }, 'https://gameonpaper.com/conference/sec?flags=cfb-conference-hub:on', { 'cfb-conference-hub': true, 'cfb-conference-ladder': false });
        expect(html).toContain('<input type="hidden" name="flags" value="cfb-conference-hub:on">');
        expect(html).toContain('action="/conference/sec"');
        expect(html).not.toContain('href="/conferences"');
        const both = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025), stamp: null }, undefined, { 'cfb-conference-hub': true, 'cfb-conference-ladder': true });
        expect(both).toContain('href="/conferences"');
        expect(both).not.toContain('name="flags"');
    }, 30_000);

    test("the season picker heads the page, the conference picker its Compare section; each form keeps the other's pick and the admin params", async () => {
        const fields = (html: string, id: string) => {
            const form = html.match(new RegExp(`<form[^>]*id="${id}"[\\s\\S]*?</form>`))![0];
            return { action: form.match(/action="([^"]*)"/)![1], selects: [...form.matchAll(/<select name="([^"]+)" aria-label="([^"]+)"/g)].map((m) => [m[1], m[2]]), hidden: [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map((m) => [m[1], m[2]]) };
        };
        const picked = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025, 'Big Ten'), stamp: null }, 'https://gameonpaper.com/preview/conference/sec?season=2025&vs=big-ten&flags=cfb-conference-hub:on');
        const admin = ['flags', 'cfb-conference-hub:on'];
        expect(fields(picked, 'conference-hub-controls')).toEqual({ action: '/preview/conference/sec', selects: [['season', 'Season']], hidden: [['vs', 'big-ten'], admin] });
        expect(fields(picked, 'conference-hub-compare-controls')).toEqual({ action: '/preview/conference/sec#compare', selects: [['vs', 'Compare with']], hidden: [['season', '2025'], admin] });
        const at = (s: string) => picked.indexOf(s);
        expect(at('id="conference-hub-controls"')).toBeLessThan(at('id="conference-hub-kpis"'));
        expect(at('id="compare"')).toBeGreaterThan(-1);
        expect(at('id="compare"')).toBeLessThan(at('id="conference-hub-compare-controls"'));
        expect(at('id="conference-hub-compare-controls"')).toBeLessThan(at('id="conference-hub-compare"'));
        // no second conference: the season form has none to carry
        const alone = await render(ConferenceHubPage, { conference: 'SEC', view: view('SEC', 2025), stamp: null });
        expect(fields(alone, 'conference-hub-controls').hidden).toEqual([]);
        expect(fields(alone, 'conference-hub-compare-controls').hidden).toEqual([['season', '2025']]);
    }, 30_000);

    test('the ladder links each conference to its hub only while the hub is on', async () => {
        const on = await render(ConferenceLadderPage, { stats, stamp: null }, 'https://gameonpaper.com/conferences');
        const links = [...on.matchAll(/<a href="(\/conference\/[^"]+)">([^<]+)<\/a>/g)].map((m) => m[2]);
        expect(links).toHaveLength(12);
        expect(links.slice(0, 2)).toEqual(['ACC', 'American Athletic']);
        expect(links.slice(-2)).toEqual(['Big East', 'Western Athletic']);
        // 'cfb-conference-hub' is public, so the hub-off render turns it off by override
        const off = await render(ConferenceLadderPage, { stats, stamp: null }, 'https://gameonpaper.com/conferences', { 'cfb-conference-hub': false });
        expect(off).not.toContain('/conference/');
    }, 30_000);
});

async function run(path: string, cookie: string | null) {
    let rewrittenTo: string | undefined = 'never-called';
    const ctx: any = {
        request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie: `${ADMIN_COOKIE}=${cookie}` } : {} }),
        locals: {}, cache: { set: () => {} },
        redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
    };
    await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
    return rewrittenTo;
}

describe("the 'cfb-conference-hub' flag", () => {
    test('is public', () => { expect(FLAGS['cfb-conference-hub']).toBe('on'); });

    test('a public viewer gets the page; flag off (admin override), the 404', async () => {
        const admin = await mintAdminCookie('test-secret');
        expect(await run('/conference/sec', null)).toBeUndefined();
        expect(await run('/conference/sec?flags=cfb-conference-hub:off', admin)).toBe('/404');
        expect(await run('/conference/sec?flags=cfb-conference-hub:on', admin)).toBeUndefined();
        // the ladder keeps its own gate
        expect(await run('/conferences?flags=cfb-conference-ladder:on', admin)).toBeUndefined();
    });

    test('the sitemap lists every hub now the flag is on (public), and none while it is not', async () => {
        const body = async () => (await (await (sitemap as any)({ request: new Request('https://gameonpaper.com/sitemap.xml') })).text()) as string;
        const xml = await body();
        expect(xml.match(/<loc>[^<]*\/conference\/[^<]*<\/loc>/g)).toHaveLength(12);
        expect(xml).toContain('/conference/big-east</loc>');
        // the sitemap reads FLAGS (no per-request override), so the flag-off state is the flag set back to 'preview'
        const was = FLAGS['cfb-conference-hub'];
        FLAGS['cfb-conference-hub'] = 'preview';
        try {
            expect(await body()).not.toContain('/conference/');
        } finally {
            FLAGS['cfb-conference-hub'] = was;
        }
    });
});

test('once Plus opened, the side by side stays free and its depth is a card', async () => {
    const props = { conference: 'SEC', view: view('SEC', 2025, 'Big Ten'), stamp: null };
    const flags = { 'cfb-conference-hub': true, 'cfb-conference-compare': true, 'gop-plus': true };
    const url = 'https://gameonpaper.com/conference/sec?vs=big-ten';
    const { prepareHubCompare } = await import('../src/routes/seasonTools');
    // the decision itself: no read behind the card, and none of it for a pick without a second conference
    expect(await prepareHubCompare({ flagOverrides: flags } as any, 'SEC', props.view)).toEqual({ compareLocked: true });
    expect(await prepareHubCompare({ flagOverrides: flags } as any, 'SEC', { ...props.view, vs: null })).toEqual({});
    expect(await prepareHubCompare({ flagOverrides: { ...flags, 'cfb-conference-compare': false } } as any, 'SEC', props.view)).toEqual({});
    const [plain, free] = [await render(ConferenceHubPage, props, url, flags), await render(ConferenceHubPage, { ...props, compareLocked: true }, url, flags)];
    expect(plain).not.toContain('id="conference-compare-plus"');
    expect(free).toContain('id="conference-compare-plus"');
    expect(free.match(/<tr/g)).toHaveLength(plain.match(/<tr/g)!.length);
});
