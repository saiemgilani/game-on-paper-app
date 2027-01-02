import './helpers/basketballPreview'; // first: this file's "off" states are from before the sections opened
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import type { ESPNScheduleEvent } from '../src/resources/espn';
import { tvDays } from '../src/utils/tvGrid';
import { renderLocals } from './helpers/renderLocals';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

const sources = import.meta.glob<string>('../src/{components,pages}/**/*.{astro,svelte}', { query: '?raw', import: 'default', eager: true });
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const board = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/scoreboard-${name}.json.gz`, import.meta.url))).toString()) as ESPNScheduleEvent[];
const locals = (easy: boolean, over: Partial<App.Locals> = {}) => renderLocals({ league: 'cfb', preview: true, flagOverrides: { 'site-search': false, 'easy-read': easy }, ...over });

describe('the football scoreboard', () => {
    const final = { type: { id: '3', name: 'STATUS_FINAL', completed: true, detail: 'Final', shortDetail: 'Final' }, period: 4, clock: 0 };
    // the real title weekend, with one Friday and one Saturday game played
    const events = board('cfb-2026-ccg').sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const played = [events[0], events[1]];
    const games = () => structuredClone(events).map((e) => played.some((p) => p.id === e.id) ? { ...e, status: final, competitions: e.competitions.map((c) => ({ ...c, status: final })) } : e) as ESPNScheduleEvent[];
    const page = async (easy: boolean, isScoreboard = true) => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        return container.renderToString(SchedulePage, { props: { season: 2026, week: 15, isScoreboard, games: games() }, request: new Request('https://gameonpaper.com/'), locals: locals(easy) });
    };
    // the phone rows come first in the page, then the desktop cards
    const order = (html: string) => [...new Set([...html.slice(html.indexOf('game-compact-list')).matchAll(/href="[^"]*\/game\/(\d+)/g)].map((m) => m[1]))];

    test('opens on the games still to come; the finished ones follow under their own heading, newest first', async () => {
        const html = await page(true), ids = order(html);
        expect(ids).toHaveLength(events.length);
        expect(ids.slice(0, -2).sort()).toEqual(events.slice(2).map((e) => String(e.id)).sort());
        expect(ids.slice(-2)).toEqual([String(played[1].id), String(played[0].id)]);
        expect(html.match(/id="finished-games"/g)).toHaveLength(1);
        expect(html).toMatch(/data-easy[\s\S]*form-picker[\s\S]*data-flag="easy-read"/);
    });
    test('off, or on a past week, the order and the page stay as they were', async () => {
        const off = await page(false);
        expect(order(off).slice(0, 2).sort()).toEqual(played.map((e) => String(e.id)).sort());
        expect(off).not.toMatch(/finished-games|data-easy|note-more/);
        expect(await page(true, false)).not.toContain('finished-games');
    });
});

describe('the TV schedule', () => {
    const page = async (easy: boolean, at: string) => {
        vi.useFakeTimers({ now: new Date(at), toFake: ['Date'] });
        try {
            const { default: TvGrid } = await import('../src/components/schedule/TvGrid.astro');
            return await container.renderToString(TvGrid, { props: { league: 'cfb', days: tvDays(board('cfb-2026-ccg')) }, locals: locals(easy) });
        } finally { vi.useRealTimers(); }
    };
    const days = (html: string) => [...html.matchAll(/<h2[^>]*id="tv-([\d-]+)"/g)].map((m) => m[1]);
    test('the days already over go last, folded', async () => {
        const html = await page(true, '2026-12-05T15:00Z');
        expect(days(html)).toEqual(['2026-12-05', '2026-12-04']);
        expect(html).toMatch(/id="tv-2026-12-05"[\s\S]*<details[^>]*id="tv-earlier"[^>]*><summary[^>]*>Earlier this week<\/summary>[\s\S]*id="tv-2026-12-04"/);
    });
    test('on a phone every game may wrap, its time above it, so the evening column fits', async () => {
        const html = await page(true, '2026-12-05T15:00Z');
        expect(html.match(/class="tv-game text-nowrap mb-1"/g)).toHaveLength(board('cfb-2026-ccg').length);
        expect(html).toMatch(/@media \(max-width: 767\.98px\)[^<]*\.tv-game, th\[scope="row"\]\) \{ white-space: normal !important; \}/);
    });
    test('with nothing behind or nothing ahead there is no fold, and off the days run in order', async () => {
        for (const [easy, at] of [[true, '2026-12-04T15:00Z'], [true, '2026-12-08T15:00Z'], [false, '2026-12-05T15:00Z']] as const) {
            const html = await page(easy, at);
            expect(days(html)).toEqual(['2026-12-04', '2026-12-05']);
            expect(html).not.toContain('tv-earlier');
        }
    });
});

describe('the glossary', () => {
    const page = async (over: Partial<App.Locals>, easy = true) => {
        const { default: GlossaryRoute } = await import('../src/components/routes/GlossaryRoute.astro');
        return container.renderToString(GlossaryRoute, { request: new Request('https://gameonpaper.com/glossary'), locals: locals(easy, over) });
    };
    const terms = (html: string) => [...html.matchAll(/class="row mb-3 glossary-entry" id="([^"]+)"/g)].map((m) => m[1]);
    const h1 = (html: string) => html.match(/<h1[^>]*>\s*([^<]+?)\s*</)?.[1];
    test("a basketball league's copy is its own terms, under its own name", async () => {
        const football = terms(await page({ league: 'cfb' }));
        for (const [league, name] of [['nba', 'NBA'], ['wnba', 'WNBA'], ['mbb', "Men's College Basketball"], ['wbb', "Women's College Basketball"]] as const) {
            const html = await page({ league }), own = terms(html);
            expect(h1(html)?.replaceAll('&#39;', "'")).toBe(`${name} Advanced Stats Glossary`);
            expect(own.length, league).toBeGreaterThan(20);
            expect(new Set(own).size).toBe(own.length);
            for (const flags of [{}, { 'bball-impact': false }]) {
                const copy = await page({ league, flagOverrides: flags } as Partial<App.Locals>);
                for (const [, letter] of copy.matchAll(/href=['"]#(glossary-section-\w)/g)) expect(copy, `${league} ${letter}`).toMatch(new RegExp(`id=["']${letter}["']`));
            }
            expect(own.some((t) => /havoc|line-yards|stuff-rate/.test(t)), league).toBe(false);
            expect(html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '')).not.toContain('College Football Advanced Stats Glossary');
        }
        expect(football.some((t) => /havoc/.test(t))).toBe(true);
    });
    test("off, and on football's pages, it is as it was; a term of a feature the viewer can't see is left out", async () => {
        const off = await page({ league: 'nba' }, false);
        expect(h1(off)).toBe('College Football Advanced Stats Glossary');
        expect(terms(off)).toEqual(terms(await page({ league: 'cfb' })));
        const all = terms(await page({ league: 'mbb' })), hidden = terms(await page({ league: 'mbb', preview: false }));
        expect(all.length).toBeGreaterThan(hidden.length);
    });
});

