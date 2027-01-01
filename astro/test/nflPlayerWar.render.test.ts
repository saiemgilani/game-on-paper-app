import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { NflPlayerWarRow } from '../src/resources/playerWar';
import { FLAGS } from '../src/utils/features';
import { NO_COHORT } from '../src/utils/players';

// ACC-2026-0364, 'nfl-player-war': the NFL player page's Value block over sdv-db nfl.player_war. The two rows are real:
// sportsdataverse-py's nfl_player_war fixture golden for the 2015 regular season (tests/nfl/fixtures/nfl_player_war/
// golden_nflwar_2015.csv, the reference the port matches), put in the table's columns (NFL_PLAYER_WAR_SCHEMA): a
// non-QB's pass_attempts and sacks are 0 and a QB's targets 0, and that fixture has no drive resamples (n_boot 0, so
// the interval columns are null). Names and teams are the players'.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const adamsIdentity = JSON.parse(readFileSync(new URL('./fixtures/player-nfl-16800-2024.json', import.meta.url)).toString()).identity;

const ADAMS_2015: NflPlayerWarRow = {
    season: 2015, player_id: '00-0031381', player_name: 'Davante Adams', position: 'WR', team: 'GB',
    pass_attempts: 0, sacks: 0, rush_attempts: 0, targets: 93,
    replacement_passer: null, replacement_receiver: false, replacement_rusher: true,
    air_ipa: -0.000323166717424889, yac_ipa: -0.000626572374236917, rush_ipa: -4.9820488229171e-05,
    air_war: -0.000981136655848938, yac_war: -0.0126078083005722, rush_war: 0, war: -0.0135889449564211,
    war_sd: null, war_lower: null, war_upper: null, n_boot: 0,
};
const BRADY_2015: NflPlayerWarRow = {
    season: 2015, player_id: '00-0019596', player_name: 'Tom Brady', position: 'QB', team: 'NE',
    pass_attempts: 619, sacks: 38, rush_attempts: 20, targets: 0,
    replacement_passer: false, replacement_receiver: null, replacement_rusher: null,
    air_ipa: 0.000127286463561353, yac_ipa: 0.00151956918368543, rush_ipa: -0.000769964762566567,
    air_war: -0.0136584849065662, yac_war: 1.19276633755555, rush_war: -0.197261279431762, war: 0.981846573217225,
    war_sd: null, war_lower: null, war_upper: null, n_boot: 0,
};

