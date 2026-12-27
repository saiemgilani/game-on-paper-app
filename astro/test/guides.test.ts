import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test } from 'vitest';
import { METRIC_YEAR } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';
import { FORMATIONS, GUIDES, GUIDE_SEASON, guide, guideMetric, guidePath } from '../src/utils/guides';
import type { FootballLeague } from '../src/utils/teamLeaders';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';

// 'guides' (ACC-2026-0613): /guides, /nfl/guides and the four guides under each.
const LEAGUES: FootballLeague[] = ['cfb', 'nfl'];
const was = { guides: FLAGS['guides'], metrics: FLAGS['metric-pages'] };
afterEach(() => { Object.assign(FLAGS, { guides: was.guides, 'metric-pages': was.metrics }); });

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

async function render(league: FootballLeague, slug?: string) {
    const { default: Page } = await import('../src/components/guides/GuidePages.astro');
    return container.renderToString(Page, {
        props: { league, guide: guide(slug) }, request: new Request(`https://gameonpaper.com${guidePath(league, guide(slug)?.slug)}`),
        locals: renderLocals({ league, preview: true } as Partial<App.Locals>),
    });
}
const words = (html: string) => withoutRoot(html).replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('the guides are for the season the metrics are in: read the new rule books when this fails', () => {
    expect(GUIDE_SEASON).toBe(METRIC_YEAR);
});

test('every formation has eleven players on the field, none on top of another', () => {
    for (const f of FORMATIONS) {
        expect(f.spots, f.name).toHaveLength(11);
        for (const s of f.spots) expect(Math.abs(s.x), f.name).toBeLessThanOrEqual(50);
        // GuideFormation.astro's scale: 3.05 a step across, 15 a yard, circles 20.8 wide
        for (const [i, a] of f.spots.entries()) for (const b of f.spots.slice(i + 1)) {
            expect(Math.hypot((a.x - b.x) * 3.05, (a.y - b.y) * 15), `${f.name}: ${a.at} and ${b.at}`).toBeGreaterThanOrEqual(20.8);
        }
    }
    // the triple option is in the college guide alone
    expect(FORMATIONS.filter((f) => f.only).map((f) => [f.name, f.only])).toEqual([['Flexbone (Triple Option)', 'cfb']]);
    // an offense needs no more than four behind the line, as the guide says
    for (const f of FORMATIONS.filter((x) => x.side === 'offense')) expect(f.spots.filter((s) => s.y > 0).length, f.name).toBeLessThanOrEqual(4);
});

describe('the pages', () => {
    test('each guide renders for both leagues, titled for its sport, and links the others', async () => {
        const titles = new Set<string>();
        for (const league of LEAGUES) for (const g of [null, ...GUIDES]) {
            const html = await render(league, g?.slug);
            const label = `${league} ${g?.slug ?? 'list'}`;
            titles.add(html.match(/<title>(.*?)<\/title>/)![1]);
            expect(html, label).toContain('data-flag="guides"');
            for (const other of GUIDES.filter((x) => x !== g)) expect(html, label).toContain(`href="${guidePath(league, other.slug)}"`);
            const text = words(html);
            for (const bad of [/\bNaN\b/, /\bundefined\b/, /\[object Object\]/, /Football The /, /NFL The /]) expect(text, label).not.toMatch(bad);
            // all text, so no note to hide and no "Compact view" switch (utils/compactView.ts)
            expect(html, label).not.toMatch(/<[^>]+\sdata-intro/);
            if (g) expect(text, label).toContain(`Updated for the ${GUIDE_SEASON} season.`);
        }
        expect(titles.size).toBe(2 * (GUIDES.length + 1));
    }, 60_000);

    test("a guide's numbers link the metric pages when they are on, else the leaderboard sorted by that stat", async () => {
        expect(guideMetric('nfl', 'passing-epa', true).href).toBe('/nfl/metrics/passing-epa');
        expect(guideMetric('nfl', 'passing-epa', false).href).toBe(`/nfl/year/${METRIC_YEAR}/players/passing?sort=TEPA`);
        (FLAGS as any)['metric-pages'] = 'on';
        expect(await render('cfb', 'positions')).toContain('href="/metrics/receiving-yards"');
        (FLAGS as any)['metric-pages'] = 'off';
        const html = await render('cfb', 'positions');
        expect(html).not.toContain('/metrics/');
        expect(html).toContain(`href="/year/${METRIC_YEAR}/players/receiving?sort=yards"`);
    }, 60_000);

    test('listed in the sitemap only once public', async () => {
        const sitemap = async () => (await ((await import('../src/pages/sitemap.xml')).GET as any)({} as any) as Response).text() as Promise<string>;
        (FLAGS as any)['guides'] = 'preview';
        expect(await sitemap()).not.toContain('/guides');
        (FLAGS as any)['guides'] = 'on';
        const xml = await sitemap();
        for (const league of LEAGUES) for (const g of [undefined, ...GUIDES]) expect(xml).toContain(`<loc>https://gameonpaper.com${guidePath(league, g?.slug)}</loc>`);
    });
});

test('the flexbone is in the college formations guide alone', async () => {
    const [cfb, nfl] = [await render('cfb', 'formations'), await render('nfl', 'formations')];
    expect([cfb.includes('Flexbone (Triple Option)'), nfl.includes('Flexbone')]).toEqual([true, false]);
    expect(nfl).toContain('I Formation');
});
