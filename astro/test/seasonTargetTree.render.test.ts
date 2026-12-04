import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// The season team page's target share tree ('season-target-tree'), rendered from the Data API's real
// 2025 bodies: adv_player_usage (fixtures/season-usage-*.json.gz) and the game-set panel's
// team_opponent_splits + team_summaries (fixtures/team-game-sets-*.json.gz).
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const usage: Record<string, any[]> = {
    cfb: gz('season-usage-cfb-333-2025.json.gz').data,
    nfl: gz('season-usage-nfl-12-2025.json.gz').data,
};
const sets: Record<string, any> = { cfb: gz('team-game-sets-cfb-2025.json.gz'), nfl: gz('team-game-sets-nfl-2025.json.gz') };

// `fail`, when set, makes the usage read fail (null)
// `failSplits` / `noMembership` fail the game-set reads the tree shares with Team Stats
// `drop`, when set, leaves that game's usage rows out (a game played but not ingested yet)
const feed: { fail: boolean; failSplits: boolean; noMembership: boolean; drop: number | null; calls: any[] } = { fail: false, failSplits: false, noMembership: false, drop: null, calls: [] };

vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string, league = 'cfb') =>
        ({ id: String(id), location: league === 'nfl' ? 'Kansas City' : 'Alabama', color: '9e1b32', alternateColor: 'ffffff' }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [], record: '0-0' }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
    retrieveTeamRatingsWeekly: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamTendencies: async () => [],
    retrieveTeamSummaries: async ({ columns, league = 'cfb' }: any) => (columns && !feed.noMembership ? sets[league].summaries.data : []),
    retrieveSeasonOpponentSplits: async (_season: number, league = 'cfb') => (feed.failSplits ? null : sets[league].splits.data),
    retrieveTeamSeasonUsage: async (season: number, teamId: string, league = 'cfb') => {
        feed.calls.push({ season, teamId: String(teamId), league });
        return feed.fail ? null : usage[league].filter((r) => r.game_id !== feed.drop);
    },
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => {
    feed.fail = false;
    feed.failSplits = false;
    feed.noMembership = false;
    feed.drop = null;
    feed.calls = [];
});

async function render(league: 'cfb' | 'nfl', id: string, preview: boolean, query = '') {
    const { default: Page } = await import(
        league === 'nfl' ? '../src/pages/nfl/year/[year]/team/[id].astro' : '../src/pages/year/[year]/team/[id].astro');
    return container.renderToString(Page, {
        params: { year: '2025', id },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/2025/team/${id}${query}`),
        locals: (preview ? { preview: true } : {}) as App.Locals,
    });
}

const panel = (html: string) => html.match(/<div[^>]*id="season-target-tree-panel"[\s\S]*?<\/svg>/)?.[0] ?? '';
const subtitle = (html: string) => panel(html).match(/<p[^>]*class="text-small text-muted"[^>]*>\s*([^<]*?)\s*<\/p>/)?.[1];
const total = (html: string) => panel(html).match(/<text y="-2"[^>]*>(\d+)<\/text>/)?.[1];

describe('flag off', () => {
    test('no panel and no usage read', async () => {
        const html = await render('cfb', '333', false, '?games=nofcs');
        expect(html).not.toContain('season-target-tree');
        expect(feed.calls).toEqual([]);
    });
});

describe('flag on', () => {
    test('?games=nofcs: "vs FBS: 14 games.", the option selected, fewer targets than all games', async () => {
        const html = await render('cfb', '333', true, '?games=nofcs');
        expect(feed.calls).toEqual([{ season: 2025, teamId: '333', league: 'cfb' }]);
        expect(html).toContain('data-flag="season-target-tree"');
        expect(subtitle(html)).toBe('vs FBS: 14 games.');
        expect(html).toMatch(/<select id="season-target-tree-select"[\s\S]*?<option value="\?games=nofcs#season-target-tree-panel" selected[^>]*>vs FBS<\/option>/);
        // the select's own label, not the Team Stats select's "Games"
        expect(html).toContain('<label class="visually-hidden" for="season-target-tree-select">Target share games</label>');
        const all = await render('cfb', '333', true);
        expect(subtitle(all)).toBe('All Games: 15 games.');
        expect(Number(total(html))).toBeLessThan(Number(total(all)));
        // the panel titles it: no second "Target Share" heading inside
        expect(panel(html)).not.toContain('<h3 class="mt-3 mb-2">Target Share</h3>');
    });

    test('nfl: all games, no "vs FBS" option', async () => {
        const html = await render('nfl', '12', true, '?games=nofcs');
        expect(subtitle(html)).toBe('All Games: 17 games.');
        expect(panel(html)).not.toContain('?games=nofcs');
    });

    test('a game in the set with no usage yet: the subtitle says so', async () => {
        // Alabama's last game of 2025 (the CFP semifinal vs Indiana)
        const own = sets.cfb.splits.data.filter((r: any) => r.team_id === 333);
        feed.drop = own.reduce((a: any, b: any) => (Number(b.week) > Number(a.week) ? b : a)).game_id;
        const html = await render('cfb', '333', true, '?games=last4');
        expect(subtitle(html)).toBe('Last 4 Games: 3 of 4 games (the rest have no usage data yet).');
    });

    test('a failed splits read: the tree over all games, with no select (one set is no choice)', async () => {
        feed.failSplits = true;
        const html = await render('cfb', '333', true, '?games=nofcs');
        expect(subtitle(html)).toBe('All Games: 15 games.');
        expect(panel(html)).not.toContain('season-target-tree-select');
    });

    test('a failed usage read: no panel', async () => {
        feed.fail = true;
        const html = await render('cfb', '333', true);
        expect(html).not.toContain('id="season-target-tree-panel"');
    });
});

describe('cache policy (flag on)', () => {
    async function load() {
        const set = vi.fn();
        const headers = new Headers();
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const data: any = await loadSeasonTeam({
            // Team Stats off: its own no-store on the same failed reads would hide the tree's
            params: { year: '2025', id: '333' }, locals: { preview: true, flagOverrides: { 'game-set-filter': false } } as App.Locals,
            url: new URL('https://gameonpaper.com/year/2025/team/333?games=nofcs'), cache: { set }, response: { headers },
        } as any, 'cfb');
        return { set, cacheControl: headers.get('Cache-Control'), tree: data.targetTree };
    }

    test('a good read leaves the cache policy alone', async () => {
        const { set, cacheControl, tree } = await load();
        expect(tree.set).toBe('nofcs');
        expect(set).not.toHaveBeenCalledWith(false);
        expect(cacheControl).toBeNull();
    });

    test('a failed splits or membership read is never cached either (the tree falls back to all games)', async () => {
        for (const k of ['failSplits', 'noMembership'] as const) {
            feed.failSplits = k === 'failSplits';
            feed.noMembership = k === 'noMembership';
            const { set, cacheControl } = await load();
            expect(set, k).toHaveBeenCalledWith(false);
            expect(cacheControl, k).toBe('no-store');
        }
    });

    test('a failed usage read is never cached: cache.set(false) and no-store', async () => {
        feed.fail = true;
        const { set, cacheControl, tree } = await load();
        expect(tree).toBeNull();
        expect(set).toHaveBeenCalledWith(false);
        expect(cacheControl).toBe('no-store');
    });
});