const feed: { rows: unknown[] | Error, calls: unknown[][] } = { rows: [], calls: [] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSeasons: async () => [],
    retrievePlayerGames: async () => [],
    retrievePlayerSplits: async () => [],
    retrievePlayerGamePercentiles: async () => ({}),
    retrievePlayerSplitPercentiles: async () => ({}),
    retrieveTeamSummaries: async () => [],
    retrieveNflEspnGameIds: async () => ({}),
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

const sections = (war?: NflPlayerWarRow[] | null) => ({
    seasonRows: [], games: [], splits: [], espnGameIds: {}, leagueBreaks: {}, leagueCohort: NO_COHORT, splitBreaks: {},
    splitCohorts: {}, teamRows: [], neighborLists: [], passPlays: null,
    failed: { seasons: false, games: false, splits: false, neighbors: false },
    ...(war === undefined ? {} : { war }),
});
async function page(war?: NflPlayerWarRow[] | null) {
    const { default: Page } = await import('../src/components/player/PlayerPage.astro');
    return container.renderToString(Page, {
        props: { player: adamsIdentity, season: 2015, sections: sections(war) },
        locals: { league: 'nfl' } as any, request: new Request('https://gameonpaper.com/nfl/players/16800?season=2015'),
    });
}
async function block(rows: NflPlayerWarRow[] | null, name = 'Tom Brady') {
    const { default: V } = await import('../src/components/player/PlayerValue.astro');
    return container.renderToString(V, { props: { rows, season: 2015, name }, locals: { league: 'nfl' } as any,
        request: new Request('https://gameonpaper.com/nfl/players/1') });
}
const cells = (html: string, id: string) => {
    const tr = html.match(new RegExp(`<tr[^>]*id="${id}"[^>]*>([\\s\\S]*?)</tr>`))![1];
    return [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim());
};

describe('PlayerValue', () => {
    test('a QB: total WAR and its three parts, WPA per play, passes and rushes with sacks', async () => {
        const html = await block([BRADY_2015]);
        expect(html).toContain('data-flag="nfl-player-war"');
        expect(html).toContain('Tom Brady · 2015 regular season WAR');
        expect(html).toContain('aria-labelledby="player-value-caption" tabindex="0"');
        expect(html.match(/scope="col"/g)).toHaveLength(4);
        expect(html).toContain('A wins-above-replacement model built on the SportsDataverse NFL play-by-play');
        expect(cells(html, 'player-value-war')).toEqual(['Total', '0.98', '—', '—']);
        expect(cells(html, 'player-value-air')).toEqual(['Air yards', '-0.01', '0.0001', '619 passes']);
        expect(cells(html, 'player-value-yac')).toEqual(['Yards after catch', '1.19', '0.0015', '619 passes']);
        expect(cells(html, 'player-value-rush')).toEqual(['Rushing', '-0.20', '-0.0008', '20 rushes, 38 sacks']);
        // n_boot 0: the interval columns are null
        expect(html).toContain('No interval for this season.');
    });
    test('a receiver: targets, no sacks', async () => {
        const html = await block([ADAMS_2015], 'Davante Adams');
        expect(cells(html, 'player-value-war')).toEqual(['Total', '-0.01', '—', '—']);
        expect(cells(html, 'player-value-yac')).toEqual(['Yards after catch', '-0.01', '-0.0006', '93 targets']);
        expect(cells(html, 'player-value-rush')).toEqual(['Rushing', '0.00', '—', '0 rushes']);
    });
    test('the interval when the release resampled drives', async () => {
        // illustrative interval values on Brady's real row (the fixture has no resamples)
        const html = await block([{ ...BRADY_2015, war_sd: 0.4, war_lower: 0.214, war_upper: 1.786, n_boot: 200 }]);
        expect(html).toContain('95% interval: 0.21 to 1.79, from 200 resamples of the season');
    });
    test('no row: the empty line; a failed read: unavailable', async () => {
        const empty = await block([], 'Davante Adams');
        expect(empty).toContain('id="player-value-empty"');
        expect(empty).toContain('No 2015 WAR for Davante Adams yet. The model rates QBs, RBs, WRs and TEs from 2006 on, each season once it is built.');
        expect(empty).not.toContain('player-value-table');
        const failed = await block(null);
        expect(failed).toContain('id="player-value-unavailable"');
        expect(failed).not.toContain('player-value-table');
    });
});

// owner 2026-12-31: Plus, like the college block
describe('a Plus section once Plus launched', () => {
    const as = async (rows: NflPlayerWarRow[] | null, locals: Record<string, unknown>) => {
        const { default: V } = await import('../src/components/player/PlayerValue.astro');
        return container.renderToString(V, { props: { rows, season: 2015, name: 'Tom Brady' }, locals: { league: 'nfl', ...locals } as any,
            request: new Request('https://gameonpaper.com/nfl/players/1') });
    };
    const launched = { flagOverrides: { 'gop-plus': true } };
    test('without Plus: the header and the Plus card, never a number', async () => {
        const free = await as([BRADY_2015], launched);
        expect(free).toContain('data-flag="nfl-player-war"');
        expect(free).toContain('id="player-value-method"');
        expect(free).toContain('See his 2015 wins above replacement with Game on Paper Plus.');
        for (const paid of ['player-value-table', 'player-value-war', 'player-value-interval', '0.98', '619 passes']) expect(free, paid).not.toContain(paid);
    });
    test('with Plus, or before the launch: the numbers; an unrated season and a failed read stay the lines everyone gets', async () => {
        for (const locals of [{ ...launched, plus: { email: 'fan@example.com', tier: 'plus' } }, { ...launched, adminPlus: true }, { flagOverrides: { 'gop-plus': false } }]) {
            const html = await as([BRADY_2015], locals);
            expect(cells(html, 'player-value-war')[1]).toBe('0.98');
            expect(html).not.toContain('plus-gated');
        }
        for (const [rows, id] of [[[], 'player-value-empty'], [null, 'player-value-unavailable']] as const) {
            const html = await as(rows as NflPlayerWarRow[] | null, launched);
            expect(html).toContain(`id="${id}"`);
            expect(html).not.toContain('plus-gated');
        }
    });
    test("the flag is not 'on' until 'gop-plus' is", () => expect(FLAGS['nfl-player-war'] !== 'on' || FLAGS['gop-plus'] === 'on').toBe(true));
});

describe('the player page', () => {
    test('read: the block after Situational Splits; not read (flag off): no block and no WAR text', async () => {
        const html = await page([ADAMS_2015]);
        expect(html).toContain('data-flag="nfl-player-war"');
        expect(html.indexOf('id="player-splits-panel"')).toBeLessThan(html.indexOf('data-flag="nfl-player-war"'));
        const off = await page();
        expect(off).not.toContain('nfl-player-war');
        expect(off).not.toContain('player-value');
        expect(await page([])).toContain('id="player-value-empty"');
    });
});

describe('loadPlayerSections: the read is gated', () => {
    const load = async (season: number | null, on: boolean, league: 'cfb' | 'nfl' = 'nfl', player = adamsIdentity) => {
        const { loadPlayerSections } = await import('../src/routes/player');
        return loadPlayerSections(player, season, league, { flagOverrides: { 'nfl-player-war': on } });
    };
    const warCalls = () => feed.calls.filter((c) => c[1] === 'player_war');
    test('on, an NFL season: his row by gsis id and season, from the nfl schema', async () => {
        feed.rows = [ADAMS_2015];
        const { sections, degraded } = await load(2015, true);
        expect(sections.war).toEqual([ADAMS_2015]);
        expect(degraded).toBe(false);
        expect(warCalls()).toHaveLength(1);
        const [source, table, query] = warCalls()[0] as [any, string, Record<string, string>];
        expect(source.schema).toBe('nfl');
        expect(table).toBe('player_war');
        expect(query).toMatchObject({ season: '2015', player_id: '00-0031381' });
    });
    test('off, the career view, or college: no read and no war key', async () => {
        feed.rows = [ADAMS_2015];
        for (const [season, on, league] of [[2015, false, 'nfl'], [null, true, 'nfl'], [2015, true, 'cfb']] as const) {
            const { sections } = await load(season, on, league);
            expect('war' in sections).toBe(false);
        }
        expect(warCalls()).toEqual([]);
    });
    test('no gsis id: no read, no row', async () => {
        const { sections } = await load(2015, true, 'nfl', { ...adamsIdentity, gsis_id: undefined });
        expect(sections.war).toEqual([]);
        expect(warCalls()).toEqual([]);
    });
    test('a route not served yet (404) is no row; any other failure is unavailable and degrades the page', async () => {
        const { SDVRequestError } = await import('../src/resources/sdv');
        feed.rows = new SDVRequestError(404, 'nfl/player_war', 'not found');
        let r = await load(2015, true);
        expect(r.sections.war).toEqual([]);
        expect(r.degraded).toBe(false);
        feed.rows = new SDVRequestError(500, 'nfl/player_war', 'boom');
        r = await load(2015, true);
        expect(r.sections.war).toBeNull();
        expect(r.degraded).toBe(true);
    });
});
