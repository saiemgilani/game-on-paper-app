import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test } from 'vitest';
import { setupLeaderNavigation, setupLeaderTable } from '../src/utils/sortableLeaders';

test.each(['cfb', 'nfl'] as const)('%s saved board ignores other leagues and recovers focus after a device-wide clear', async league => {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeadersPage.astro');
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const rows = JSON.parse(readFileSync(new URL('./fixtures/team-leaders.json', import.meta.url), 'utf8'))[league + '_all_time'];
    const path = (league === 'nfl' ? '/nfl' : '') + '/leaders/teams';
    const url = 'https://gameonpaper.com' + path;
    const html = await container.renderToString(Page, {
        props: { rows, metric: 'net_adj_epa', view: { kind: 'all-time' }, stamp: null },
        request: new Request(url), locals: { league, preview: true } as App.Locals,
    });
    const { window } = new JSDOM(html, { url });
    try {
        const root = window.document.querySelector<HTMLElement>('[data-flag="team-leaders"]')!;
        setupLeaderTable(root.querySelector<HTMLElement>('[data-sortable-leaders]')!);
        setupLeaderNavigation(root);
        const save = root.querySelector<HTMLButtonElement>('[data-save-board]')!;
        const remove = root.querySelector<HTMLButtonElement>('[data-remove-board]')!;
        const status = root.querySelector('[data-copy-status]')!;
        save.click();
        remove.focus();
        const key = 'gop:team-leaders:' + (league === 'nfl' ? '' : '/nfl') + '/leaders/teams';
        window.localStorage.setItem(key, '?season=2025&lsort=plays_def');
        window.dispatchEvent(new window.StorageEvent('storage', { key }));
        expect(window.document.activeElement).toBe(remove);
        expect(status.textContent).toBe('Board saved on this device');
        window.localStorage.clear();
        window.dispatchEvent(new window.StorageEvent('storage'));
        expect(remove.hidden).toBe(true);
        expect(window.document.activeElement).toBe(save);
        expect(status.textContent).toBe('');
    } finally {
        window.close();
    }
});
