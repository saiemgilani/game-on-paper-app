import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { loadRenderers } from 'astro:container';
import ScatterRoute from '../../src/components/routes/NbaScatterRoute.astro';
import type { AstroGlobal } from 'astro';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BASKETBALL } from '../../src/basketball/config';
import PlayerOnOff from '../../src/components/nba/PlayerOnOff.astro';
import OnOffTab from '../../src/components/nba/OnOffTab.astro';
import { darkLogo, logosUncrowded, scatterLayout } from '../../src/nba/charts/scatterChart';
import { retrieveSeasonTeamStrength } from '../../src/resources/scatterViews';
import { prepareBasketballScatter } from '../../src/routes/basketball/scatter';
import { isFeatureEnabled } from '../../src/utils/features';
import { bballOnly } from '../helpers/flags';

// Render only the page content so layout resources cannot start background reads.
vi.mock('../../src/layouts/GenericPage.astro', async () => {
    const { createComponent, render, renderSlot } = await import('astro/runtime/server/index.js');
    return { default: createComponent((result, _props, slots) => render`${renderSlot(result, slots.default)}`) };
});
const season = 2041;
const flags = ['bball-scatter-conference-medians', 'bball-scatter-full-logos', 'bball-on-off', 'bball-player-on-off'] as const;
const parent = 'bball-college-impact-scatter';
vi.mock('../../src/routes/basketball/season', () => ({
    resolveBasketballSeason: () => ({ season, current: season, q: '', seasons: [season] }),
    readCoverageNote: async () => null,
    readBasketballSeasonRows: async () => [],
}));
vi.mock('../../src/resources/nbaShots', () => ({
    retrieveConferenceRows: async (_season: number, league: string) => ({
        teams: [1, 2, 3, 4].map(id => ({ team_id: String(91000 + id), conference_id: league + (id < 3 ? ':test' : ':other') })),
        groups: ['test', 'other'].map(id => ({ group_id: league + ':' + id, short_name: id })),
    }),
}));
vi.mock('../../src/resources/scatterViews', () => ({
    retrieveSeasonTeamStrength: vi.fn(async () => [1, 2, 3, 4].map(id => ({
        team_id: 91000 + id, adj_off_rtg: 90 + 10 * id, adj_def_rtg: 110 - 5 * id,
    }))),
}));
afterEach(() => { vi.restoreAllMocks(); vi.clearAllMocks(); });

function request(search: string, locals: object) {
    return { url: new URL('https://example.invalid/scatter?view=teams&' + search), locals: { ...locals },
        response: { headers: new Headers() }, cache: { set: vi.fn() } } as unknown as AstroGlobal;
}

describe('basketball depth access', () => {
    it('keeps all four switches in preview, with the team scatter and on/off withheld after a simulated Plus launch', () => {
        for (const key of flags) {
            expect(isFeatureEnabled(key, {})).toBe(false);
            expect(isFeatureEnabled(key, { preview: true })).toBe(true);
            expect(isFeatureEnabled(key, { preview: true, adminPlus: true, flagOverrides: { [key]: false } })).toBe(false);
        }
        // The two scatter controls live inside the Plus-only college team view.
        const launch = { preview: true, flagOverrides: { 'gop-plus': true } };
        for (const key of [parent, ...flags.slice(2)]) {
            expect(isFeatureEnabled(key, launch)).toBe(false);
            expect(isFeatureEnabled(key, { ...launch, plus: {} })).toBe(true);
            expect(isFeatureEnabled(key, { ...launch, adminPlus: true })).toBe(true);
        }
    });
    it('keeps whole logos on small conference plots and crops the national field', () => {
        for (const width of [366, 1280]) {
            expect(logosUncrowded(18, width)).toBe(true);
            expect(logosUncrowded(360, width)).toBe(false);
        }
        expect(darkLogo('/teamlogos/ncaa/500/91001.png')).toBe('/teamlogos/ncaa/500-dark/91001.png');
    });
});

