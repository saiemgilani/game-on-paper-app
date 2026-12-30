import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { METRIC_YEAR } from '../src/utils/constants';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { PLUS_TEASER_ROWS } from '../src/utils/plus';
import { FLAGS } from '../src/utils/features';

// 'plus-teasers' (SEO plan option B, owner 2026-12-11): a Plus board rendered for a reader without Plus shows its first
// PLUS_TEASER_ROWS rows, sorted and shaded as on the full board, then the Plus card, with paywall JSON-LD. Real rows:
// the 2025 NFL team_summaries (team-summaries-nfl-2025.json, captured 2026-09-30, 32 teams) and the all-time passing
// boards (all-time-passing.json, the Data API's top 5 per league). Without locals.plusTeaser every page is today's.
const nfl = JSON.parse(readFileSync(new URL('./fixtures/team-summaries-nfl-2025.json', import.meta.url)).toString()).data;
const allTime = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url)).toString());
// a board longer than the teaser: the Data API's 2024 CFB passing rows (131 ranked passers, neighbors-ranked-rows.json),
// the same /v1/cfb/passing rows the all-time read returns across seasons
const passing2024 = JSON.parse(readFileSync(new URL('./fixtures/neighbors-ranked-rows.json', import.meta.url)).toString()).cfb_passing_2024;

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // a failed Data API read comes back as [] (resources/sdv.ts catches it)
    retrieveTeamSummaries: async () => (readFails ? [] : shortRead ? nfl.slice(0, PLUS_TEASER_ROWS) : nfl),
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let readFails = false;
let shortRead = false;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

const FLAGS_ON = { nfl: true, 'nfl-turnover-luck': true, 'gop-plus': true, 'plus-teasers': true };
const METRIC = modifyMetricForCategory('turnover-luck', 'net_adj_epa');

async function board(teaser: boolean) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category: 'turnover-luck', metric: METRIC },
        request: new Request('https://gameonpaper.com/nfl/year/2025/teams/turnover-luck'),
        locals: { league: 'nfl', flagOverrides: FLAGS_ON, ...(teaser ? { plusTeaser: true } : {}) } as any,
    });
}
// the board's team rows, in order: each opens with its Rk cell and names its team in the logo link
const teams = (html: string) => [...html.matchAll(/<tr>\s*<td class="text-right[^"]*" colspan="1">[^<]*<\/td>\s*<td class="text-left text-nowrap" colspan="1">\s*<a href="\/nfl\/year\/2025\/team\/(\d+)"/g)].map((m) => m[1]);
const rowHtml = (html: string, id: string) => html.split('<tr>').find((r) => r.includes(`/nfl/year/2025/team/${id}"`))!.split('</tr>')[0];
const jsonLd = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flat();

describe('a Plus team board as a teaser', () => {
    test('the first rows of the full board, in its order and with its shading, then the Plus card', async () => {
        const full = await board(false);
        const teaser = await board(true);
        const all = teams(full);
        expect(all.length).toBe(32);
        expect(teams(teaser)).toEqual(all.slice(0, PLUS_TEASER_ROWS));
        // shaded against the whole league, as on the full board
        for (const id of all.slice(0, PLUS_TEASER_ROWS)) expect(rowHtml(teaser, id)).toBe(rowHtml(full, id));
        expect(teaser).toContain('id="plus-teaser"');
        expect(teaser).toContain('class="plus-gated border rounded p-3"');
        // the site's /pricing: the NFL's copy waits on 'nfl-site-pricing' (ACC-2026-0390), off here
        expect(teaser).toContain('href="/pricing#plus"');
        expect(teaser).toContain('See the rest of the 2025 rankings with Game on Paper Plus.');
        expect(full).not.toContain('plus-teaser');
    }, 60_000);

    test('no team past the cut reaches the page, logos included', async () => {
        const teaser = await board(true);
        const full = await board(false);
        const all = teams(full);
        for (const id of all.slice(PLUS_TEASER_ROWS)) {
            expect(new RegExp(`team-logo-${id}\\b`).test(full), `${id} on the full board`).toBe(true);
            expect(teaser.includes(`/team/${id}"`), id).toBe(false);
            // DarkModeLogos writes a rule per shown team; the site's fixed logo overrides (team-logo-59, -61) are not rows
            expect(new RegExp(`team-logo-${id}\\b`).test(teaser), id).toBe(false);
        }
    }, 60_000);

    test('its Dataset says it is not free and names the held-back part; the full board says free', async () => {
        const ds = (html: string) => jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset'));
        expect(ds(await board(true))).toMatchObject({
            isAccessibleForFree: false,
            hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: '.plus-gated' },
        });
        const free = ds(await board(false));
        expect(free.isAccessibleForFree).toBe(true);
        expect(free.hasPart).toBeUndefined();
    }, 60_000);
});

