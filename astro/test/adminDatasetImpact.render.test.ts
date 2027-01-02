import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import Page from '../src/pages/admin/dataset-impact.astro';
import Lifecycle from '../src/pages/admin/flag-lifecycle.astro';
import Admin from '../src/pages/admin/index.astro';
import { renderLocals } from './helpers/renderLocals';
import { selectElement } from '../src/utils/selectElement';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

const owner = { user: 'owner', role: 'owner', name: 'Owner' } as const;
const allowed = { adminAuthed: true, adminUser: owner, preview: true };
const disabled = { ...allowed, flagOverrides: { 'admin-dataset-impact': false } };
const reviewer = { ...allowed, adminUser: { ...owner, role: 'reviewer' as const } };
const path = '/admin/dataset-impact?admin_view=preview';
let container: AstroContainer;

beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
});

const render = (locals: Partial<App.Locals>, query = '') => container.renderToResponse(Page, {
    request: new Request('https://gameonpaper.com' + path + query), locals: renderLocals(locals),
});

async function results(query: string) {
    const response = await render(allowed, query);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex');
    return new JSDOM(await response.text()).window.document.querySelector('main[data-flag="admin-dataset-impact"]')!;
}

test('dataset impact rejects shared logins, service accounts, reviewers and non-preview requests', async () => {
    for (const locals of [{}, { ...allowed, adminAuthed: false }, { ...allowed, adminUser: undefined },
        { ...allowed, adminUser: { ...owner, role: 'service' as const } }, reviewer, disabled, { ...allowed, preview: false }]) {
        const denied = await render(locals, '&q=shot_quality_season');
        expect(denied.status).toBe(404);
        expect(denied.headers.get('cache-control')).toContain('no-store');
        expect(await denied.text()).toBe('Not found');
    }
});

test('dashboard and lifecycle advertise the page only to a preview owner with the feature enabled', async () => {
    for (const [page, slug] of [[Admin, '/admin'], [Lifecycle, '/admin/flag-lifecycle']] as const) {
        for (const locals of [allowed, disabled, reviewer]) {
            const html = await container.renderToString(page, {
                request: new Request('https://gameonpaper.com' + slug + '?admin_view=preview'), locals: renderLocals(locals),
            });
            expect(html.includes('href="' + path + '"')).toBe(locals === allowed);
        }
    }
});

test('a real WBB table leads to the preview evidence and distinguishes sibling-league samples', async () => {
    const main = await results('&q=shot_quality_season&league=wbb&type=table');
    expect(main.querySelector('form')?.getAttribute('method')).toBe('get');
    expect(main.querySelector('input[name=admin_view]')?.getAttribute('value')).toBe('preview');
    expect(main.querySelector('input[name=q]')?.getAttribute('value')).toBe('shot_quality_season');
    expect(selectElement(main, 'select[name=league]')?.value).toBe('wbb');
    expect(selectElement(main, 'select[name=type]')?.value).toBe('table');
    expect(main.textContent).toContain('may include other leagues');
    expect(main.querySelectorAll(':scope > details')).toHaveLength(1);
    const row = main.querySelector('details');
    expect(row?.querySelector('summary')?.textContent).toContain('wbb/shot_quality_season');
    expect(row?.textContent).toContain('ncaa_wbb_shots');
    expect(row?.querySelector('a[href="/admin/flags/bball-poe?admin_view=preview"]')?.textContent).toBe('bball-poe');
    expect(row?.textContent).toContain('/nba/game/401811022');
    expect(row?.querySelector('a[href^="/nba/"]')).toBeNull();
});

test('pagination keeps scope and Reset clears a failed search without reflecting markup', async () => {
    const first = await results('&league=cfb&type=table');
    const next = new URL(first.querySelector('nav a')!.getAttribute('href')!, 'https://gameonpaper.com' + path);
    expect(Object.fromEntries(next.searchParams)).toMatchObject({ admin_view: 'preview', page: '2', league: 'cfb', type: 'table' });
    const second = await results('&league=cfb&type=table&page=2');
    expect(second.querySelector('nav a')?.textContent).toBe('Previous');
    expect(second.querySelector('summary')?.textContent).not.toBe(first.querySelector('summary')?.textContent);
    const empty = await results('&q=' + encodeURIComponent('"><img src=x>'));
    expect(empty.querySelector('img, details, nav')).toBeNull();
    expect(empty.querySelector('[role=status]')?.textContent).toContain('No matches');
    expect(empty.querySelector('form a')?.getAttribute('href')).toBe(path);
});

test('owner sees game page, build and separate missing receipts', async () => {
    const main = await results('&q=nfl.game_story_summary&type=table');
    expect(main.textContent).toContain('/nfl/game/{id}');
    expect(main.textContent).toContain('Public route');
    expect(main.textContent).toContain('nfl game_story');
    for (const stage of ['asset', 'database', 'API', 'cache']) expect(main.textContent).toContain(stage + ' · Unknown');
});
