import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { expect, test, vi } from 'vitest';
import { jumpToGameSection } from '../src/utils/gameSection';
import { selectElement } from '../src/utils/selectElement';

function setup() {
    const html = readFileSync(new URL('./nba/__byte_identity__/game-processor.html', import.meta.url), 'utf8');
    const doc = new JSDOM(html).window.document;
    const picker = selectElement(doc, '#game-section-picker')!;
    const browser = { matchMedia: vi.fn(), location: { ...doc.location, assign: vi.fn() } };
    return { doc, picker, browser };
}

test('phone jumps move focus, respect motion preferences and allow repeat visits', () => {
    const { doc, picker, browser } = setup();
    expect(picker.getAttribute('aria-label')).toBe('Jump to game section');
    const target = doc.getElementById('shots')!;
    target.scrollIntoView = vi.fn();
    for (const matches of [true, false]) {
        browser.matchMedia.mockReturnValue({ matches });
        picker.focus();
        picker.value = '#shots';
        jumpToGameSection(picker, browser);
        expect(picker.selectedIndex).toBe(0);
        expect(doc.activeElement).toBe(target);
        expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: matches ? 'instant' : 'smooth' });
        picker.focus();
        expect(target.hasAttribute('tabindex')).toBe(false);
    }
});

test('football destinations use same-tab history and malformed targets stay put', () => {
    const { doc, picker, browser } = setup();
    for (const href of ['/game/matchup?season=2026', 'https://www.espn.com/nfl/game/_/gameId/401729745',
        '#gone', '//elsewhere.invalid', '/\\elsewhere.invalid', 'https://elsewhere.invalid/']) {
        const option = doc.createElement('option');
        option.value = href;
        picker.add(option);
        picker.value = href;
        jumpToGameSection(picker, browser);
        expect(picker.selectedIndex).toBe(0);
    }
    expect(browser.location.assign.mock.calls).toEqual([['/game/matchup?season=2026'], ['https://www.espn.com/nfl/game/_/gameId/401729745']]);
});
