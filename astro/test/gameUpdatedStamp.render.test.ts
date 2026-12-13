import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import { loadGzJson } from './helpers/tables';

// G4, 'game-updated-stamp': a live game's header says when /process built its data. Real, offline /process payloads
// (fixtures/README.md), turned live by their header status: CMU at OKST 2016, JAX at CLE 2026.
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
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    return container.renderToString(GameHeader, {
        props: { game },
        locals: { league, flagOverrides: on === undefined ? {} : { 'game-updated-stamp': on } } as any,
    });
}
const LINE = /<p[^>]*data-flag="game-updated-stamp"[^>]*>Updated <time datetime="([^"]+)" data-freshness[^>]*>([^<]+)<\/time><\/p>/g;

describe('game-updated-stamp: the live header says when its data was built', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] on, live: one line per header, the build time in UTC`, async () => {
            const html = await render(league, payload(league, true), true);
            const lines = [...html.matchAll(LINE)];
            expect(lines).toHaveLength(2); // the desktop and the phone header
            for (const [, iso, text] of lines) {
                expect(iso).toBe(BUILT);
                expect(text).toBe('Dec 12, 2026, 6:04 PM UTC');
            }
            expect(html).toContain('LIVE - 5:00 - 2nd Quarter');
        });
        test(`[${league}] public (the flag is on, owner 2026-12-12): every viewer of a live game gets the line`, async () => {
            expect([...(await render(league, payload(league, true))).matchAll(LINE)]).toHaveLength(2);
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
            expect(scripts(await render(league, payload(league, true), true))).toBe(scripts(html) + 1);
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
