import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { normalizeAstroSnapshot } from './helpers/normalizeAstroSnapshot';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FLAGS } from '../src/utils/features';
import { NO_COHORT } from '../src/utils/players';

// TFD-13, 'player-profile-tiles': the player page's Player Profile panel on real 2025 Data API rows
// (fixtures/README.md, player-profile-2025.json). The expected cells were read off the fixture by hand.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const fx = JSON.parse(readFileSync(new URL('./fixtures/player-profile-2025.json', import.meta.url)).toString());
const hardy = fx.cfb['5197065'];
const scudero = fx.cfb['5152815'];
const cmc = fx.nfl['3117251'];
const mccord = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());

const feed: { seasons: any[], usage: any[] | Error, usageCalls: unknown[][] } = { seasons: [], usage: [], usageCalls: [] };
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
    retrievePlayerPassPlays: async () => null,
    retrievePlayerUsage: async (...args: unknown[]) => {
        feed.usageCalls.push(args);
        if (feed.usage instanceof Error) throw feed.usage;
        return feed.usage;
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
beforeEach(() => { feed.seasons = []; feed.usage = []; feed.usageCalls = []; });

const ON = { 'player-profile-tiles': true };
const OFF = { 'player-profile-tiles': false, ...FOOTBALL_DEC22_OFF };

async function page(league: 'cfb' | 'nfl', espnId: string, seasonRows: any[], usage: any[], flags: Record<string, boolean>, usageFailed = false) {
    const { default: Page } = await import('../src/components/player/PlayerPage.astro');
    const sections = {
        seasonRows, games: [], splits: [], espnGameIds: {}, leagueBreaks: {}, leagueCohort: NO_COHORT, splitBreaks: {},
        splitCohorts: {}, teamRows: [], neighborLists: [], passPlays: null, usage,
        failed: { seasons: false, games: false, splits: false, neighbors: false, usage: usageFailed },
    };
    const player = { ...mccord.identity, espn_id: espnId, seasons: [2025] };
    const path = league === 'nfl' ? `/nfl/players/${espnId}` : `/players/${espnId}`;
    return container.renderToString(Page, {
        props: { player, season: 2025, sections },
        locals: { league, flagOverrides: flags } as any, request: new Request(`https://gameonpaper.com${path}?season=2025`),
    });
}
/** a profile row's cells, the metric label first, tags stripped */
const row = (html: string, key: string) => {
    const tr = html.match(new RegExp(`<tr[^>]*data-profile-row="${key}"[^>]*>([\\s\\S]*?)</tr>`))![1];
    return [...tr.matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
};

describe("'player-profile-tiles'", () => {
    test('is a preview flag', () => { expect(FLAGS['player-profile-tiles']).toBe('preview'); });

    test('college RB (Ahmad Hardy, Missouri 2025): the rushing profile and the share-of-team rows', async () => {
        const html = await page('cfb', '5197065', hardy.seasons, hardy.usage, ON);
        expect(html).toContain('data-flag="player-profile-tiles"');
        expect(html.indexOf('id="player-splits-panel"')).toBeLessThan(html.indexOf('data-flag="player-profile-tiles"'));
        expect(html).toContain('id="player-profile-rushing"');
        expect(html).toContain('aria-labelledby="player-profile-rushing-caption" tabindex="0"');
        expect(html).toContain('Rushing profile · 2025');
        expect(html).toContain('Targets and share of team · 2025');
        expect(html).toMatch(/aria-label="[^"]+, 2025" href="\/year\/2025\/team\/142"/);
        expect(html).toMatch(/data-profile-row="first-down-share"[^>]*>\s*<th scope="row"/);
        expect(html).toContain('align-self-center text-small text-body-secondary');
        expect(row(html, 'carries')).toEqual(['Carries', '243']);
        expect(row(html, 'line')).toEqual(['4 or fewer yards', '58.8%']);
        expect(row(html, 'second')).toEqual(['Second level (5-10)', '25.9%']);
        expect(row(html, 'open')).toEqual(['Open field (11+)', '15.2%']);
        expect(row(html, 'stuff')).toEqual(['Stuff rate', '15.2% #127']);
        expect(row(html, 'one-score')).toEqual(['EPA/carry, one score', '0.19 173 car.']);
        expect(row(html, 'not-one-score')).toEqual(['EPA/carry, otherwise', '0.15 70 car.']);
        expect(row(html, 'targets')).toEqual(['Targets', '8']);
        expect(row(html, 'target-share')).toEqual(['Target share', '2.2%']);
        expect(row(html, 'epa-target')).toEqual(['EPA/target', '-0.31']);
        expect(row(html, 'touch-share')).toEqual(['Touch share', '34.9%']);
        expect(row(html, 'first-down-share')).toEqual(['1st down share', '26.9%']);
        expect(row(html, 'rz-touches')).toEqual(['Red-zone touches', '37 10 TD']);
        // the team column links his team-season
        expect(html).toContain('href="/year/2025/team/142"');
        expect(html).not.toContain('player-profile-unavailable');
    });

    test('today\'s published rows carry neither `adot` nor `team_rz_touches`: no aDOT row, no red-zone share row', async () => {
        expect('adot' in hardy.usage[0] || 'team_rz_touches' in hardy.usage[0]).toBe(false);
        const html = await page('cfb', '5197065', hardy.seasons, hardy.usage, ON);
        expect(html).not.toContain('data-profile-row="adot"');
        expect(html).not.toContain('data-profile-row="rz-share"');
        expect(row(html, 'rz-touches')).toEqual(['Red-zone touches', '37 10 TD']);
    });

    test('once the producer publishes them: aDOT and red-zone share = rz_touches / team_rz_touches', async () => {
        // the real 2025 rows plus the two columns the producer lane is adding (values made up for the test)
        const usage = [{ ...scudero.usage[0], adot: 9.84, team_rz_touches: 40 }];
        const html = await page('cfb', '5152815', scudero.seasons, usage, ON);
        expect(row(html, 'adot')).toEqual(['aDOT', '9.8']);
        // 10 of his team's 40 red-zone touches
        expect(row(html, 'rz-share')).toEqual(['Red-zone share', '25.0% 10 of 40']);
        expect(row(html, 'rz-touches')).toEqual(['Red-zone touches', '10 4 TD']);
        // a null aDOT (an uncharted season) or a zero team total: those rows drop, the rest stay
        const bare = await page('cfb', '5152815', scudero.seasons, [{ ...scudero.usage[0], adot: null, team_rz_touches: 0 }], ON);
        expect(bare).not.toContain('data-profile-row="adot"');
        expect(bare).not.toContain('data-profile-row="rz-share"');
        expect(row(bare, 'rz-touches')).toEqual(['Red-zone touches', '10 4 TD']);
    });
    test('aDOT is a college row: an NFL usage row with an adot column still shows none (NFL air yards are on completions only)', async () => {
        const html = await page('nfl', '5152815', scudero.seasons, [{ ...scudero.usage[0], adot: 9.84 }], ON);
        expect(html).toContain('data-profile-row="targets"');
        expect(html).not.toContain('data-profile-row="adot"');
    });
    test('more red-zone touches than the team total is a bad row: no share', async () => {
        const html = await page('cfb', '5152815', scudero.seasons, [{ ...scudero.usage[0], team_rz_touches: 5 }], ON);
        expect(html).not.toContain('data-profile-row="rz-share"');
    });

    test('college WR with no rushing row (Danny Scudero, San Jose State 2025): the target rows alone', async () => {
        const html = await page('cfb', '5152815', scudero.seasons, scudero.usage, ON);
        expect(html).not.toContain('id="player-profile-rushing"');
        expect(row(html, 'targets')).toEqual(['Targets', '160']);
        expect(row(html, 'target-share')).toEqual(['Target share', '32.6%']);
        expect(row(html, 'epa-target')).toEqual(['EPA/target', '0.26']);
        expect(row(html, 'rz-touches')).toEqual(['Red-zone touches', '10 4 TD']);
    });

    test('NFL twin (Christian McCaffrey 2025): same panel, same columns', async () => {
        const html = await page('nfl', '3117251', cmc.seasons, cmc.usage, ON);
        expect(row(html, 'carries')).toEqual(['Carries', '311']);
        expect(row(html, 'line')).toEqual(['4 or fewer yards', '66.9%']);
        expect(row(html, 'open')).toEqual(['Open field (11+)', '7.1%']);
        expect(row(html, 'stuff')).toEqual(['Stuff rate', '18.6% #31']);
        expect(row(html, 'not-one-score')).toEqual(['EPA/carry, otherwise', '-0.10 89 car.']);
        expect(row(html, 'touch-share')).toEqual(['Touch share', '47.6%']);
        expect(row(html, 'rz-touches')).toEqual(['Red-zone touches', '102 18 TD']);
        expect(html).toContain('href="/nfl/year/2025/team/25"');
    });

    test('a season without the profile columns (2024) and no usage row: no panel', async () => {
        const html = await page('cfb', '4433971', mccord.seasons.data.map((r: any) => ({ ...r, season: 2025 })), [], ON);
        expect(html).not.toContain('player-profile');
    });

    test('a failed usage read says so; the rushing rows still render', async () => {
        const html = await page('cfb', '5197065', hardy.seasons, [], ON, true);
        expect(html).toContain('id="player-profile-unavailable"');
        expect(html).toContain('id="player-profile-rushing"');
        expect(html).not.toContain('id="player-profile-usage"');
    });

    test('off: the page is the same whatever the profile data, with no panel', async () => {
        const off = await page('cfb', '5197065', hardy.seasons, hardy.usage, OFF);
        expect(off).not.toContain('player-profile');
        expect(await page('cfb', '5197065', hardy.seasons, [], OFF)).toBe(off);
        await expect(normalizeAstroSnapshot(off))
            .toMatchFileSnapshot('./__player_profile_byte_identity__/cfb-off.html');
    });
});

describe('loadPlayerSections: the usage read is gated', () => {
    const load = async (season: number, flags: Record<string, boolean>, league: 'cfb' | 'nfl' = 'cfb') => {
        const { loadPlayerSections } = await import('../src/routes/player');
        return loadPlayerSections({ ...mccord.identity, espn_id: '5197065' }, season, league, { flagOverrides: flags });
    };
    test('on: his rows, read by his ESPN id, season and league', async () => {
        feed.seasons = hardy.seasons; feed.usage = hardy.usage;
        const r = await load(2025, ON);
        expect(r.sections.usage).toBe(hardy.usage);
        expect(feed.usageCalls).toEqual([['5197065', 2025, 'cfb']]);
        expect(r.degraded).toBe(false);
    });
    test('off, or before the usage table is sound (2005): no read', async () => {
        feed.usage = hardy.usage;
        expect((await load(2025, OFF)).sections.usage).toEqual([]);
        expect((await load(2004, ON)).sections.usage).toEqual([]);
        expect(feed.usageCalls).toEqual([]);
    });
    test('the career view: no read', async () => {
        const { loadPlayerSections } = await import('../src/routes/player');
        await loadPlayerSections(mccord.identity, null, 'cfb', { flagOverrides: ON });
        expect(feed.usageCalls).toEqual([]);
    });
    test('a failed read: empty rows, marked failed, the page degraded (not cached)', async () => {
        feed.usage = new Error('upstream down');
        const r = await load(2025, ON, 'nfl');
        expect(r.sections.usage).toEqual([]);
        expect(r.sections.failed.usage).toBe(true);
        expect(r.degraded).toBe(true);
    });
});

test('once Plus opened, a reader without it gets the card in place of the tiles', async () => {
    const free = await page('cfb', '5197065', hardy.seasons, hardy.usage, { ...ON, 'gop-plus': true });
    expect(free).toContain('id="player-profile-plus"');
    expect(free).not.toMatch(/data-profile-row|id="player-profile-rushing"/);
    expect(await page('cfb', '5197065', hardy.seasons, hardy.usage, ON)).not.toContain('player-profile-plus');
});
