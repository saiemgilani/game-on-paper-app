import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';

// G4, 'game-updated-stamp': a live game page says when /process built its data, in the Latest panel's header since
// ACC-2026-0384 (it crowded the game header). Real, offline /process payloads (fixtures/README.md), turned live by their
// header status: CMU at OKST 2016, JAX at CLE 2026; the whole page from NDSU at ACU 2024 (gamePage.render.test.ts).
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;
const BUILT = '2026-12-12T18:04:00Z';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

function payload(league: keyof typeof FIXTURES, live: boolean, updatedAt: string | null = BUILT) {
    const game = structuredClone(loadGzJson(FIXTURES[league]));
    if (live) game.header.competitions[0].status = { clock: 300, period: 2, type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: '5:00 - 2nd Quarter', shortDetail: '5:00 - 2nd' } };
    if (updatedAt === null) delete game.updatedAt; else game.updatedAt = updatedAt;
    return game;
}

// on undefined: no override, so the flag's own state (a public viewer)
async function render(league: keyof typeof FIXTURES, game: any, on?: boolean) {
    const { default: GameUpdatedStamp } = await import('../src/components/game/GameUpdatedStamp.astro');
    return container.renderToString(GameUpdatedStamp, {
        props: { status: game.header.competitions[0].status, updatedAt: game.updatedAt },
        locals: { league, flagOverrides: on === undefined ? {} : { 'game-updated-stamp': on } } as any,
    });
}
async function header(league: keyof typeof FIXTURES, game: any) {
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    return container.renderToString(GameHeader, { props: { game }, locals: { league } as any });
}
const LINE = /<p[^>]*data-flag="game-updated-stamp"[^>]*>Updated <time datetime="([^"]+)" data-freshness[^>]*>([^<]+)<\/time><\/p>/g;

describe('game-updated-stamp: a live game says when its data was built', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] on, live: one line, the build time in UTC`, async () => {
            const html = await render(league, payload(league, true), true);
            const lines = [...html.matchAll(LINE)];
            expect(lines).toHaveLength(1); // one panel, at every width
            for (const [, iso, text] of lines) {
                expect(iso).toBe(BUILT);
                expect(text).toBe('Dec 12, 2026, 6:04 PM UTC');
            }
        });
        test(`[${league}] public (the flag is on, owner 2026-12-12): every viewer of a live game gets the line`, async () => {
            expect([...(await render(league, payload(league, true))).matchAll(LINE)]).toHaveLength(1);
        });
        test(`[${league}] the game header no longer carries it (ACC-2026-0384), and still says the status`, async () => {
            const html = await header(league, payload(league, true));
            expect(html).not.toContain('game-updated-stamp');
            expect(html).not.toContain('data-freshness');
            expect(html).toContain('LIVE - 5:00 - 2nd Quarter');
        });
        test(`[${league}] between periods, ESPN ahead of the plays (ACC-2026-0385): the header names the quarter the last play ended`, async () => {
            const g = payload(league, true);
            expect(g.plays.at(-1).period).toBe(4); // the fixture's last play is in the 4th
            g.header.competitions[0].status = { clock: 0, period: 5, type: { id: '22', name: 'STATUS_END_PERIOD', state: 'in', completed: false, description: 'End of Period', detail: 'End of OT', shortDetail: 'End of OT' } };
            const html = await header(league, g);
            expect(html).toContain('LIVE - End of 4th Quarter');
            expect(html).not.toContain('End of OT');
        });
        test(`[${league}] off: the header without the line, script included`, async () => {
            const html = await render(league, payload(league, true), false);
            expect(html).not.toContain('game-updated-stamp');
            expect(html).not.toContain('data-freshness');
            // the time in the payload changes nothing (island uids are random per render)
            const strip = (h: string) => h.replace(/\buid="[^"]*"/g, '');
            expect(strip(html)).toBe(strip(await render(league, payload(league, true, null), false)));
            // the localizing script is a conditional one (Astro 5+ renders it only where it renders): on adds exactly it
            const scripts = (h: string) => (h.match(/<script\b/g) ?? []).length;
            expect(scripts(html)).toBe(0);
            expect(scripts(await render(league, payload(league, true), true))).toBe(1);
        });
        test(`[${league}] on, delayed before kickoff (state 'pre'): nothing`, async () => {
            const g = payload(league, false);
            g.header.competitions[0].status = { clock: 900, period: 1, type: { id: '7', name: 'STATUS_DELAYED', state: 'pre', completed: false, description: 'Delayed', detail: 'Delayed', shortDetail: 'Delayed' } };
            expect(await render(league, g, true)).not.toContain('game-updated-stamp');
        });
        test(`[${league}] on, but final (the fixture's own status): nothing`, async () => {
            const html = await render(league, payload(league, false), true);
            expect(html).not.toContain('game-updated-stamp');
        });
        test.each([[null], ['not a time']])(`[${league}] on, live, updatedAt %s (null: absent): nothing, never an invented time`, async (bad) => {
            const html = await render(league, payload(league, true, bad), true);
            expect(html).not.toContain('game-updated-stamp');
        });
    }
});

// The whole page: the line sits in the Latest panel's header, above the drive line, and nowhere else.
const PAGE_ID = 401729745;
const pagePayload = (() => {
    const g = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString());
    g.header.competitions[0].status = { clock: 300, period: 4, type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: '5:00 - 4th Quarter', shortDetail: '5:00 - 4th' } };
    g.updatedAt = BUILT;
    return JSON.stringify(g);
})();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${PAGE_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(pagePayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

describe('game-updated-stamp on the live game page', () => {
    test('one line, inside the Latest panel heading, before the drive line; none above the page tabs', async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        const game = await retrieveProcessedGame(PAGE_ID, 30);
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const html = await container.renderToString(GamePage, { props: { id: PAGE_ID, game }, request: new Request(`https://gameonpaper.com/game/${PAGE_ID}`) });
        const lines = [...html.matchAll(LINE)];
        expect(lines).toHaveLength(1);
        const at = html.indexOf('data-flag="game-updated-stamp"');
        const latest = html.indexOf('id="latest-panel"');
        expect(latest).toBeGreaterThan(-1);
        expect(at).toBeGreaterThan(latest);
        expect(at).toBeLessThan(html.indexOf('class="panel-body"', latest)); // the heading, not the plays
        const tabs = html.indexOf('game-nav-sticky');
        expect(tabs).toBeGreaterThan(-1); // the page tabs render, so the next line compares against them
        expect(at).toBeGreaterThan(tabs); // below the tabs, not in the header
        expect(html).toContain('LIVE - 5:00 - 4th Quarter');
    }, 60_000);
});
