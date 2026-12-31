import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PassPlay } from '../src/utils/passDirection';
import { NO_COHORT } from '../src/utils/players';

// S2, 'player-pass-direction': the team page's Passing Direction table over one passer's season, on real attempts from
// the Data API (fixtures/README.md): Keelon Russell (Alabama, ESPN 5141629) 2026 and Patrick Mahomes (ESPN 3139477) 2025.
// The expected numbers were computed from the same files in Python, apart from this code (2026-12-12).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const russell: PassPlay[] = gz('pass-plays-cfb-2026-passer-5141629.json.gz').data;
const mahomes: PassPlay[] = gz('pass-plays-nfl-2025-passer-3139477.json.gz').data;
const mccord = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());

const feed: { seasons: any[], passCalls: unknown[][], pass: PassPlay[] | null } = { seasons: [], passCalls: [], pass: null };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => feed.seasons,
    retrievePlayerGames: async () => [],
    retrievePlayerSplits: async () => [],
    retrievePlayerGamePercentiles: async () => ({}),
    retrievePlayerSplitPercentiles: async () => ({}),
    retrieveTeamSummaries: async () => [],
    retrieveNflEspnGameIds: async () => ({}),
    retrieveRankedRows: async () => [],
    retrievePlayerPassPlays: async (...args: unknown[]) => (feed.passCalls.push(args), feed.pass),
}));

