import { renderLocals } from './helpers/renderLocals';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';

// The phone rows ('scoreboard-compact') list the
// games in progress first, under one "Live now" header, then the rest in chronological kickoff slots; the pages here have
// no sort control ('slate-sorts' off, or a week page), slateSort.test.ts and nflProjectedScheduleSlate.test.ts have one. The fixture is
// the real bowl-week scoreboard captured while the Cure Bowl (401874410, TOL vs GASO) was in progress
// (fixtures/README.md); nothing in it is edited, so the live game is ESPN's own STATUS_IN_PROGRESS.
const EVENTS: any[] = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-postseason-20261223.json', import.meta.url), 'utf8')).content.sbData.events;
const LIVE = '401874410';
// the other five, by kickoff: three finals (12/15, 12/21, 12/22) and two scheduled (12/22 8:30 PM ET, 12/23)
const BY_KICKOFF = ['401874403', '401874407', '401874409', '401874411', '401874412'];

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(isScoreboard: boolean, flagOverrides: Record<string, boolean> = {}, games: any[] = EVENTS) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, seasontype: 3, week: 1, isScoreboard, games: structuredClone(games) },
        request: new Request('https://gameonpaper.com/'),
        locals: renderLocals({ flagOverrides: { 'scoreboard-compact': true, 'slate-sorts': false, ...flagOverrides } }),
    });
}
const phoneList = (html: string) => html.slice(html.indexOf('game-compact-list'), html.indexOf('class="row mb-3'));
const rowIds = (section: string) => [...section.matchAll(/href="[^"]*\/game\/(\d+)"/g)].map((m) => m[1]);
const slotLabels = (section: string) => [...section.matchAll(/class="gb-slot[^"]*"[^>]*>\s*([^<]+)</g)].map((m) => m[1].trim());

describe('phone rows without a sort control: games in progress first', () => {
    test('the fixture is what it says: one game in progress, the rest final or scheduled', () => {
        expect(EVENTS.filter((e) => e.status.type.name === 'STATUS_IN_PROGRESS').map((e) => e.id)).toEqual([LIVE]);
        expect([...EVENTS].sort((a, b) => Date.parse(a.date) - Date.parse(b.date)).map((e) => e.id).filter((id) => id !== LIVE)).toEqual(BY_KICKOFF);
    });

    for (const [page, isScoreboard] of [['scoreboard', true], ['week page', false]] as const) {
        test(`${page}: the live game is the first phone row, the rest keep kickoff order`, async () => {
            const html = await render(isScoreboard);
            expect(html).not.toContain('id="slate-sort"');
            const rows = phoneList(html);
            expect(rowIds(rows)).toEqual([LIVE, ...BY_KICKOFF]);
            const labels = slotLabels(rows);
            expect(labels[0]).toBe('Live now');
            // the later slots keep their dated kickoff headers, in order (the page spans several dates)
            expect(labels.slice(1)).toEqual([
                'Tue, 12/15 - 5:30 PM ET', 'Mon, 12/21 - 11:00 AM ET', 'Tue, 12/22 - 1:30 PM ET', 'Tue, 12/22 - 8:30 PM ET', 'Wed, 12/23 - 2:00 PM ET',
            ]);
            // the live header is a label, not a kickoff: no time for the localization script to rewrite
            expect(rows).toMatch(/<h6 class="gb-slot small text-muted mt-3 mb-1 ms-1"\s*>\s*Live now<\/h6>/);
            expect(rows.slice(0, rows.indexOf(`/game/${LIVE}`))).not.toContain('data-gb-utc');
        });
    }

    // the two scheduled games' status names (event and competition) edited to the other statuses the live-first sort
    // ranks first; it orders them in progress, then end of a period, then halftime
    test('a game at halftime or between quarters is under way too, after the one in progress, as on the grid', async () => {
        const games = structuredClone(EVENTS);
        const set = (id: string, name: string) => {
            const g = games.find((e) => e.id === id);
            g.status.type.name = name;
            g.competitions[0].status.type.name = name;
        };
        set('401874411', 'STATUS_HALFTIME');
        set('401874412', 'STATUS_END_PERIOD');
        const rows = phoneList(await render(true, {}, games));
        expect(rowIds(rows)).toEqual([LIVE, '401874412', '401874411', '401874403', '401874407', '401874409']);
        expect(slotLabels(rows)).toEqual(['Live now', 'Tue, 12/15 - 5:30 PM ET', 'Mon, 12/21 - 11:00 AM ET', 'Tue, 12/22 - 1:30 PM ET']);
    });

    test('a one-day slate keeps its undated kickoff headers when a game is live', async () => {
        const rows = phoneList(await render(true, {}, EVENTS.filter((e) => ['401874409', LIVE, '401874411'].includes(e.id))));
        expect(slotLabels(rows)).toEqual(['Live now', '1:30 PM ET', '8:30 PM ET']);
        expect(rows).not.toContain('data-gb-fmt="');
    });

    test('the rest share one date but the live game is on another: their headers keep the date', async () => {
        const rows = phoneList(await render(true, {}, EVENTS.filter((e) => ['401874403', LIVE].includes(e.id))));
        expect(slotLabels(rows)).toEqual(['Live now', 'Tue, 12/15 - 5:30 PM ET']);
        expect(rows).toContain('data-gb-fmt="datetime"');
    });

    test('the card grid keeps its live-first order', async () => {
        const html = await render(true);
        expect(rowIds(html.slice(html.indexOf('class="row mb-3')))[0]).toBe(LIVE);
    });
});