describe('a failed read is an empty board, not a paywall', () => {
    test('team board: no Plus card and the Dataset stays free', async () => {
        readFails = true;
        try {
            const html = await board(true);
            expect(teams(html)).toEqual([]);
            expect(html).not.toContain('plus-teaser');
            expect(jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree).toBe(true);
        } finally { readFails = false; }
    }, 60_000);

    test('team board no longer than the teaser: shown whole, no card, free Dataset', async () => {
        shortRead = true;
        try {
            const html = await board(true);
            expect(teams(html).length).toBe(PLUS_TEASER_ROWS);
            expect(html).not.toContain('plus-teaser');
            expect(jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree).toBe(true);
        } finally { shortRead = false; }
    }, 60_000);

    test('all-time board read as empty or no longer than the teaser: no card and a free Dataset', async () => {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        for (const rows of [[], allTime.cfb_passing]) {
            const html = await container.renderToString(Page, {
                props: { category: 'passing', metric: 'TEPA', rows, stamp: null },
                request: new Request('https://gameonpaper.com/all-time/players/passing'),
                locals: { league: 'cfb', flagOverrides: { 'all-time-leaderboards': true, 'gop-plus': true }, plusTeaser: true } as any,
            });
            expect(html, `${rows.length} rows`).not.toContain('plus-teaser');
            expect(jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree, `${rows.length} rows`).toBe(true);
        }
    });

    test('all-time board: unavailable rows get the unavailable note, no card and a free Dataset', async () => {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        const html = await container.renderToString(Page, {
            props: { category: 'passing', metric: 'TEPA', rows: null, stamp: null },
            request: new Request('https://gameonpaper.com/all-time/players/passing'),
            locals: { league: 'cfb', flagOverrides: { 'all-time-leaderboards': true, 'gop-plus': true }, plusTeaser: true } as any,
        });
        expect(html).toContain('id="all-time-unavailable"');
        expect(html).not.toContain('plus-teaser');
        expect(jsonLd(html).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree).toBe(true);
    });
});

describe('the teaser keeps the preview surface', () => {
    test('its links stay on /preview when the visitor asked for a /preview path', async () => {
        const { default: Teaser } = await import('../src/components/plus/PlusTeaser.astro');
        const html = await container.renderToString(Teaser, {
            props: { rest: 'the rest' },
            request: new Request('https://gameonpaper.com/preview/year/2025/teams/turnover-luck'),
        });
        expect(html).toContain('href="/preview/pricing#plus"');
        expect(html).toContain('href="/preview/pro/login"');
    });
});

