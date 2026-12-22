// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import { expect, test, vi } from 'vitest';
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

test.each(['', '&admin_view=preview&flags=cfb-luck%3Aon'])('team selection keeps only the supplied overrides (%s)', async keepSearch => {
    const target = document.createElement('div');
    const app = mount(Dropdown, { target, props: {
        season: 2025, league: 'cfb', category: 'luck', metric: 'luck_fumble_rec_pct_off', onChangeValue: null,
        flaggedCategories: ['luck'], keepSearch, filter: {
            conferences: [{ name: 'SEC', slug: 'sec' }, { name: 'Big Ten', slug: 'big-ten' }], conference: 'sec', tier: '',
            tierLabels: { p4: 'Power 4', g6: 'Group of 6' },
        },
    } });
    const location = { pathname: '/preview/year/2025/teams/luck', href: '' };
    const choose = (label: string, value: string) => {
        const select = [...target.querySelectorAll('select')].find(el => el.getAttribute('aria-label') === label)!;
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        return location.href;
    };
    try {
        vi.stubGlobal('window', { location });
        const board = location.pathname + '?sort=';
        expect(choose('Metric', 'luck_opp_fg_pct_def')).toBe(board + 'luck_opp_fg_pct_def&conference=sec' + keepSearch);
        expect(choose('Conference or Power / Group', 'conference:big-ten')).toBe(board + 'luck_fumble_rec_pct_off&conference=big-ten' + keepSearch);
        expect(choose('Conference or Power / Group', 'tier:p4')).toBe(board + 'luck_fumble_rec_pct_off&tier=p4' + keepSearch);
        expect(choose('Conference or Power / Group', '')).toBe(board + 'luck_fumble_rec_pct_off' + keepSearch);
    } finally {
        vi.unstubAllGlobals();
        await unmount(app);
    }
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