describe.each(['mbb', 'wbb'] as const)('%s team scatter', league => {
    it('withholds team reads from a free viewer even if the URL requests national medians', async () => {
        for (const locals of [{}, { preview: true, flagOverrides: { 'gop-plus': true } }]) {
            const prep = await prepareBasketballScatter(request('conference=test&medians=di', locals), league);
            expect(prep).not.toHaveProperty('view');
        }
        expect(retrieveSeasonTeamStrength).not.toHaveBeenCalled();
    });

    it('moves the crosshair without changing the selected teams and omits the toggle for all teams', async () => {
        vi.spyOn(BASKETBALL[league].teams, 'inSeason').mockImplementation(id => ({
            team_id: id, espn_id: id, tricode: 'T' + id, name: 'Team ' + id, color: 'gray',
        }));
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        async function load(query: string, toggle = true) {
            const locals = { preview: true, plus: { email: 'synthetic@example.invalid', tier: 'plus' as const, expires: '2099-01-01' },
                flagOverrides: { ...bballOnly(parent, ...flags),
                'gop-plus': true, 'bball-scatter-conference-medians': toggle, 'bball-scatter-full-logos': toggle } };
            const prep = await prepareBasketballScatter(request(query, locals), league);
            if ('unavailable' in prep || prep.view?.kind !== 'teams' || prep.view.failed) throw new Error('missing team scatter');
            const html = await container.renderToString(ScatterRoute, {
                request: new Request(request(query, locals).url), locals: { ...locals, league } as unknown as App.Locals,
                props: { data: prep },
            });
            expect(html.includes('data-flag="bball-scatter-full-logos"')).toBe(toggle);
            expect(html.includes('data-flag="bball-scatter-conference-medians"')).toBe(toggle && !query.includes('conference=all'));
            return { ids: prep.points.map(p => p.team_id), medians: prep.view.medians,
                layout: scatterLayout(prep.points, 'adjOffRtg', 'adjDefRtg', prep.view.medians?.values) };
        }
        const selected = await load('conference=test');
        const national = await load('conference=test&medians=di');
        expect(selected.ids).toEqual([91001, 91002]);
        expect(national.ids).toEqual(selected.ids);
        expect(selected.medians?.national).toBe(false);
        expect(selected.layout).toMatchObject({ medianX: 105, medianY: 102.5 });
        expect(national.medians?.national).toBe(true);
        expect(national.layout).toMatchObject({ medianX: 115, medianY: 97.5 });
        expect((await load('conference=all&medians=di')).medians).toBeUndefined();
        expect((await load('conference=test&medians=di', false)).medians).toBeUndefined();
    });
});

describe.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s on/off', league => {
    it('matches the rank explanation and colors on team and player pages', async () => {
        const pro = league === 'nba' || league === 'wnba';
        const line = {
            team_id: 91001, player_id: 91003, games: 14, team_games: 14, minutes_on: 330, minutes_off: 230,
            poss_on: 500, poss_off: 400,
            off_rtg_on: 103, off_rtg_off: 99, off_rtg_diff: 4, off_rtg_on_pct: 98, off_rtg_diff_pct: pro ? 96 : null,
            def_rtg_on: 101, def_rtg_off: 100, def_rtg_diff: 1, def_rtg_on_pct: 50, def_rtg_diff_pct: null,
            net_rtg_on: 2, net_rtg_off: -1, net_rtg_diff: 3, net_rtg_on_pct: null, net_rtg_diff_pct: league === 'nba' ? 4 : null,
        };
        const names = new Map([['91003', 'Test Player']]);
        const container = await AstroContainer.create();
        const locals = { league, preview: true } as App.Locals;
        const player = await container.renderToString(PlayerOnOff, { locals, props: {
            season, q: '', name: 'Test Player', data: { teams: [line], partners: [], names, tricodes: new Map() },
        } });
        const team = await container.renderToString(OnOffTab, { locals, props: {
            season, current: season, basePath: '/test', teamName: 'Example', data: { players: [line], names, wowy: null, lines: [], all: true },
        } });
        for (const html of [player, team]) {
            expect(html).toContain(league === 'nba' ? 'large sample both with and without'
                : league === 'wnba' ? 'ranked for ORtg only' : 'a college season is too short');
            expect(html).toContain('too few possessions to rank or is near the middle');
            const body = html.split('<tbody>')[1].split('</tbody>')[0];
            const ratings = [...body.matchAll(/<td\b([^>]*)>/g)].slice(-9);
            expect(ratings).toHaveLength(9);
            expect(ratings.map(m => m[1].match(/hulk-bg-level-\d/)?.[0] ?? null)).toEqual([
                'hulk-bg-level-9', null, null, null, null, null,
                pro ? 'hulk-bg-level-9' : null, null, league === 'nba' ? 'hulk-bg-level-0' : null,
            ]);
        }
    });
});
