// @vitest-environment jsdom
import { beforeEach, expect, test } from 'vitest';
import { initGamePins } from '../src/utils/gamePins';

const key = 'gop:pins:cfb:2026';
const game = (href: string) => '<a class="game-banner" href="' + href + '">' +
    '<span class="gb-abbr"><span class="gb-rank">1</span>IU</span><span class="gb-mid">Final</span>' +
    '<span class="gb-abbr">BYU</span></a>';
const local = () => window.localStorage;
const links = () => document.querySelectorAll('li a');
const first = () => document.querySelector('input')!;
beforeEach(() => {
    local().clear();
    document.body.innerHTML = '<section class="invisible" data-flag="scoreboard-pins" data-league="cfb" data-season="2026">' +
        '<details open><summary>Pin games</summary><fieldset></fieldset><button disabled></button><span data-notice></span></details><ul></ul></section>' +
        '<div class="game-compact-list">' + game('/preview/game/401858528') + game('/game/401858528') +
        game('/nfl/game/401873094') + game('//example.org/game/123') + game('/game/401866418') + '</div>';
});

test('keeps one local link per game in slate order without moving cards', () => {
    const slate = document.querySelector('.game-compact-list')!;
    const before = slate.innerHTML;
    initGamePins(document, local);
    initGamePins(document, local);
    expect(document.querySelectorAll('input')).toHaveLength(2);
    document.querySelectorAll('input')[1].click();
    first().click();
    expect(Array.from(links(), a => a.getAttribute('href'))).toEqual(['/preview/game/401858528', '/game/401866418']);
    expect(links()[0].textContent).toBe('IU at BYU · Final');
    first().click();
    expect(links()).toHaveLength(1);
    expect(slate.innerHTML).toBe(before);
});

test('restores pins, keeps concurrent weeks and leaves other leagues and seasons alone', () => {
    local().setItem(key, '["401858528",false]');
    local().setItem('gop:pins:nfl:2026', '["401873094"]');
    local().setItem('gop:pins:cfb:2025', '["401677085"]');
    initGamePins(document, local);
    expect(first().checked).toBe(true);
    local().setItem(key, '["401858528","401677093"]');
    document.querySelector('button')!.click();
    expect(links()).toHaveLength(0);
    expect(local().getItem(key + ':401858528')).toBe('0');
    expect(local().getItem(key + ':401677093')).toBeNull();
    expect(local().getItem(key)).toContain('401677093');
    expect(local().getItem('gop:pins:nfl:2026')).toBe('["401873094"]');
    expect(local().getItem('gop:pins:cfb:2025')).toBe('["401677085"]');
});

test.each(['denied', 'malformed', 'full'])('falls back to the page when storage is %s', failure => {
    if (failure === 'malformed') local().setItem(key, '[');
    initGamePins(document, () => {
        if (failure === 'denied') throw new Error('denied');
        return { getItem: k => local().getItem(k), setItem: () => { throw new Error('full'); } };
    });
    first().click();
    expect(links()).toHaveLength(1);
    expect(document.querySelector('[data-notice]')!.textContent).toContain('until reload');
    first().click();
    expect(links()).toHaveLength(0);
});

test('a public page never reads pin storage', () => {
    document.querySelector('section')!.remove();
    let reads = 0;
    initGamePins(document, () => { reads++; return local(); });
    expect(reads).toBe(0);
});

test('a collapsed slate restores links without mounting checkboxes or duplicating controls', () => {
    const details = document.querySelector('details')!;
    details.open = false;
    local().setItem(key, '["401858528"]');
    initGamePins(document, local);
    expect(document.querySelector('section')!.classList.contains('invisible')).toBe(false);
    expect(links()).toHaveLength(1);
    expect(first()).toBeNull();
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    details.dispatchEvent(new Event('toggle'));
    expect(document.querySelectorAll('input')).toHaveLength(2);
    expect(first().checked).toBe(true);
});

test('different games do not compete for one key and another tab updates this view', () => {
    initGamePins(document, local);
    const other = key + ':401866418';
    local().setItem(other, '1');
    first().click(); // before the other tab's storage event is delivered
    expect(local().getItem(key + ':401858528')).toBe('1');
    expect(local().getItem(other)).toBe('1');
    window.dispatchEvent(new StorageEvent('storage', { key: other }));
    expect(links()).toHaveLength(2);
    local().setItem(other, '0');
    window.dispatchEvent(new StorageEvent('storage', { key: other }));
    expect(links()).toHaveLength(1);
    local().clear();
    window.dispatchEvent(new StorageEvent('storage'));
    expect(links()).toHaveLength(0);
});
