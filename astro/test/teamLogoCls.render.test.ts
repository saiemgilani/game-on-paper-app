/**
 * Team-logo CLS: the leaderboard tables write `<img class="img-fluid team-logo-<id>" width="20px">` with no height,
 * so before the PNG loads the row has no ratio to size the logo by and is drawn short, then grows when it lands
 * (Lighthouse mobile layout-shift sources: the board rows, after the heading fix of #558 / #561). One rule in the
 * global base.css reserves a square box for every team logo that states no height.
 *
 * This pins three things: the rule and its value, that the layout the boards render in links base.css, and that every
 * logo the CFB and NFL team boards and a player board render has a 20 x 20 px box before the image loads (by the rule
 * on its width when it states no height, as they do today, or by its own width and height if it ever does).
 * Fixtures: real published rows, `cfb-summaries-2024.json` and `nfl-summaries-2025.json` (fixtures/README.md).
 */
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { SDV_TEAM_METRIC_CATEGORIES } from '../src/utils/constants';
import { loadJson, locals } from './helpers/tables';

const cfb = loadJson('cfb-summaries-2024.json');
const nfl = loadJson('nfl-summaries-2025.json');

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async ({ league }: any) => (league === 'nfl' ? nfl.team_summaries : cfb.team_summaries),
    retrievePlayerSummaries: async () => nfl.passing,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const SELECTOR = 'img[class*="team-logo-"]:not([height])';
const css = readFileSync(new URL('../public/assets/css/base.css', import.meta.url), 'utf8').replace(/\/\*[^]*?\*\//g, '');

/** The declarations of the top-level rule whose selector is exactly `selector`. */
function declarations(selector: string): Record<string, string> | undefined {
    for (const m of css.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        if (m[1].trim() !== selector) continue;
        return Object.fromEntries([...m[2].matchAll(/([\w-]+)\s*:\s*([^;]+);?/g)].map((d) => [d[1].trim(), d[2].trim()]));
    }
    return undefined;
}

/** Every team-logo <img> in `html`, with the attributes the rule and the reserved box depend on. */
function logos(html: string) {
    return [...html.matchAll(/<img\b[^>]*>/g)]
        .map((m) => m[0])
        .filter((tag) => /\bclass="[^"]*\bteam-logo-\d+/.test(tag))
        .map((tag) => ({ tag, width: tag.match(/\swidth="([^"]*)"/)?.[1], height: tag.match(/\sheight="([^"]*)"/)?.[1] }));
}

/** The box a logo has before it loads: a stated height reserves width x height; with none, the rule reserves a
 *  square on the width attribute (HTML's dimension parsing reads the leading integer, so "20px" is 20). */
const reserved = (l: { width?: string; height?: string }) => {
    const w = parseInt(l.width ?? '', 10);
    return { width: w, height: l.height === undefined ? w : parseInt(l.height, 10) };
};

describe('team logos reserve their box before the image loads', () => {
    test('base.css reserves a square for every team logo that states no height, and hands the ratio back on load', () => {
        expect(declarations(SELECTOR)).toEqual({ 'aspect-ratio': 'auto 1 / 1' });
    });

    test('the layout every board renders in links base.css', () => {
        const layout = readFileSync(new URL('../src/layouts/GenericPage.astro', import.meta.url), 'utf8');
        expect(layout).toContain('<link href="/assets/css/base.css" rel="stylesheet">');
    });

    for (const c of [
        { league: 'cfb' as const, season: 2024, rows: () => cfb.team_summaries },
        { league: 'nfl' as const, season: 2025, rows: () => nfl.team_summaries },
    ]) {
        test(`[${c.league}] the team board's logos are 20px wide with no height, so the rule reserves 20 x 20`, async () => {
            const { default: Table } = await import('../src/components/leaderboards/TeamLeaderboardTable.astro');
            const category = 'differential';
            const html = await container.renderToString(Table, {
                props: { season: c.season, category, metric: Object.keys(SDV_TEAM_METRIC_CATEGORIES[category])[0] },
                request: new Request(`https://gameonpaper.com/year/${c.season}/teams/${category}`),
                locals: locals(c.league),
            });
            const found = logos(html);
            expect(found.length, 'one logo per team row').toBe(c.rows().length);
            for (const l of found) {
                expect(reserved(l), l.tag).toEqual({ width: 20, height: 20 });
            }
        }, 60_000);
    }

    test('[nfl] the player board\'s logos are reserved the same way', async () => {
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const html = await container.renderToString(Table, {
            props: { season: 2025, category: 'passing', metric: 'EPAplay' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
            locals: locals('nfl'),
        });
        const found = logos(html);
        expect(found.length, 'one logo per passer row').toBe(nfl.passing.length);
        for (const l of found) {
            expect(reserved(l), l.tag).toEqual({ width: 20, height: 20 });
        }
    }, 60_000);
});
