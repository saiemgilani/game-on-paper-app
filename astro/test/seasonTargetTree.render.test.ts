import { renderLocals } from './helpers/renderLocals';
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
// `noEpa`, when set, nulls target_epa on that receiver's rows, or on every row with 'all' (a season not yet carrying it)
const feed: { fail: boolean; failSplits: boolean; noMembership: boolean; drop: number | null; noEpa: string | null; calls: any[] } = { fail: false, failSplits: false, noMembership: false, drop: null, noEpa: null, calls: [] };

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
    retrieveTeamSeasonUsage: async (season: number, teamId: string, league = 'cfb', withTargetEpa = false) => {
        feed.calls.push({ season, teamId: String(teamId), league, ...(withTargetEpa ? { withTargetEpa } : {}) });
        return feed.fail ? null : usage[league].filter((r) => r.game_id !== feed.drop)
            .map((r) => (feed.noEpa === 'all' || r.player_name === feed.noEpa ? { ...r, target_epa: null } : r));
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
    feed.noEpa = null;
    feed.calls = [];
});

async function render(league: 'cfb' | 'nfl', id: string, preview: boolean, query = '',
    opts: { year?: string; flagOverrides?: Record<string, boolean> } = {}) {
    const { default: Page } = await import(
        league === 'nfl' ? '../src/pages/nfl/year/[year]/team/[id].astro' : '../src/pages/year/[year]/team/[id].astro');
    const year = opts.year ?? '2025';
    return container.renderToString(Page, {
        params: { year, id },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/year/${year}/team/${id}${query}`),
        locals: { ...(preview ? { preview: true } : {}), ...(opts.flagOverrides ? { flagOverrides: opts.flagOverrides } : {}) } as App.Locals,
    });
}

const panel = (html: string) => html.match(/<div[^>]*id="season-target-tree-panel"[\s\S]*?<\/svg>/)?.[0] ?? '';
const subtitle = (html: string) => panel(html).match(/<p[^>]*class="text-small text-muted"[^>]*>\s*([^<]*?)\s*<\/p>/)?.[1];
const total = (html: string) => panel(html).match(/<text y="-2"[^>]*>(\d+)<\/text>/)?.[1];

describe('flag off', () => {
    test('no panel and no usage read', async () => {
        const html = await render('cfb', '333', false, '?games=nofcs', { flagOverrides: { 'season-target-tree': false } });
        expect(html).not.toContain('season-target-tree');
        expect(feed.calls).toEqual([]);
    });
});

describe('on for every viewer', () => {
    test("both flags are 'on': an anonymous render reads target_epa and colours the tree", async () => {
        const { FLAGS } = await import('../src/utils/features');
        expect([FLAGS['season-target-tree'], FLAGS['target-tree-epa']]).toEqual(['on', 'on']);
        const html = await render('cfb', '333', false);
        expect(feed.calls).toEqual([{ season: 2025, teamId: '333', league: 'cfb', withTargetEpa: true }]);
        expect(html).toContain('data-flag="season-target-tree"');
        expect(arc(html, 'Isaiah Horton')).toMatchObject({ cls: 'hulk-text-green', opacity: 1 });
        expect(epaKey(html)).toMatch(/^Receiver colour: EPA per target against the league's 0\.30 in 2025,/);
    });
});

describe('flag on', () => {
    test('?games=nofcs: "vs FBS: 14 games.", the option selected, fewer targets than all games', async () => {
        const html = await render('cfb', '333', true, '?games=nofcs');
        expect(feed.calls).toEqual([{ season: 2025, teamId: '333', league: 'cfb', withTargetEpa: true }]);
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

// the tree's own markup after its <svg>: the EPA key, or the note saying why the arcs are not coloured
const afterTree = (html: string) => {
    const i = html.indexOf('id="season-target-tree-panel"');
    const j = html.indexOf('</svg>', i);
    return i < 0 || j < 0 ? '' : html.slice(j, j + 1500);
};
const epaKey = (html: string) => afterTree(html).match(/<p[^>]*data-epa-key[^>]*>([\s\S]*?)<\/p>/)?.[1].replace(/<[^>]+>/g, '');
// a receiver's arc: its class (null for the neutral fill), fill-opacity and <title>
const arc = (html: string, name: string) => {
    const m = panel(html).match(new RegExp(`<path [^>]*?(?:class="([^"]*)" )?fill="currentColor" fill-opacity="([\\d.]+)"><title>(${name} \\([^)]*\\):[^<]*)</title>`));
    return m ? { cls: m[1] ?? null, opacity: Number(m[2]), title: m[3] } : null;
};

describe("EPA per target ('target-tree-epa')", () => {
    test('cfb 2025: the key, and each arc by its shrunk EPA per target (the real target_epa)', async () => {
        const html = await render('cfb', '333', true);
        expect(epaKey(html)).toBe("Receiver colour: EPA per target against the league's 0.30 in 2025, green above and purple below, a shade deeper per 0.05 (up to 4). Each receiver is pulled toward the league figure first, less the more he is targeted: 80 targets weigh as much as the league's.");
        // Horton: 57 targets, 45.55 target EPA, shrunk 0.51 against 2025's 0.302: four steps above
        expect(arc(html, 'Isaiah Horton')).toMatchObject({ cls: 'hulk-text-green', opacity: 1 });
        expect(arc(html, 'Isaiah Horton')!.title).toMatch(/, 0\.80 EPA\/target$/);
        // Cuevas: 53 / 32.47, two steps; Bernard: 102 / 42.46, one
        expect(arc(html, 'Josh Cuevas')).toMatchObject({ cls: 'hulk-text-green', opacity: 0.5 });
        expect(arc(html, 'Germie Bernard')).toMatchObject({ cls: 'hulk-text-green', opacity: 0.25 });
        // Coleman-Williams: 71 / 24.44, within a step of the league figure, the neutral fill
        expect(arc(html, 'Ryan Coleman-Williams')!.cls).toBeNull();
        // Hill: 34 / 1.43, one step below
        expect(arc(html, 'Daniel Hill')).toMatchObject({ cls: 'hulk-text-purple', opacity: 0.25 });
        // the flag's root, around its key
        expect(afterTree(html)).toMatch(/<div data-flag="target-tree-epa">\s*<p[^>]*data-epa-key/);
    });

    test('the flag off for the request: no key, no colour, no EPA in the titles', async () => {
        const html = await render('cfb', '333', true, '', { flagOverrides: { 'target-tree-epa': false } });
        // the read is today's: no target_epa in its select
        expect(feed.calls).toEqual([{ season: 2025, teamId: '333', league: 'cfb' }]);
        expect(panel(html)).toContain('Germie Bernard');
        expect(epaKey(html)).toBeUndefined();
        expect(afterTree(html)).not.toContain('data-flag="target-tree-epa"');
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
        expect(panel(html)).not.toContain('EPA/target');
    });

    test('a season after the last measured (2026): the key names the season whose figure it uses', async () => {
        const html = await render('cfb', '333', true, '', { year: '2026' });
        expect(epaKey(html)).toMatch(/^Receiver colour: EPA per target against the league's 0\.30 in 2025, the last season measured, green above/);
    });

    test("a season whose rows don't carry target EPA: the grey tree, with no note and no flag root", async () => {
        feed.noEpa = 'all';
        const html = await render('cfb', '333', true);
        expect(panel(html)).toContain('Germie Bernard');
        expect(epaKey(html)).toBeUndefined();
        expect(afterTree(html)).not.toContain('data-flag="target-tree-epa"');
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
        expect(panel(html)).not.toContain('EPA/target');
    });

    test('one targeted receiver without target EPA: no arc coloured, so a neutral arc never reads as average', async () => {
        feed.noEpa = 'Kevin Riley';
        const html = await render('cfb', '333', true);
        expect(epaKey(html)).toBe('Receivers are not coloured by EPA per target: the rows of a targeted receiver lack it.');
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
        expect(panel(html)).toContain('Kevin Riley');
    });

    test('a low-attribution season (2024): the note says why, and no arc is coloured', async () => {
        const html = await render('cfb', '333', true, '', { year: '2024' });
        expect(epaKey(html)).toBe('Receivers are not coloured by EPA per target in 2024: its play-by-play leaves the receiver off most incompletions, so the targets that name one are mostly catches.');
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
    });

    test("nfl 2025, 'target-tree-epa-nfl' on: the read selects target_epa, and each arc by its shrunk EPA per target", async () => {
        const html = await render('nfl', '12', true);
        expect(feed.calls).toEqual([{ season: 2025, teamId: '12', league: 'nfl', withTargetEpa: true }]);
        expect(epaKey(html)).toMatch(/^Receiver colour: EPA per target against the league's 0\.18 in 2025, green above and purple below,/);
        // the real target_epa (espn_nfl_adv_player_usage 2025) against 2025's 0.176. Thornton: 37 targets, 24.37
        // target EPA, shrunk 0.329, three steps above
        expect(arc(html, 'Tyquan Thornton')).toMatchObject({ cls: 'hulk-text-green', opacity: 0.75 });
        expect(arc(html, 'Tyquan Thornton')!.title).toMatch(/, 0\.66 EPA\/target$/);
        // Kelce: 108 / 36.41, one step; Worthy: 73 / 12.77, at the league figure; Gray: 37 / -7.86, two below
        expect(arc(html, 'Travis Kelce')).toMatchObject({ cls: 'hulk-text-green', opacity: 0.25 });
        expect(arc(html, 'Xavier Worthy')!.cls).toBeNull();
        expect(arc(html, 'Noah Gray')).toMatchObject({ cls: 'hulk-text-purple', opacity: 0.5 });
        // the NFL flag's root, around its key
        expect(afterTree(html)).toMatch(/<div data-flag="target-tree-epa-nfl">\s*<p[^>]*data-epa-key/);
    });

    test("nfl, a public viewer (no preview, no override): the flag is on, so the read selects target_epa and the arcs colour", async () => {
        const html = await render('nfl', '12', false);
        expect(feed.calls).toEqual([{ season: 2025, teamId: '12', league: 'nfl', withTargetEpa: true }]);
        expect(epaKey(html)).toMatch(/^Receiver colour: EPA per target against the league's 0\.18 in 2025,/);
        expect(arc(html, 'Tyquan Thornton')).toMatchObject({ cls: 'hulk-text-green', opacity: 0.75 });
    });

    test("nfl, 'target-tree-epa-nfl' off (an admin override): the pre-flag read and the grey tree", async () => {
        const offLocals = { flagOverrides: { 'target-tree-epa-nfl': false } };
        const off = await render('nfl', '12', false, '', offLocals);
        // no target_epa in the select, so an nfl table without the column is never asked for it
        expect(feed.calls).toEqual([{ season: 2025, teamId: '12', league: 'nfl' }]);
        expect(panel(off)).toContain('Travis Kelce');
        expect(epaKey(off)).toBeUndefined();
        expect(afterTree(off)).not.toContain('data-flag="target-tree-epa');
        expect(panel(off)).not.toMatch(/hulk-text-(green|purple)/);
        expect(panel(off)).not.toContain('EPA/target');
        // the tree and what follows it are the same markup as over rows with no target_epa at all (the read before this
        // change), so the column's values never reach a flag-off page
        feed.noEpa = 'all';
        const before = await render('nfl', '12', false, '', offLocals);
        expect(panel(off)).toBe(panel(before));
        expect(afterTree(off)).toBe(afterTree(before));
    });

    test("nfl, the flag off for a preview request: the same grey tree", async () => {
        const html = await render('nfl', '12', true, '', { flagOverrides: { 'target-tree-epa-nfl': false } });
        expect(feed.calls).toEqual([{ season: 2025, teamId: '12', league: 'nfl' }]);
        expect(epaKey(html)).toBeUndefined();
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
    });

    test('nfl, a table not yet reloaded with target_epa (the rows carry none): the grey tree, with no note', async () => {
        feed.noEpa = 'all';
        const html = await render('nfl', '12', true);
        expect(panel(html)).toContain('Travis Kelce');
        expect(epaKey(html)).toBeUndefined();
        expect(panel(html)).not.toMatch(/hulk-text-(green|purple)/);
    });
});

describe('cache policy (flag on)', () => {
    async function load() {
        const set = vi.fn();
        const headers = new Headers();
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const data: any = await loadSeasonTeam({
            // Team Stats, Similar Seasons and the Ratings panel off: their own no-store on failed reads would hide the tree's
            params: { year: '2025', id: '333' }, locals: renderLocals({ preview: true, flagOverrides: { 'game-set-filter': false, 'similar-team-seasons': false, 'cfb-ratings-shelf': false } }),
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
