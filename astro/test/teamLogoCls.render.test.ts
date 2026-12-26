/**
 * Team-logo CLS: the leaderboard tables write `<img class="team-logo-<id>" width="20px">` with no height,
 * so before the PNG loads the row has no ratio to size the logo by and is drawn short, then grows when it lands
 * (Lighthouse mobile layout-shift sources: the board rows, after the heading fix of #558 / #561). One rule in the
 * global base.css reserves a square box for every team logo that states no height.
 *
 * This pins three things: the rule and its value (a top-level rule, not one inside an @media block); that the board
 * layout and the game pages link base.css; and that every logo the CFB and NFL team boards and a player board render
 * is one the rule selects (a team-logo class, no height) with a 20px width attribute. Together those give each logo a
 * 20 x 20 px box before its image loads. The box itself is browser layout, which vitest does not run: it was measured
 * in Chromium for the PR (a 20px-wide logo is 20 x 0 without the rule, 20 x 20 with it).
 * Fixtures: real published rows, `cfb-summaries-2024.json` and `nfl-summaries-2025.json` (fixtures/README.md).
 */
import { readFileSync, readdirSync } from 'node:fs';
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

/** The declarations of the top-level rule whose selector is exactly `selector` (rules nested in an at-rule are skipped). */
function declarations(selector: string): Record<string, string> | undefined {
    let top = '', depth = 0;
    for (const ch of css) {
        if (ch === '{') depth++;
        if (depth <= 1) top += ch; // a top-level rule keeps its own braces; an at-rule keeps only its outer ones
        if (ch === '}') depth--;
    }
    for (const m of top.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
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

/** img-fluid's max-width: 100% drops the logo from its column's minimum width, so on a phone the name ran into the next column. */
const NOT_FLUID = 'an img-fluid logo lets the team name overflow its column';

/** Whether SELECTOR matches the logo, and its width attribute as HTML's dimension parsing reads it ("20px" is 20). */
const ruled = (l: { tag: string; width?: string; height?: string }) => ({
    selected: /\bclass="[^"]*team-logo-/.test(l.tag) && l.height === undefined,
    width: parseInt(l.width ?? '', 10),
});

describe('team logos reserve their box before the image loads', () => {
    test('base.css reserves a square for every team logo that states no height, and hands the ratio back on load', () => {
        expect(declarations(SELECTOR)).toEqual({ 'aspect-ratio': 'auto 1 / 1' });
    });

    test('the board layout and the game pages (their play, drive and box-score logos) link base.css', () => {
        for (const file of ['../src/layouts/GenericPage.astro', '../src/components/game/GamePage.astro', '../src/components/game/PreGamePage.astro']) {
            expect(readFileSync(new URL(file, import.meta.url), 'utf8'), file).toContain(`<link href={assetUrl('/assets/css/base.css')} rel="stylesheet">`);
        }
    });

    for (const c of [
        { league: 'cfb' as const, season: 2024, rows: () => cfb.team_summaries },
        { league: 'nfl' as const, season: 2025, rows: () => nfl.team_summaries },
    ]) {
        test(`[${c.league}] the team board's logos are 20px wide with no height, so the rule selects them`, async () => {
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
                expect(ruled(l), l.tag).toEqual({ selected: true, width: 20 });
                expect(l.tag, NOT_FLUID).not.toContain('img-fluid');
            }
        }, 60_000);
    }

    test('[nfl] the player board\'s logos are selected by the rule the same way', async () => {
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        const html = await container.renderToString(Table, {
            props: { season: 2025, category: 'passing', metric: 'EPAplay' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
            locals: locals('nfl'),
        });
        const found = logos(html);
        expect(found.length, 'one logo per passer row').toBe(nfl.passing.length);
        for (const l of found) {
            expect(ruled(l), l.tag).toEqual({ selected: true, width: 20 });
            expect(l.tag, NOT_FLUID).not.toContain('img-fluid');
        }
    }, 60_000);

    test('no one-line table cell in the source holds an img-fluid team logo', () => {
        const dir = new URL('../src/', import.meta.url);
        const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.(astro|svelte)$/.test(f));
        const cells = files.flatMap((f) => [...readFileSync(new URL(f.replaceAll('\\', '/'), dir), 'utf8').matchAll(/<td\b[^>]*\btext-nowrap\b(?:(?!<\/td>)[\s\S])*/g)]
            .filter((m) => m[0].includes('team-logo-') || /<TeamLogoPicture\b/.test(m[0])).map((m) => ({ f, cell: m[0] })));
        expect(cells.map((c) => c.f)).toEqual(expect.arrayContaining(['UsageLeaderboardPage', 'WeeklyLeaderboardTable', 'CoachLeaderboardTable', 'NeighborRanks']
            .map((name) => expect.stringContaining(name))));
        expect(cells.filter((c) => c.cell.includes('img-fluid')).map((c) => c.f), NOT_FLUID).toEqual([]);
    });
});