// a current-season page checks ESPN's live scoreboard for his games; none are live here
vi.mock('../src/utils/liveQa', async (orig) => ({
    ...(await orig<typeof import('../src/utils/liveQa')>()),
    livePlayerGames: async (games: unknown[]) => ({ live: {}, games }),
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { feed.passCalls = []; feed.pass = null; feed.seasons = []; });

async function table(plays: { off: PassPlay[], def: PassPlay[] } | { passer: PassPlay[] }, league: 'cfb' | 'nfl', season: number) {
    const { default: T } = await import('../src/components/team/PassDirectionTable.astro');
    return container.renderToString(T, { props: { plays, season, league }, locals: { league } as any, request: new Request('https://gameonpaper.com/players/1') });
}
const cells = (html: string, key: string) => {
    const tr = html.match(new RegExp(`<tr[^>]*data-split="${key}"[^>]*>([\\s\\S]*?)</tr>`))![1];
    return [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].trim());
};

describe('PassDirectionTable, passer mode (no def side)', () => {
    test('college: his charted attempts by depth and direction, no side select, no Defense sentence', async () => {
        const html = await table({ passer: russell }, 'cfb', 2026);
        expect(html).not.toContain('data-pass-side');
        expect(html).not.toContain('Defense');
        expect(html).toMatch(/Charted: 273 of 313 pass attempts \(87\.2%\)/);
        expect(html.match(/data-split="/g)).toHaveLength(9);
        // 150/273 successes (54.945%), printed by the house formatPercent: one rounding, so 54.9% (ACC-2026-0228)
        expect(cells(html, 'all').slice(1)).toEqual(['188/273', '100.0%', '0.49', '54.9%', '9.1']);
        expect(cells(html, 'deep').slice(1, 2)).toEqual(['25/44']);
        expect(cells(html, 'short-left').slice(1, 2)).toEqual(['72/94']);
        expect(cells(html, 'deep-right').slice(1, 2)).toEqual(['11/16']);
    });
    test('NFL: no aDOT column, the 16-yard split', async () => {
        const html = await table({ passer: mahomes }, 'nfl', 2025);
        expect(html).toMatch(/Charted: 500 of 502 pass attempts/);
        expect(html).not.toContain('aDOT</abbr>');
        expect(cells(html, 'all').slice(1)).toEqual(['316/500', '100.0%', '0.18', '50.6%']);
        expect(cells(html, 'deep').slice(1, 2)).toEqual(['38/101']);
        expect(html).toContain('Short = under 16 air yards');
    });
    test('team mode is unchanged: both sides and the select', async () => {
        const html = await table({ off: russell, def: mahomes }, 'cfb', 2026);
        expect(html).toContain('data-pass-side');
        expect(html).toContain('Defense = opponents');
        expect(html.match(/data-split="/g)).toHaveLength(18);
    });
});

describe('loadPlayerSections: the read is gated', () => {
    // McCord's real 2024 passing row, relabeled 2026 where a charted season is needed; the plays the mock returns are
    // another passer's (any real season works: these tests pin the gate and the id passed, not the numbers)
    const row2024 = mccord.seasons.data.find((r: any) => r.category === 'passing');
    const row2026 = { ...row2024, season: 2026 };
    const load = async (season: number, on: boolean, league: 'cfb' | 'nfl' = 'cfb') => {
        const { loadPlayerSections } = await import('../src/routes/player');
        return (await loadPlayerSections(mccord.identity, season, league, { flagOverrides: { 'player-pass-direction': on } })).sections.passPlays;
    };
    const degraded = async (season: number) => {
        const { loadPlayerSections } = await import('../src/routes/player');
        return (await loadPlayerSections(mccord.identity, season, 'cfb', { flagOverrides: { 'player-pass-direction': true } })).degraded;
    };
    test('on, a passing row that season: his attempts, read by his ESPN id', async () => {
        feed.seasons = [row2026]; feed.pass = russell;
        expect(await load(2026, true)).toBe(russell);
        expect(feed.passCalls).toEqual([[2026, '4433971', 'cfb']]);
    });
    test('off: no read', async () => {
        feed.seasons = [row2026]; feed.pass = russell;
        expect(await load(2026, false)).toBeNull();
        expect(feed.passCalls).toEqual([]);
    });
    test('no passing row that season (a rusher, or another season\'s row): no read', async () => {
        feed.seasons = [{ ...row2026, category: 'rushing' }, row2024];
        expect(await load(2026, true)).toBeNull();
        expect(feed.passCalls).toEqual([]);
    });
    test('a college season before ESPN charted depth and direction: no read', async () => {
        feed.seasons = [row2024];
        expect(await load(2024, true)).toBeNull();
        expect(feed.passCalls).toEqual([]);
    });
    test('a failed read is null, no panel, and the page is degraded (not cached without it)', async () => {
        feed.seasons = [row2026]; feed.pass = null;
        expect(await load(2026, true)).toBeNull();
        expect(feed.passCalls).toHaveLength(1);
        expect(await degraded(2026)).toBe(true);
        feed.pass = russell;
        expect(await degraded(2026)).toBe(false);
    });
    test('NFL: an NFL player\'s string ESPN id and a string season reach the read; before 2006, no read', async () => {
        // the producer's season can arrive as text; the gate compares numbers
        feed.seasons = [{ ...row2024, season: '2025' }, { ...row2024, season: 2005 }]; feed.pass = mahomes;
        expect(await load(2025, true, 'nfl')).toBe(mahomes);
        expect(feed.passCalls).toEqual([[2025, '4433971', 'nfl']]);
        feed.passCalls = [];
        expect(await load(2005, true, 'nfl')).toBeNull();
        expect(feed.passCalls).toEqual([]);
    });
});

describe('the player page mounts it', () => {
    const sections = (passPlays: PassPlay[] | null) => ({
        seasonRows: [], games: [], splits: [], espnGameIds: {}, leagueBreaks: {}, leagueCohort: NO_COHORT, splitBreaks: {},
        splitCohorts: {}, teamRows: [], neighborLists: [], passPlays, failed: { seasons: false, games: false, splits: false, neighbors: false },
    });
    const page = async (passPlays: PassPlay[] | null, locals: Record<string, unknown> = {}) => {
        const { default: Page } = await import('../src/components/player/PlayerPage.astro');
        return container.renderToString(Page, {
            props: { player: mccord.identity, season: 2026, sections: sections(passPlays) },
            locals: { league: 'cfb', ...locals } as any, request: new Request('https://gameonpaper.com/players/4433971?season=2026'),
        });
    };
    test('with his attempts: the panel, after Situational Splits, under its flag root', async () => {
        const html = await page(russell);
        expect(html).toContain('data-flag="player-pass-direction"');
        expect(html.indexOf('id="player-splits-panel"')).toBeLessThan(html.indexOf('data-flag="player-pass-direction"'));
        expect(html).toContain('Passing Direction');
    });
    test('a Plus section once Plus launched (owner 2026-12-12): without Plus, the header and the Plus card, never a split', async () => {
        const launched = { flagOverrides: { 'gop-plus': true } };
        const free = await page(russell, launched);
        expect(free).toContain('data-flag="player-pass-direction"');
        expect(free).toContain('Passing Direction');
        expect(free).toContain('id="plus-teaser"');
        // the card sits in the panel: no page container, not the board teaser's flag root
        expect(free).not.toContain('data-flag="plus-teasers"');
        // the in-panel card has no page container of its own (PlusTeaser inPanel)
        expect(free).not.toMatch(/<div class="container mb-4"[^>]*>\s*<div[^>]*id="plus-teaser"/);
        expect(free).toMatch(/<div class="mb-3"[^>]*>\s*<div[^>]*id="plus-teaser"/);
        expect(free).toContain('See his 2026 passing splits by depth and direction with Game on Paper Plus.');
        // the sign-in link carries the return-to handoff (PlusTeaser sets gop_plus_next on click: the page is cached, so no response cookie)
        expect(free).toMatch(/<a href="[^"]*\/pro\/login"[^>]*data-plus-return/);
        expect(free).not.toContain('data-split=');
        expect(free).not.toContain('Charted:');
        expect(free).not.toContain('188/273');
        const plus = await page(russell, { ...launched, plus: { email: 'fan@example.com', tier: 'plus' } });
        expect(plus).toContain('data-split="all"');
        expect(plus).toContain('188/273');
        expect(plus).not.toContain('plus-teaser');
        // before Plus launches ('gop-plus' in preview), every viewer with the flag gets the splits, as today
        expect(await page(russell)).toContain('188/273');
        // nothing charted: no panel and no card either
        expect(await page(russell.map((p) => ({ ...p, pass_depth: null })), launched)).not.toContain('player-pass-direction');
    });
    test('no read, or nothing charted: no panel', async () => {
        expect(await page(null)).not.toContain('player-pass-direction');
        expect(await page(russell.map((p) => ({ ...p, pass_depth: null })))).not.toContain('player-pass-direction');
    });
});
