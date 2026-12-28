import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';
import { teamTimeline } from '../src/utils/teamEpa';
import Route from '../src/components/routes/TeamEpaRoute.astro';
import nfl from './fixtures/team-epa-nfl.json';

const from = '2025-08-01', to = '2026-02-28';
const overrides = 'admin_view=preview&flags=team-epa-timeline%3Aon';
const path = '/nfl/charts/team-epa';

async function render(adminAuthed: boolean, prefix: string, failed = false, boxes = nfl.boxes) {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const html = await container.renderToString(Route, {
        request: new Request(`https://gameonpaper.com${prefix}${path}?team=12&from=${from}&to=${to}&${overrides}&source=espn&unrelated=1`),
        props: { league: 'nfl', team: 12, from, to, error: failed ? 'Game data is unavailable.' : '',
            result: failed ? null : teamTimeline(nfl.schedule, boxes, 12, from, to) },
        locals: { league: 'nfl', adminAuthed, preview: true } as App.Locals,
    });
    return new JSDOM(html).window;
}

test.each([
    { admin: true, prefix: '' }, { admin: false, prefix: '' },
    { admin: true, prefix: '/preview' }, { admin: false, prefix: '/preview' },
])('EPA navigation keeps the surface and authenticated overrides ($prefix, admin $admin)', async ({ admin, prefix }) => {
    const window = await render(admin, prefix);
    const form = window.document.querySelector<HTMLFormElement>('main form')!;
    expect(form.getAttribute('action')).toBe(prefix + path);
    form.querySelector<HTMLInputElement>('#epa-from')!.value = '2024-12-01';
    expect(Object.fromEntries(new window.FormData(form))).toEqual({
        team: '12', from: '2024-12-01', to,
        ...(admin ? { admin_view: 'preview', flags: 'team-epa-timeline:on' } : {}),
    });
    const suffix = admin ? '?' + overrides : '';
    const games = window.document.querySelectorAll('main tbody a');
    expect(games).toHaveLength(17);
    expect(games[0].getAttribute('href')).toBe(prefix + '/nfl/game/401772714' + suffix);
    for (const href of ['/nfl/teams', '/nfl/team/12']) {
        expect([...window.document.links].map(a => a.getAttribute('href'))).toContain(prefix + href + suffix);
    }
    const error = await render(admin, prefix, true);
    expect(error.document.querySelector('main [role="alert"] a')?.getAttribute('href')).toBe(prefix + path + suffix);
});

test('the preview keeps excluded finals separate from counted games and explains missing data', async () => {
    const { document } = await render(true, '/preview', false, nfl.boxes.slice(1));
    const gap = document.querySelector('main details')!;
    expect(gap.querySelector('summary')?.textContent).toContain('16 of 17 finals included');
    expect(gap.textContent).toContain('Only one team box');
    const link = '/preview/nfl/game/401772714?' + overrides;
    expect(gap.querySelector('a')?.getAttribute('href')).toBe(link);
    expect(document.querySelectorAll('main tbody tr')).toHaveLength(16);
    expect([...document.querySelectorAll('main tbody a')].some(a => a.getAttribute('href') === link)).toBe(false);
});
