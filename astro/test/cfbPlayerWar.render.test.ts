import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CfbPlayerWarRow } from '../src/resources/playerWar';
import { FLAGS } from '../src/utils/features';
import { NO_COHORT } from '../src/utils/players';

// S15, 'cfb-player-war': the college player page's Value block over sdv-db cfb.player_war. Every row is real, from the
// cfb_player_war release (test/fixtures/README.md "cfb-player-war.json").
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const json = (f: string) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)).toString());
const identity = json('player-cfb-4433971-2024.json').identity;
const rows = json('cfb-player-war.json').data as CfbPlayerWarRow[];
const row = (name: string, season: number) => rows.find((r) => r.player_name === name && r.season === season)!;

const feed: { rows: unknown[] | Error, calls: unknown[][] } = { rows: [], calls: [] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => [],
    retrievePlayerGames: async () => [],
    retrievePlayerSplits: async () => [],
    retrievePlayerGamePercentiles: async () => ({}),
    retrievePlayerSplitPercentiles: async () => ({}),
    retrieveTeamSummaries: async () => [],
    retrieveRankedRows: async () => [],
    retrievePlayerPassPlays: async () => null,
    retrieveRowsFrom: async (...args: unknown[]) => {
        feed.calls.push(args);
        if (feed.rows instanceof Error) throw feed.rows;
        return feed.rows;
    },
}));
vi.mock('../src/utils/liveQa', async (orig) => ({
    ...(await orig<typeof import('../src/utils/liveQa')>()),
    livePlayerGames: async (games: unknown[]) => ({ live: {}, games }),
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { feed.rows = []; feed.calls = []; });

async function block(r: CfbPlayerWarRow[] | null, season = r?.[0]?.season ?? 2025, name = r?.[0]?.player_name ?? 'Nobody') {
    const { default: V } = await import('../src/components/player/PlayerValue.astro');
    return container.renderToString(V, { props: { rows: r, season, name }, locals: { league: 'cfb' } as any,
        request: new Request('https://gameonpaper.com/players/1') });
}
const cells = (html: string, id: string) => {
    const tr = html.match(new RegExp(`<tr[^>]*id="${id}"[^>]*>([\\s\\S]*?)</tr>`))![1];
    return [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
};

describe('PlayerValue, college', () => {
    test('a QB (2007 and 2019): passing and rushing with sacks, no air-yards rows, the spread', async () => {
        const html = await block([row('Tim Tebow', 2007)]);
        expect(html).toContain('data-flag="cfb-player-war"');
        expect(html).not.toContain('nfl-player-war');
        expect(html).toContain('built on the SportsDataverse college football play-by-play');
        expect(cells(html, 'player-value-war')).toEqual(['Total', '1.41', '—', '—']);
        expect(cells(html, 'player-value-pass')).toEqual(['Passing', '-0.13', '0.0006', '312 passes']);
        expect(cells(html, 'player-value-rush')).toEqual(['Rushing', '1.54', '0.0101', '181 rushes, 12 sacks']);
        expect(html).not.toContain('player-value-air');
        expect(html).toContain('Give or take 0.83 WAR: one standard deviation over 50 resamples of the season');
        expect(html).not.toContain('95% interval');
        expect(cells(await block([row('Joe Burrow', 2019)]), 'player-value-pass')).toEqual(['Passing', '1.33', '0.0014', '437 passes']);
    });
    test('a receiver: one Receiving part to 2025, air yards and yards after catch from 2026', async () => {
        const y25 = await block([row('Jeremiah Smith', 2025)]);
        expect(cells(y25, 'player-value-pass')).toEqual(['Receiving', '0.73', '0.0013', '100 targets']);
        expect(cells(y25, 'player-value-rush')).toEqual(['Rushing', '0.00', '-0.0010', '2 rushes']);
        expect(y25).not.toContain('player-value-air');
        const y26 = await block([row('Jeremiah Smith', 2026)]);
        expect(cells(y26, 'player-value-air')).toEqual(['Air yards', '0.77', '0.0038', '133 targets']);
        expect(cells(y26, 'player-value-yac')).toEqual(['Yards after catch', '0.72', '0.0032', '133 targets']);
        expect(y26).not.toContain('player-value-pass');
    });
    test('a 2026 QB keeps the one passing part (his air and yac columns are null)', async () => {
        const qb = row('Bear Bachmeier', 2026);
        expect(qb.air_war).toBeNull();
        const html = await block([qb]);
        expect(cells(html, 'player-value-pass')).toEqual(['Passing', '0.39', '-0.0002', '327 passes']);
        expect(html).not.toContain('player-value-air');
    });
    test('2021-2024: the named-target note, for RBs, WRs and TEs only', async () => {
        const jeanty = row('Ashton Jeanty', 2024);
        const html = await block([jeanty]);
        expect(cells(html, 'player-value-rush')).toEqual(['Rushing', '1.56', '0.0039', '341 rushes']);
        expect(html).toContain('id="player-value-targets"');
        expect(await block([row('Jeremiah Smith', 2025)])).not.toContain('player-value-targets');
        expect(await block([row('Jaron-Keawe Sagapolutele', 2025)])).not.toContain('player-value-targets');
        expect(await block([], 2024)).not.toContain('player-value-targets');
        // a back nobody targeted has no receiving WAR to caveat
        expect(await block([{ ...jeanty, targets: 0 }])).not.toContain('player-value-targets');
    });
    test('no row: the empty line; a failed read: unavailable', async () => {
        const empty = await block([], 2012, 'A Receiver');
        expect(empty).toContain('No 2012 WAR for A Receiver yet. The model rates FBS QBs from 2004 and RBs, WRs and TEs from 2014 on, each season once it is built.');
        expect(empty).not.toContain('player-value-table');
        expect(await block(null)).toContain('id="player-value-unavailable"');
    });
    test('the parts sum to the total on every row', () => {
        for (const r of rows) expect(r.pass_war! + r.rush_war!).toBeCloseTo(r.war!, 9);
    });
});

describe('the college player page', () => {
    const page = async (war?: CfbPlayerWarRow[]) => {
        const { default: Page } = await import('../src/components/player/PlayerPage.astro');
        return container.renderToString(Page, {
            props: { player: identity, season: 2024, sections: {
                seasonRows: [], games: [], splits: [], espnGameIds: {}, leagueBreaks: {}, leagueCohort: NO_COHORT, splitBreaks: {},
                splitCohorts: {}, teamRows: [], neighborLists: [], passPlays: null,
                failed: { seasons: false, games: false, splits: false, neighbors: false },
                ...(war ? { war } : {}),
            } } as any,
            locals: { league: 'cfb' } as any, request: new Request('https://gameonpaper.com/players/4433971?season=2024'),
        });
    };
    test('read: the block after Situational Splits; not read: no block', async () => {
        const html = await page([row('Ashton Jeanty', 2024)]);
        expect(html).toContain('id="player-splits-panel"');
        expect(html.indexOf('id="player-splits-panel"')).toBeLessThan(html.indexOf('data-flag="cfb-player-war"'));
        expect(html).toContain('data-flag="cfb-player-war"');
        expect(await page()).not.toContain('player-value');
    });
});

// owner 2026-12-22 21:48 ET: "Make it a Plus feature"
describe('a Plus section once Plus launched', () => {
    const launched = { flagOverrides: { 'gop-plus': true } };
    const as = async (rows: unknown[] | null, locals: Record<string, unknown>, season = 2024, name = 'Ashton Jeanty') => {
        const { default: V } = await import('../src/components/player/PlayerValue.astro');
        return container.renderToString(V, { props: { rows, season, name } as any, locals: { league: 'cfb', ...locals } as any,
            request: new Request('https://gameonpaper.com/players/1') });
    };
    const jeanty = [row('Ashton Jeanty', 2024)];
    test("without Plus: the header and the Plus card, never one of his numbers", async () => {
        const free = await as(jeanty, launched);
        expect(free).toContain('data-flag="cfb-player-war"');
        expect(free).toContain('id="player-value-method"');
        expect(free).toContain('id="player-value-plus"');
        expect(free).toContain('See his 2024 wins above replacement with Game on Paper Plus.');
        expect(free).toMatch(/<a href="[^"]*\/pro\/login"[^>]*data-plus-return/);
        for (const paid of ['player-value-table', 'player-value-war', 'player-value-interval', 'player-value-targets', '1.56', '0.0039', '341 rushes']) {
            expect(free, paid).not.toContain(paid);
        }
    });
    test('with Plus, or an admin reading as Plus: his numbers and no card; before the launch, every viewer with the flag', async () => {
        for (const locals of [{ ...launched, plus: { email: 'fan@example.com', tier: 'plus' } }, { ...launched, adminPlus: true }, { flagOverrides: { 'gop-plus': false } }]) {
            const html = await as(jeanty, locals);
            expect(cells(html, 'player-value-rush')).toEqual(['Rushing', '1.56', '0.0039', '341 rushes']);
            expect(html).not.toContain('plus-gated');
        }
    });
    test('nothing to sell: an unrated season and a failed read stay the lines everyone gets', async () => {
        const unrated = await as([], launched, 2012, 'A Receiver');
        expect(unrated).toContain('id="player-value-empty"');
        expect(unrated).not.toContain('plus-gated');
        const failed = await as(null, launched);
        expect(failed).toContain('id="player-value-unavailable"');
        expect(failed).not.toContain('plus-gated');
    });
    test("the NFL's block is not a Plus section", async () => {
        // the lock is the league's, so a college row stands in for an NFL one
        const html = await as([row('Jeremiah Smith', 2026)], { ...launched, league: 'nfl' });
        expect(html).toContain('id="player-value-war"');
        expect(html).not.toContain('plus-gated');
    });
    test('the page passes the block to a locked reader with one card id each beside Passing Direction', async () => {
        const passPlays = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/pass-plays-cfb-2026-passer-5141629.json.gz', import.meta.url))).toString()).data;
        const { default: Page } = await import('../src/components/player/PlayerPage.astro');
        const html = await container.renderToString(Page, {
            props: { player: identity, season: 2024, sections: {
                seasonRows: [], games: [], splits: [], espnGameIds: {}, leagueBreaks: {}, leagueCohort: NO_COHORT, splitBreaks: {},
                splitCohorts: {}, teamRows: [], neighborLists: [], passPlays, war: jeanty,
                failed: { seasons: false, games: false, splits: false, neighbors: false },
            } } as any,
            locals: { league: 'cfb', ...launched } as any, request: new Request('https://gameonpaper.com/players/4433971?season=2024'),
        });
        expect(html.match(/id="player-value-plus"/g)).toHaveLength(1);
        expect(html.match(/id="plus-teaser"/g)).toHaveLength(1);
        expect(html).not.toContain('1.56');
    });
    test("the public never sees the numbers before the launch: the flag is not 'on' until 'gop-plus' is", () => {
        expect(FLAGS['cfb-player-war'] !== 'on' || FLAGS['gop-plus'] === 'on').toBe(true);
    });
});

describe('loadPlayerSections: the read is gated', () => {
    const load = async (season: number | null, flags: Record<string, boolean>, league: 'cfb' | 'nfl' = 'cfb') => {
        const { loadPlayerSections } = await import('../src/routes/player');
        return loadPlayerSections(identity, season, league, { flagOverrides: flags });
    };
    const warCalls = () => feed.calls.filter((c) => c[1] === 'player_war');
    test('on, a college season: his row by ESPN id and season, from the cfb schema', async () => {
        feed.rows = [row('Ashton Jeanty', 2024)];
        const { sections, degraded } = await load(2024, { 'cfb-player-war': true });
        expect(sections.war).toEqual(feed.rows);
        expect(degraded).toBe(false);
        const [source, , query] = warCalls()[0] as [any, string, Record<string, string>];
        expect(source.schema).toBe('cfb');
        expect(query).toMatchObject({ season: '2024', player_id: String(identity.espn_id) });
    });
    test('the strict reader accepts only the requested player and season from the release', async () => {
        const { retrieveCfbPlayerWar } = await import('../src/resources/playerWar');
        const current = row('Jeremiah Smith', 2026);
        await retrieveCfbPlayerWar(current.season, current.player_id);
        const check = warCalls()[0][6] as (body: { data: unknown[]; next?: string }) => boolean;
        expect(check({ data: [current] })).toBe(true);
        expect(check({ data: [] })).toBe(true);
        expect(check({ data: [current], next: 'more' })).toBe(false);
        expect(check({ data: [current, current] })).toBe(false);
        expect(check({ data: [row('Jeremiah Smith', 2025)] })).toBe(false);
        expect(check({ data: [row('Bear Bachmeier', 2026)] })).toBe(false);
    });
    test("off, the career view, or only the NFL's flag: no read and no war key", async () => {
        for (const [season, flags] of [[2024, { 'cfb-player-war': false }], [null, { 'cfb-player-war': true }], [2024, { 'nfl-player-war': true }]] as const) {
            expect('war' in (await load(season, flags)).sections).toBe(false);
        }
        expect('war' in (await load(2024, { 'cfb-player-war': true }, 'nfl')).sections).toBe(false);
        expect(warCalls()).toEqual([]);
    });
    test('an unrated player has no row, but a missing table cannot be cached as an unrated season', async () => {
        feed.rows = [];
        const r = await load(2024, { 'cfb-player-war': true });
        expect(r.sections.war).toEqual([]);
        expect(r.degraded).toBe(false);
    });
    test.each([404, 500])('a broken WAR release (%i) degrades the page', async status => {
        const { SDVRequestError } = await import('../src/resources/sdv');
        feed.rows = new SDVRequestError(status, 'cfb/player_war', 'unavailable');
        const r = await load(2024, { 'cfb-player-war': true });
        expect(r.sections.war).toBeNull();
        expect(r.degraded).toBe(true);
    });
});
