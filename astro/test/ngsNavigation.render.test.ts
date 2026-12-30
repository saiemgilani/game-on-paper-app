import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, expect, test, vi } from 'vitest';
import { renderLocals } from './helpers/renderLocals';
import type { NgsBoard } from '../src/utils/ngs';
import Page from '../src/pages/nfl/year/[year]/ngs/[board].astro';

// Only week 3 receiving is captured. All other boards use the season rows.
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-ngs-2025.json', import.meta.url)).toString());
let weeks = [1, 2, 3];
vi.mock('../src/resources/ngs', () => ({
    retrieveNgsRows: async (board: NgsBoard, _season: number, week: number | null) => week === 3 ? fx.receiving_week3 : fx[board.slug],
    retrieveNgsTeams: async () => new Map(fx.team_info.map((t: { nflverse_team_id: number; abbreviation: string; team_id: number }) =>
        [t.nflverse_team_id, { abbr: t.abbreviation, espnId: String(t.team_id) }])),
    retrieveNgsWeeks: async () => weeks,
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

async function render(query: string, adminAuthed = false, board = 'receiving') {
    const path = '/preview/nfl/year/2025/ngs/' + board;
    const res = await container.renderToResponse(Page, {
        params: { year: '2025', board },
        request: new Request('https://gameonpaper.com' + path + '?' + query),
        locals: renderLocals({ preview: true, adminAuthed, flagOverrides: { 'nfl-ngs': true } }),
    });
    return { html: (await res.text()).split('data-flag="nfl-ngs"')[1].replaceAll('&amp;', '&'), cache: res.headers.get('Cache-Control') };
}

test('a published week missing from a lagging index retains ranks and a way back to the season without caching', async () => {
    try {
        for (weeks of [[], [1, 2]]) {
            const { html, cache } = await render('week=3&sort=targets');
            expect(cache).toBe('no-store');
            expect(html.match(/>Season<\/a>/g)).toHaveLength(1);
            expect(html).toContain('<strong>3</strong>');
            expect(html.match(/href="[^"]*\/nfl\/players\/00-/g)).toHaveLength(69);
            if (weeks.length) expect(html).toContain('week=2&sort=targets');
        }
    } finally {
        weeks = [1, 2, 3];
    }
});

test('season switches keep the chosen metric without reinterpreting a week in another schedule', async () => {
    const { html } = await render('week=3&sort=targets');
    expect(html).toContain('/nfl/year/2020/ngs/receiving?sort=targets">2020</a>');
    expect(html).toContain('/nfl/year/2021/ngs/receiving?sort=targets">2021</a>');
    expect((await render('week=3&sort=unknown')).html).not.toContain('sort=unknown');
});

test('preview navigation retains only authenticated review parameters and does not carry a receiving sort to passing', async () => {
    const query = 'week=3&sort=targets&admin_view=preview&flags=nfl-ngs%3Aon&other=ignore';
    const { html } = await render(query, true);
    const suffix = '&admin_view=preview&flags=nfl-ngs%3Aon';
    expect(html).toContain('/preview/nfl/year/2025/ngs/passing?week=3' + suffix + '">Passing</a>');
    expect(html).toContain('/preview/nfl/year/2025/ngs/receiving?sort=targets' + suffix + '">Season</a>');
    expect(html).toContain('/preview/nfl/year/2025/ngs/receiving?week=3&sort=receptions' + suffix + '"');
    expect(html).toMatch(/href="\/preview\/nfl\/players\/00-\d+\?season=2025&admin_view=preview&flags=nfl-ngs%3Aon"/);
    expect(html).toMatch(/href="\/preview\/nfl\/year\/2025\/team\/\d+\?admin_view=preview&flags=nfl-ngs%3Aon"/);
    expect(html).not.toContain('other=ignore');
    const guest = (await render(query)).html;
    expect(guest).toContain('/preview/nfl/year/2025/ngs/passing?week=3">Passing</a>');
    expect(guest).not.toMatch(/\/ngs\/\w+\?[^"]*(admin_view=|flags=)/);
});

test('the table can scroll with the keyboard and announces the one sorted column in the right direction', async () => {
    for (const [board, sort, dir] of [['rushing', 'efficiency', 'ascending'], ['receiving', 'targets', 'descending']]) {
        const { html } = await render('sort=' + sort, false, board);
        expect(html).toMatch(/<div class="table-responsive" tabindex="0" role="region" aria-label="2025 NFL Next Gen Stats:/);
        expect(html.match(/aria-sort="/g)).toHaveLength(1);
        expect(html).toContain('aria-sort="' + dir + '"');
    }
});
