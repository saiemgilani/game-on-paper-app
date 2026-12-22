// @vitest-environment jsdom
import { flushSync, mount, unmount } from 'svelte';
import { fromStore, writable } from 'svelte/store';
import { selectElement } from '../src/utils/selectElement';
import { expect, test } from 'vitest';
import ScheduleDropdown from '../src/components/schedule/ScheduleDropdown.svelte';

test('the same controls accept a new league and week, then reset the week on a season change', () => {
    const target = document.createElement('div');
    const route = writable({ league: 'cfb', season: 2025, week: 10, seasontype: 2 });
    const state = fromStore(route);
    const picker = mount(ScheduleDropdown, { target, props: {
        get league() { return state.current.league; },
        get season() { return state.current.season; },
        get week() { return state.current.week; },
        get seasontype() { return state.current.seasontype; },
        group: 80,
    } });
    const season = selectElement(target, '[aria-label="Season"]')!;
    const week = selectElement(target, '#weekSelect')!;
    try {
        expect(week.value).toBe('2;10');
        const group = selectElement(target, '[aria-label="Division or conference"]')!;
        expect(group.value).toBe('80');
        group.value = '5'; // Big Ten in both seasons
        flushSync(() => group.dispatchEvent(new Event('change', { bubbles: true })));
        season.value = '2024';
        flushSync(() => season.dispatchEvent(new Event('change', { bubbles: true })));
        expect(group.value).toBe('5');
        expect(week.value).toBe('-1;-1');
        flushSync(() => route.set({ league: 'nfl', season: 2024, week: 3, seasontype: 3 }));
        expect(season.value).toBe('2024');
        expect(week.value).toBe('3;3');
        expect([...week.options].find(option => option.value === '2;18')?.text).toContain('Week 18');
        expect(target.querySelector('[aria-label="Division or conference"]')).toBeNull();
        season.value = '2020';
        flushSync(() => season.dispatchEvent(new Event('change', { bubbles: true })));
        expect(week.value).toBe('-1;-1');
        expect([...week.options].some(option => option.value === '2;18')).toBe(false);
    } finally {
        void unmount(picker);
    }
});
