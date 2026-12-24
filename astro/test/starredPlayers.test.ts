// @vitest-environment jsdom
// Starred players ('bball-starred-players', ACC-2026-0509), the browser half: the stars, the list in localStorage and the
// "Starred only" filter, which adds up with the name filter's `hidden`.
import { beforeEach, describe, expect, test } from 'vitest';
import { cleanStars, initStarredPlayers, MAX_STARS, starsKey } from '../src/utils/starredPlayers';

const star = (id: number) => `<button data-star="${id}" data-star-league="nba" aria-pressed="false"><i class="bi bi-star"></i></button>`;
const table = () => { document.body.innerHTML = `<div id="starred-players"><button data-stars-only></button><span data-stars-note></span></div>
    <table><tbody>${[1, 2, 3].map((id) => `<tr id="r${id}"><td>${star(id)}</td></tr>`).join('')}</tbody></table>`; };
const init = () => initStarredPlayers(document, () => localStorage);
const button = (id: number) => document.querySelector<HTMLButtonElement>(`[data-star="${id}"]`)!;
const only = () => document.querySelector<HTMLButtonElement>('[data-stars-only]')!;
const note = () => document.querySelector('[data-stars-note]')!.textContent;
const showing = () => [1, 2, 3].filter((id) => !document.getElementById(`r${id}`)!.classList.contains('d-none'));
beforeEach(() => { localStorage.clear(); delete document.documentElement.dataset.stars; table(); });

describe('starring', () => {
    test('a star is saved, survives a reload and comes off again', () => {
        init();
        expect(document.documentElement.dataset.stars).toBe('on');
        button(2).click();
        expect(button(2).getAttribute('aria-pressed')).toBe('true');
        expect(button(2).querySelector('i')!.className).toBe('bi bi-star-fill');
        expect(JSON.parse(localStorage.getItem(starsKey('nba'))!)).toEqual(['2']);
        table(); init();
        expect(button(2).getAttribute('aria-pressed')).toBe('true');
        button(2).click();
        expect(JSON.parse(localStorage.getItem(starsKey('nba'))!)).toEqual([]);
    });
    test('another tab\'s star is kept', () => {
        init();
        localStorage.setItem(starsKey('nba'), '["3"]');
        button(1).click();
        expect(JSON.parse(localStorage.getItem(starsKey('nba'))!)).toEqual(['3', '1']);
        expect(button(3).getAttribute('aria-pressed')).toBe('true');
    });
    test('storage blocked: the star holds for the page; a second init binds nothing twice', () => {
        initStarredPlayers(document, () => { throw new Error('blocked'); });
        initStarredPlayers(document, () => { throw new Error('blocked'); });
        button(1).click();
        expect(button(1).getAttribute('aria-pressed')).toBe('true');
    });
    test('the player page: a labeled button and no table', () => {
        document.body.innerHTML = '<button data-star="7" data-star-league="nba"><i class="bi bi-star"></i><span data-star-text>Star player</span></button>';
        init();
        button(7).click();
        expect(button(7).textContent).toBe('Starred');
    });
    test('the stored list is cleaned: ids only, no repeats, the newest kept', () => {
        expect(cleanStars(['1', 1, 'x', null, '<b>', '2'])).toEqual(['1', '2']);
        expect(cleanStars('junk')).toEqual([]);
        const many = cleanStars(Array.from({ length: MAX_STARS + 5 }, (_, i) => i));
        expect([many.length, many.at(-1)]).toEqual([MAX_STARS, String(MAX_STARS + 4)]);
    });
});

describe('Starred only', () => {
    test('shows the starred rows, says why when there is none, and leaves the name filter\'s hidden alone', () => {
        init();
        only().click();
        expect([showing(), note()]).toEqual([[], 'Star a player to filter by.']);
        only().click();
        expect([showing(), note()]).toEqual([[1, 2, 3], '']);
        button(2).click();
        document.getElementById('r2')!.hidden = true;
        only().click();
        expect(showing()).toEqual([2]);
        expect(document.getElementById('r2')!.hidden).toBe(true);
    });
    test('stars from other tables only: says none are here', () => {
        localStorage.setItem(starsKey('nba'), '["99"]');
        init();
        only().click();
        expect(note()).toBe('None of your starred players are in this table.');
    });
});
