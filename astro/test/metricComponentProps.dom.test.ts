// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import { expect, test } from 'vitest';
import Dropdown from '../src/components/dropdowns/TeamMetricDropdown.svelte';
import Graphic from '../src/components/nba/ShareGraphicBuilder.svelte';

test('one mounted team dropdown follows a change of league and category', async () => {
    const target = document.createElement('div');
    const board = fromStore(writable({ league: 'cfb', category: 'offensive', metric: 'adj_off_epa' }));
    const app = mount(Dropdown, { target, props: {
        season: 2025, onChangeValue: () => {},
        get league() { return board.current.league; },
        get category() { return board.current.category; },
        get metric() { return board.current.metric; },
    } });
    const options = (label: string) => Array.from(target.querySelectorAll<HTMLOptionElement>(`[aria-label="${label}"] option`), o => o.value);
    try {
        expect(options('Season')).not.toContain('2002');
        expect(options('Metric')).toContain('adj_off_epa');
        const categories = options('Category');
        flushSync(() => { board.current = { league: 'nfl', category: 'defensive', metric: 'adj_def_epa' }; });
        expect(options('Season')).toContain('2002');
        expect(options('Category')).not.toEqual(categories);
        expect(options('Metric')).toContain('adj_def_epa');
        expect(options('Metric')).not.toContain('adj_off_epa');
    } finally { await unmount(app); }
});

test('NBA 401909088 has one named preview image and no second canvas announcement', async () => {
    const target = document.createElement('div');
    const body = {
        away: { id: '2', abbr: 'BOS', name: 'Boston', score: 113, winner: false, color: '008348', logo: 'https://a.espncdn.com/i/teamlogos/nba/500/bos.png' },
        home: { id: '8', abbr: 'DET', name: 'Detroit', score: 121, winner: true, color: 'C8102E', logo: 'https://a.espncdn.com/i/teamlogos/nba/500/det.png' },
        detail: 'Final', date: '2026-10-20T23:00Z',
    };
    const templates = [{ id: 'final', label: 'Final', kind: 'final', body }];
    const app = mount(Graphic, { target, props: { templates, filename: '401909088' } });
    try {
        const images = target.querySelectorAll('[role="img"]');
        expect(images).toHaveLength(1);
        expect(images[0].getAttribute('aria-label')).toBe('Boston, 113, Detroit, 121, Final / Oct 20, 2026, @, gameonpaper.com');
        expect(images[0].querySelector('canvas')?.getAttribute('aria-hidden')).toBe('true');
    } finally { await unmount(app); }
});
