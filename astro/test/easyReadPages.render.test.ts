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
    test('with nothing behind or nothing ahead there is no fold, and off the days run in order', async () => {
        for (const [easy, at] of [[true, '2026-12-04T15:00Z'], [true, '2026-12-08T15:00Z'], [false, '2026-12-05T15:00Z']] as const) {
            const html = await page(easy, at);
            expect(days(html)).toEqual(['2026-12-04', '2026-12-05']);
            expect(html).not.toContain('tv-earlier');
        }
    });
});