describe('an all-time board as a teaser', () => {
    async function page(teaser: boolean) {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        return container.renderToString(Page, {
            props: { category: 'passing', metric: 'TEPA', rows: passing2024, stamp: null },
            request: new Request('https://gameonpaper.com/all-time/players/passing'),
            locals: { league: 'cfb', flagOverrides: { 'all-time-leaderboards': true, 'gop-plus': true }, ...(teaser ? { plusTeaser: true } : {}) } as any,
        });
    }

    test('the Plus card and paywall JSON-LD over the first rows; without the teaser, neither', async () => {
        const teaser = await page(true);
        const shown = (html: string) => html.split('<tr>').filter((r) => r.includes('text-right numeral') && !r.includes('data-sizer')).length;
        expect(shown(teaser)).toBe(PLUS_TEASER_ROWS);
        expect(teaser).toContain(`Showing ${PLUS_TEASER_ROWS} of ${passing2024.length} player-seasons.`);
        expect(teaser).toContain(`href="/year/${METRIC_YEAR}/players/passing?sort=TEPA"`);
        expect(teaser).toContain(`See the remaining ${passing2024.length - PLUS_TEASER_ROWS} player-seasons with Game on Paper Plus.`);
        expect(jsonLd(teaser).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree).toBe(false);
        const full = await page(false);
        expect(full).not.toContain('plus-teaser');
        expect(shown(full)).toBe(passing2024.length);
        expect(jsonLd(full).find((x) => [x['@type']].flat().includes('Dataset')).isAccessibleForFree).toBe(true);
    });

    test('the direct NFL passing capture shows its actual count and season link with or without Plus', async () => {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        // The capture stops after five rows. It cannot establish the size of the full board.
        for (const plusTeaser of [true, false]) {
            const metric = plusTeaser ? 'TEPA' : 'dropbacks';
            const rows = [...allTime.nfl_passing].sort((a, b) => b[metric] - a[metric]);
            const html = await container.renderToString(Page, {
                props: { category: 'passing', metric, rows, stamp: null },
                request: new Request('https://gameonpaper.com/nfl/all-time/players/passing?sort=' + metric),
                locals: { league: 'nfl', preview: true, plusTeaser } as App.Locals,
            });
            expect(html).toContain('Showing 5 player-seasons.');
            expect(html).toContain(`player-seasons. <a href="/nfl/year/${METRIC_YEAR}/players/passing?sort=${metric}"`);
            expect(html).not.toContain('plus-teaser');
        }
    });

    test('a full NFL board keeps the metric and preview path, with overrides only for admins', async () => {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        // A season slice of the same API rows, enough for the full 100-row board.
        const rows = JSON.parse(readFileSync(new URL('./fixtures/neighbors-ranked-rows.json', import.meta.url), 'utf8'))
            .nfl_receiving_2024.sort((a: { TEPA: number }, b: { TEPA: number }) => b.TEPA - a.TEPA).slice(0, 100);
        const board = (adminAuthed: boolean) => container.renderToString(Page, {
            props: { category: 'receiving', metric: 'TEPA', rows, stamp: null },
            request: new Request('https://gameonpaper.com/preview/nfl/all-time/players/receiving?sort=TEPA&admin_view=preview&flags=pro:off&other=drop'),
            locals: { league: 'nfl', preview: true, adminAuthed, plusTeaser: true } as App.Locals,
        });
        const href = `/preview/nfl/year/${METRIC_YEAR}/players/receiving?sort=TEPA`;
        const guest = await board(false);
        expect(guest).toContain(`Showing ${PLUS_TEASER_ROWS} of 100 player-seasons.`);
        expect(guest.split('<tr>').filter(r => r.includes('text-right numeral') && !r.includes('data-sizer'))).toHaveLength(PLUS_TEASER_ROWS);
        expect(guest).toContain(`href="${href}"`);
        expect(await board(true)).toContain(`href="${href}&amp;admin_view=preview&amp;flags=pro%3Aoff"`);
    });

    test('the table cuts after ranking: the first rows keep their all-time Rk and shading, and the rest are gone', async () => {
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const render = (limit?: number) => container.renderToString(Table, {
            props: { category: 'passing', metric: 'TEPA', rows: allTime.cfb_passing, allTime: true, ...(limit ? { limit } : {}) },
            locals: { league: 'cfb' } as any,
        });
        const rows = (html: string) => html.split('<tr>').filter((r) => r.includes('text-right numeral') && !r.includes('data-sizer')).map((r) => r.split('</tr>')[0]);
        const full = rows(await render());
        expect(full.length).toBe(5);
        const cut = rows(await render(3));
        expect(cut).toEqual(full.slice(0, 3));
        const names = allTime.cfb_passing.map((p: any) => p.passer_player_name ?? p.player_name).filter(Boolean);
        const html = await render(3);
        // the sizer row (longest names) is built from the rows shown, so a cut name is nowhere on the page
        const shown = full.slice(0, 3).join('');
        for (const n of names) if (!shown.includes(n)) expect(html, n).not.toContain(n);
    });
});

describe('the sitemap keeps the teaser boards', () => {
    test("'gop-plus' and 'plus-teasers' on: the Plus team boards and the all-time boards stay listed", async () => {
        const { GET } = await import('../src/pages/sitemap.xml');
        const was = { plus: FLAGS['gop-plus'], t: FLAGS['plus-teasers'], at: FLAGS['all-time-leaderboards'], tl: FLAGS['cfb-turnover-luck'] };
        try {
            FLAGS['gop-plus'] = 'on'; FLAGS['all-time-leaderboards'] = 'on'; FLAGS['cfb-turnover-luck'] = 'on';
            FLAGS['plus-teasers'] = 'preview';
            const redirecting: string = await ((GET as any)({} as any) as Response).text();
            expect(redirecting).not.toContain('/all-time/players/');
            expect(redirecting).not.toContain('/teams/turnover-luck</loc>');
            FLAGS['plus-teasers'] = 'on';
            const teasing: string = await ((GET as any)({} as any) as Response).text();
            expect(teasing).toContain('<loc>https://gameonpaper.com/all-time/players/passing</loc>');
            expect(teasing).toContain('/year/2025/teams/turnover-luck</loc>');
        } finally {
            FLAGS['gop-plus'] = was.plus; FLAGS['plus-teasers'] = was.t; FLAGS['all-time-leaderboards'] = was.at; FLAGS['cfb-turnover-luck'] = was.tl;
        }
    });
});
