import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { STATUS_SURFACES } from '../src/utils/freshness';
import { CURRENT_YEAR } from '../src/utils/constants';
import { dataChecks, type CheckSummary } from '../src/utils/dataChecks';
import { withoutRoot } from './helpers/astroRoot';
import cfbChecks from './fixtures/dataChecks/cfb.json';
import nflChecks from './fixtures/dataChecks/nfl.json';

// N4: the public data-status table in /data-sources' Freshness section, behind 'data-status'.
// Each row stamps from its table's /v1/meta time (the N3 stamp); a key meta lacks reads "Unknown".
const h = vi.hoisted(() => ({ datasets: {} as Record<string, string>, asked: [] as string[] }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async (league: string, table: string) => {
        h.asked.push(`${league}.${table}`);
        return h.datasets[`${league}.${table}`];
    },
}));

// ACC-2026-0487: the checks' read, mocked to the captured 2026 summaries (dataChecks.test.ts reads them through fetch)
const checks = vi.hoisted(() => ({ down: false, asked: [] as string[] }));
vi.mock('../src/resources/dataChecks', () => ({
    retrieveDataChecks: async (league: 'cfb' | 'nfl') => {
        checks.asked.push(league);
        return checks.down ? null : dataChecks((league === 'nfl' ? nflChecks : cfbChecks) as unknown as CheckSummary);
    },
}));

// the N3 test's meta (freshnessStamps.render.test.ts): no rushing key
const DATASETS = {
    'cfb.team_summaries': '2026-09-26T13:14:00Z',
    'cfb.passing': '2026-09-25T10:00:00Z',
    'cfb.percentiles': '2026-09-20T04:00:00Z',
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { h.datasets = { ...DATASETS }; h.asked.length = 0; checks.down = false; checks.asked.length = 0; });

async function render(locals: Partial<App.Locals>) {
    const { default: Page } = await import('../src/pages/data-sources.astro');
    const res = await container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/data-sources'), locals: locals as App.Locals });
    return { html: await res.text(), cacheControl: res.headers.get('Cache-Control') };
}
/** each body row's [label, last-updated cell] */
const rows = (html: string) => [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>([^<]+)<\/td>\s*<td[^>]*>(.*?)<\/td>/g)].map((m) => [m[1], m[2]]);
const H2 = ['Sources', 'Freshness', 'Known limitations'];
const h2s = (html: string) => [...html.matchAll(/<h2 class="fs-4 mt-4"[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1]);

describe('data-status table (flag on: the public viewer)', () => {
    test('one row per surface: a stamped table shows its UTC time, a missing key "Unknown", ESPN "Live from ESPN"', async () => {
        const { html, cacheControl } = await render({});
        expect(html.match(/<table/g)).toHaveLength(1);
        // a table with real stamps takes the 5-minute edge cache; only an all-Unknown one opts out
        expect(cacheControl).not.toBe('no-store');
        const r = Object.fromEntries(rows(html));
        expect(Object.keys(r)).toEqual(STATUS_SURFACES.map((s) => s.label));
        expect(r['Team leaderboards']).toBe('<time datetime="2026-09-26T13:14:00Z" data-freshness>Sep 26, 2026, 1:14 PM UTC</time>');
        expect(r['National trends']).toBe('<time datetime="2026-09-20T04:00:00Z" data-freshness>Sep 20, 2026, 4:00 AM UTC</time>');
        expect(r['Rushing leaderboards']).toBe('Unknown');
        expect(r['Scoreboard, rankings and game pages']).toBe('Live from ESPN');
        // only cfb, and never a meta read for the ESPN row
        expect(h.asked).toEqual(STATUS_SURFACES.filter((s) => s.table).map((s) => `cfb.${s.table}`));
        // the times are rewritten into the viewer's zone by the table's own script
        expect(html).toMatch(/<script type="module" src="[^"]*DataStatusTable\.astro\?astro&type=script/);
        expect(h2s(html)).toEqual(H2);
        // the caption names the season the stamps are for (the current one: only its rows change on an ingest)
        expect(html).toMatch(new RegExp(`<caption[^>]*>When each surface(?:'|&#39;|&#x27;)s ${CURRENT_YEAR} season data last refreshed from SportsDataverse; the live row reads ESPN directly\\.</caption>`));
    }, 60_000);

    test('meta down: every stamped row "Unknown", the page still renders, and it is not edge-cached', async () => {
        h.datasets = {};
        const { html, cacheControl } = await render({});
        const cells = rows(html).map(([, c]) => c);
        expect(cells).toEqual(STATUS_SURFACES.map((s) => (s.table ? 'Unknown' : 'Live from ESPN')));
        expect(html).not.toContain('data-freshness');
        expect(cacheControl).toBe('no-store');
        expect(h2s(html)).toEqual(H2);
    }, 60_000);
});

describe('flag off (override)', () => {
    test('no table, no meta read, no script: the same three sections as the prerendered page', async () => {
        const { html, cacheControl } = await render({ flagOverrides: { 'data-status': false } });
        expect(html).not.toContain('<table');
        expect(html).not.toContain('DataStatusTable');
        expect(h.asked).toEqual([]);
        expect(h2s(html)).toEqual(H2);
        expect(cacheControl).not.toBe('no-store');
    }, 60_000);
});

