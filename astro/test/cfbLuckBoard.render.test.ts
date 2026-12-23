import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { SDV_TEAM_METRIC_CATEGORIES } from '../src/utils/constants';
import { flaggedTeamCategories, prepareTeamCategory } from '../src/routes/leaderboards';
import { isPlusGatedPage } from '../src/utils/plus';

// S10 'cfb-luck': the college Luck board over real rows of the espn_cfb_team_summaries release (test/fixtures/README.md
// "cfb-luck.json"): every FBS team in 2025 (136) and 2004 (118, six of them missing a column).
const seasons = JSON.parse(readFileSync(new URL('./fixtures/cfb-luck.json', import.meta.url)).toString()).data as Record<string, any[]>;

const reads: { season: number; category?: string; league?: string }[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async (q: { season: number; category?: string; league?: string }) => {
        reads.push(q);
        return seasons[String(q.season)];
    },
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(season = 2025, metric?: string, locals: Record<string, unknown> = {}, search = '') {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: 'luck', metric: metric ?? modifyMetricForCategory('luck', 'net_adj_epa', 'cfb') },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/luck${search}`),
        locals: { league: 'cfb', flagOverrides: { 'cfb-luck': true }, ...locals } as any,
    });
}
const order = (html: string, season = 2025) => [...new Set([...html.matchAll(new RegExp(`href="/year/${season}/team/(\\d+)"`, 'g'))].map((m) => m[1]))];
/** The text of every cell in one team's row. */
const cells = (html: string, id: number, season = 2025) => {
    const tr = [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]).find((r) => r.includes(`href="/year/${season}/team/${id}"`))!;
    return [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
};
const pct = (v: number) => `${(Math.round(v * 1000) / 10).toFixed(1)}%`;

describe("'cfb-luck': the college Luck board", () => {
    test('only authenticated overrides follow a change of metric or conference', async () => {
        const search = '?admin_view=preview&flags=cfb-luck:on&other=1';
        const props = async (adminAuthed: boolean) => {
            const html = await render(2025, undefined, { adminAuthed }, search);
            const dropdown = new JSDOM(html).window.document.querySelector('astro-island[component-url$="TeamMetricDropdown.svelte"]');
            expect(dropdown).toBeTruthy();
            return dropdown!.getAttribute('props');
        };
        const admin = await props(true);
        expect(admin).toContain('&admin_view=preview&flags=cfb-luck%3Aon');
        expect(admin).not.toContain('other=1');
        expect(await props(false)).not.toContain('admin_view=preview');
    });

    test.each([false, true])('the team links keep a single label and a fixed logo box, v2 %s', async (v2) => {
        const html = await render(2025, undefined, { flagOverrides: { 'cfb-luck': true, 'leaderboards-v2': v2 } });
        expect(html).toContain('class="table-responsive position-relative"');
        expect(html).toContain('aria-label="Team rankings" tabindex="0"');
        const marks = html.match(/<img class="team-logo-\d+ me-2"[^>]*>/g) ?? [];
        expect(marks).toHaveLength(136);
        for (const mark of marks) {
            expect(mark).toContain('width="20" height="20"');
            expect(mark).toContain('alt="" loading="lazy"');
        }
    });

    test('the three columns, college copy, every FBS team, best luck first on each sort', async () => {
        const html = await render();
        for (const h of Object.values(SDV_TEAM_METRIC_CATEGORIES.luck)) expect(html).toContain(h);
        expect(html).toContain('<div data-flag="cfb-luck">');
        expect(html).toContain('2025 College Football Luck: Fumble Recoveries and Opponent Field Goals');
        expect(html).toContain('Data shown is from FBS vs FBS games only.');
        expect(html).toContain('own fumble recovery rate');
        // none of the board's columns is an adjusted rating
        expect(html).not.toContain('Adj EPA/Play');
        expect(html).not.toContain('misses some lost fumbles');
        const rows = seasons['2025'];
        for (const m of Object.keys(SDV_TEAM_METRIC_CATEGORIES.luck)) {
            const ids = order(await render(2025, m));
            expect(ids.length).toBe(136);
            // the producer's best rank leads, ties included
            const best = Math.min(...rows.map((r) => r[`${m}_rank`]));
            expect(rows.filter((r) => r[`${m}_rank`] === best).map((r) => String(r.team_id))).toContain(ids[0]);
        }
        // a rate prints as a percentage: Minnesota kept every fumble (rank 1)
        const minnesota = rows.find((r) => r.pos_team === 'Minnesota');
        expect(minnesota.luck_fumble_rec_pct_off).toBe(1);
        expect(cells(html, minnesota.team_id)).toEqual(expect.arrayContaining(['100.0%', pct(minnesota.luck_fumble_rec_pct_def), pct(minnesota.luck_opp_fg_pct_def)]));
    });

    test('2004: the thin-fumble note, and a team with no value reads "-", never 0.0%', async () => {
        const html = await render(2004);
        expect(html).toContain('The 2004 play-by-play misses some lost fumbles');
        const army = seasons['2004'].find((r) => r.pos_team === 'Army');
        expect(army.luck_fumble_rec_pct_def).toBeNull();
        const row = cells(html, army.team_id, 2004);
        expect(row).toContain('-');
        expect(row).not.toContain('0.0%');
        // sorted by the column it lacks, the team is off the board, as on every free board
        expect(order(await render(2004, 'luck_fumble_rec_pct_def'), 2004)).not.toContain(String(army.team_id));
    });

    test('a free public board: offered and live by default, gone with its flag off, and never Plus', () => {
        const prep = (flags: Record<string, boolean>) => prepareTeamCategory({
            locals: { flagOverrides: flags }, params: { season: '2025', category: 'luck' }, url: new URL('https://gameonpaper.com/year/2025/teams/luck'),
        } as any, 'cfb');
        expect(prep({ 'cfb-luck': true })).not.toHaveProperty('notFound');
        expect(prep({ 'cfb-luck': false })).toEqual({ notFound: true });
        expect(prep({})).not.toHaveProperty('notFound');
        expect(flaggedTeamCategories('cfb', { flagOverrides: {} } as any)).toContain('luck');
        expect(flaggedTeamCategories('cfb', { flagOverrides: { 'cfb-luck': true } } as any)).toContain('luck');
        expect(flaggedTeamCategories('nfl', { flagOverrides: { 'cfb-luck': true } } as any)).not.toContain('luck');
        expect(isPlusGatedPage('/year/2025/teams/luck', { flagOverrides: { 'gop-plus': true, 'cfb-luck': true } })).toBe(false);
    });

    test('the NFL board carries nothing of the college one', async () => {
        const html = await render(2025, 'luck_fumble_rec_pct_off', { league: 'nfl' });
        expect(html).not.toContain('cfb-luck');
        expect(html).not.toContain('Closer to coin flips');
        expect(html).toContain('Adj EPA/Play accounts for home-field advantage');
    });
});

describe('the read', () => {
    test("asks for the board's own category", () => {
        expect(reads.length).toBeGreaterThan(0);
        expect(reads.filter((r) => r.league === 'cfb').every((r) => r.category === 'luck')).toBe(true);
    });
});