describe('the sentence a page opens with', () => {
    const page = async (easy: boolean, path: string, over: Partial<App.Locals> = {}, slot = '<div class="container"><h1>Kneel Down</h1><p>Body</p></div>') => {
        const { default: GenericPage } = await import('../src/layouts/GenericPage.astro');
        return container.renderToString(GenericPage, { props: { title: 'T', breadcrumbs: [{ text: 'T' }] }, slots: { default: slot }, request: new Request(`https://gameonpaper.com${path}`), locals: locals(easy, over) });
    };
    const lead = (html: string) => html.match(/<h1>[^<]*<\/h1><p class="[^"]*" data-lead>([^<]*)<\/p>/)?.[1];
    test('goes under the heading, on the preview address and in each league', async () => {
        expect(lead(await page(true, '/kneel'))).toMatch(/^Enter the clock/);
        expect(lead(await page(true, '/preview/kneel/'))).toMatch(/^Enter the clock/);
        expect(lead(await page(true, '/nfl/tv', { league: 'nfl' }))).toContain("This week's NFL games");
        expect(lead(await page(true, '/nba/glossary', { league: 'nba' }))).toContain('the NBA pages');
    });
    test('is not there for a visitor, on a page with its own, or on a page without one', async () => {
        expect(await page(false, '/kneel')).not.toContain('data-lead');
        expect((await page(true, '/kneel', {}, '<h1>A</h1><p data-lead>Mine.</p>')).match(/data-lead/g)).toHaveLength(1);
        expect(await page(true, '/about')).not.toContain('data-lead');
    });
});

describe('the phone rules', () => {
    // a rule whose hook was renamed does nothing and nobody notices
    test.each([
        'print-export-control', 'board-menus', 'data-columns-button', 'data-flag="team-leaders"', 'data-flag="chart-presets"',
        'leader-actions', 'data-sortable-leaders', 'leader-controls', 'leader-filters', 'data-flag="special-teams-leaders"', 'builder-controls', 'builder-x',
        'multiples-grid',
    ])('%s is still on a page', (hook) => {
        const style = sources['../src/components/EasyReadHead.astro'];
        expect(style).toContain(hook);
        expect(Object.entries(sources).some(([file, text]) => !file.endsWith('EasyReadHead.astro') && text.includes(hook))).toBe(true);
    });
});

// last in the file: it loads the page again with a made-up poll, and modules loaded before that can't be drawn after it
describe('the college top 25', () => {
    const team = (current: number, more: object) => ({ current, previous: current, trend: '-', recordSummary: '12-1', team: { id: '61', location: 'Georgia', nickname: 'Bulldogs' }, ...more });
    const page = async (easy: boolean, ranks: object[]) => {
        vi.doMock('../src/resources/espn', async (real) => ({ ...(await real<object>()), retrieveRankings: async () => ({ latestSeason: { year: 2026 }, rankings: [{ id: '21', name: 'Playoff Committee Rankings', season: { year: 2026 }, occurrence: { displayValue: 'Week 15' }, ranks }] }) }));
        vi.resetModules();
        try {
            const { default: Rankings } = await import('../src/pages/rankings.astro');
            return await container.renderToString(Rankings, { request: new Request('https://gameonpaper.com/rankings'), locals: locals(easy, { flagOverrides: { 'site-search': false, 'rankings-analytics': false, 'easy-read': easy } }) });
        } finally { vi.doUnmock('../src/resources/espn'); vi.resetModules(); }
    };
    // ESPN sends the committee's teams with 0 points and 0 first-place votes
    test("the committee's table has no points column; a poll with points keeps it, and off both do", async () => {
        const committee = [team(1, { points: 0, firstPlaceVotes: 0 })], poll = [team(1, { points: 1550, firstPlaceVotes: 62 })];
        const on = await page(true, committee);
        expect(on).toContain('Georgia');
        expect(on).not.toMatch(/>Pts<|First-place votes in parentheses/);
        for (const html of [await page(true, poll), await page(false, committee)]) expect(html).toMatch(/>Pts<[\s\S]*First-place votes in parentheses\. Poll data from ESPN\./);
    });
});