// ACC-2026-0390: the NFL's copy (/nfl/data-sources) under the NFL header: the NFL's ESPN feeds, its own tables.
describe('/nfl/data-sources', () => {
    test('the NFL feeds, no college community data, and every row read from the nfl schema (its schedule is espn_schedule)', async () => {
        h.datasets = { 'nfl.team_summaries': '2026-12-14T09:00:00Z' };
        const { default: Page } = await import('../src/pages/nfl/data-sources.astro');
        const res = await container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/nfl/data-sources'), locals: {} as App.Locals });
        const html = await res.text();
        expect(html).toContain('<a href="https://espn.com/nfl">ESPN</a>');
        expect(html).toContain('public NFL feeds');
        expect(html).not.toContain('college football feeds');
        expect(html).not.toContain('<strong>Community data</strong>');
        expect(h.asked).toEqual(STATUS_SURFACES.filter((s) => s.table).map((s) => `nfl.${s.table === 'schedule' ? 'espn_schedule' : s.table}`));
        expect(Object.fromEntries(rows(html))['Team leaderboards']).toBe('<time datetime="2026-12-14T09:00:00Z" data-freshness>Dec 14, 2026, 9:00 AM UTC</time>');
        expect(h2s(html)).toEqual(H2);
        // the NFL header: its scoreboard link and the canonical are the NFL's
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/nfl/data-sources"');
        expect(html).toMatch(/<a href="\/nfl" class="nav-link px-2 link-secondary">Scoreboard<\/a>/);
        expect(res.headers.get('Cache-Control')).not.toBe('no-store');
    }, 60_000);

    test('the college page keeps its own feeds and community line', async () => {
        const { html } = await render({});
        expect(html).toContain('<a href="https://espn.com/college-football">ESPN</a>');
        expect(html).toContain('<strong>Community data</strong>: <a href="https://collegefootballdata.com">');
    }, 60_000);
});

describe("'data-checks' (preview)", () => {
    const text = (html: string) => withoutRoot(html).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    const ON = { flagOverrides: { 'data-checks': true } };
    const open = async (league: 'cfb' | 'nfl', locals: Partial<App.Locals>) => {
        const { default: Page } = league === 'nfl' ? await import('../src/pages/nfl/data-sources.astro') : await import('../src/pages/data-sources.astro');
        const path = league === 'nfl' ? '/nfl/data-sources' : '/data-sources';
        return (await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: { ...locals } as App.Locals })).text();
    };

    test('the public page is the same as with the flag off, and nothing is read', async () => {
        const page = await open('cfb', {});
        expect(page).not.toContain('Data checks');
        expect(page).not.toContain('>Source</th>');
        expect(page).not.toContain('DataChecks.astro');
        expect(checks.asked).toEqual([]);
    }, 60_000);

    test('college: the games that passed, the check time, the five problems and the results file', async () => {
        const html = await open('cfb', ON);
        expect(h2s(html)).toEqual(['Sources', 'Freshness', 'Data checks', 'Known limitations']);
        expect(text(html)).toContain('724 of 941 games in the 2026 college football season passed every check (76%). Last checked Dec 24, 2026, 9:55 AM UTC .');
        expect(html).toContain('<time datetime="2026-12-24T09:55:11Z" data-freshness>');
        expect(text(html)).toContain('A sack was counted as a pass attempt 95 10.1%');
        expect(html).toContain('<a href="https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_qa">');
        expect(text(html)).toContain('back to 2004.');
        expect(text(html)).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);
        expect(checks.asked).toEqual(['cfb']);
    }, 60_000);

    test("the NFL's own results, back to 2002", async () => {
        const page = text(await open('nfl', ON));
        expect(page).toContain('226 of 273 games in the 2026 NFL season passed every check (82%).');
        expect(page).toContain('A pass described as incomplete was counted as complete 29 10.6%');
        expect(page).toContain('back to 2002.');
        expect(checks.asked).toEqual(['nfl']);
    }, 60_000);

    test('every status row names its source, and links the dataset it is loaded from', async () => {
        const sources = (html: string) => [...html.matchAll(/<tr[^>]*>\s*<td[^>]*>[^<]+<\/td>\s*<td[^>]*>.*?<\/td>\s*<td class="text-left">(.*?)<\/td>/g)].map((m) => m[1]);
        const cfb = sources(await open('cfb', ON)), nfl = sources(await open('nfl', ON));
        for (const s of [cfb, nfl]) {
            expect(s).toHaveLength(STATUS_SURFACES.length);
            expect(s[STATUS_SURFACES.findIndex((r) => !r.table)]).toBe('ESPN');
        }
        const at = STATUS_SURFACES.findIndex((r) => r.table === 'passing');
        expect(cfb[at]).toBe('<a href="https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_passing">ESPN play-by-play</a>');
        expect(nfl[at]).toBe('<a href="https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/nfl_passing">ESPN and nflverse play-by-play</a>');
        // the NFL's community source is nflverse, never the college one
        expect(cfb.join()).toContain('>ESPN and College Football Data</a>');
        expect(nfl.join()).not.toMatch(/college ?football ?data/i);
    }, 60_000);

    test('no results: no section, no invented numbers, the rest of the page as usual', async () => {
        checks.down = true;
        const html = await open('cfb', ON);
        expect(h2s(html)).toEqual(H2);
        expect(html).toContain('>Source</th>');
    }, 60_000);
});
