// @vitest-environment jsdom
// What a filtered section says on paper ('print-export' on game pages): utils/printFilters.ts.
import { beforeEach, expect, test } from 'vitest';
import { labelFilters } from '../src/utils/printFilters';

const select = (...options: string[]) => `<select>${options.map((o) => `<option${o.startsWith('*') ? ' selected' : ''}>${o.replace('*', '')}</option>`).join('')}</select>`;
const page = (row: string) => { document.body.innerHTML = `<div class="panel-body"><div class="d-flex flex-wrap">${row}</div><table></table></div>`; };
const notes = () => [...document.querySelectorAll('[data-print-filters]')].map((n) => n.textContent);

beforeEach(() => { document.body.innerHTML = ''; });

test('menus on their first option say nothing', () => {
    page(select('Game', '1st Half') + '<div role="group"><button aria-pressed="true">All</button><button aria-pressed="false">Non-garbage</button></div>');
    labelFilters(document);
    expect(notes()).toEqual([]);
});

test('a line under the row names each choice, and goes away after', () => {
    page(select('Both teams', '*KU') + select('All periods', '*1st half'));
    const undo = labelFilters(document);
    expect(notes()).toEqual(['Showing: KU, 1st half']);
    expect(document.querySelector('.flex-wrap')!.nextElementSibling!.hasAttribute('data-print-filters')).toBe(true);
    undo();
    expect(notes()).toEqual([]);
});

test('the non-garbage switch counts', () => {
    page(select('Game', '1st Half') + '<div role="group"><button aria-pressed="false">All</button><button aria-pressed="true">Non-garbage</button></div>');
    labelFilters(document);
    expect(notes()).toEqual(['Showing: Non-garbage']);
});

test('a switch that is on counts', () => {
    page(select('All events', 'Shots') + '<input type="checkbox" id="big" checked><label for="big"> Big swings </label><input type="checkbox" id="sc"><label for="sc">Scoring plays</label>');
    labelFilters(document);
    expect(notes()).toEqual(['Showing: Big swings']);
});

test('a ticked box in a row with no menu counts; an unticked one says nothing', () => {
    const row = (on: string) => `<div role="group"><button aria-pressed="false">2-man</button><button aria-pressed="true">5-man</button></div><label><input type="checkbox"${on}> 3+ min and 5+ <abbr>off. poss</abbr></label>`;
    page(row(' checked'));
    labelFilters(document);
    expect(notes()).toEqual(['Showing: 3+ min and 5+ off. poss']);
    page(row(''));
    labelFilters(document);
    expect(notes()).toEqual([]);
});

test('"With" / "Without" goes with its player, and says nothing without one', () => {
    page(`<span>${select('With', '*Without')}${select('anyone on the floor', '*A. Player')}</span>`);
    labelFilters(document);
    expect(notes()).toEqual(['Showing: Without A. Player']);
    page(`<span>${select('With', '*Without')}${select('anyone on the floor', 'A. Player')}</span>`);
    labelFilters(document);
    expect(notes()).toEqual([]);
});

test('menus outside a panel, or in a pop-out, are left alone', () => {
    document.body.innerHTML = `<div class="flex-wrap">${select('Live', '*Preview')}</div><div class="panel-body"><dialog><div class="flex-wrap">${select('a', '*b')}</div></dialog></div>`;
    labelFilters(document);
    expect(notes()).toEqual([]);
});

test('an order is not a cut', () => {
    const sort = '<select data-drive-choice="sort"><option>Game order</option><option selected>EPA/play</option></select>';
    page(select('Both teams', '*KU') + sort);
    labelFilters(document);
    expect(notes()).toEqual(['Showing: KU. Sorted by: EPA/play']);
    page(select('Both teams', 'KU') + sort);
    labelFilters(document);
    expect(notes()).toEqual(['Sorted by: EPA/play']);
});

test('a switch with no menus beside it: a period of the shot chart, not a change of view', () => {
    const group = (...b: string[]) => `<div class="btn-group flex-wrap" role="group">${b.map((x) => `<button aria-pressed="${x.startsWith('*')}">${x.replace('*', '')}</button>`).join('')}</div>`;
    document.body.innerHTML = `<div class="panel-body">${group('All', 'Q1', '*Q2')}<svg></svg>${group('*All', 'Q1')}${group('Share', '*FG%')}</div>`;
    labelFilters(document);
    expect(notes()).toEqual(['Showing: Q2']);
    expect(document.querySelector('svg')!.previousElementSibling!.textContent).toBe('Showing: Q2');
});

test('one line for a row of menus that is itself a group, inside a wider row', () => {
    document.body.innerHTML = `<div class="panel-body"><div class="flex-wrap"><div class="flex-wrap" role="group">${select('Both teams', '*KU')}<button>Reset</button></div></div></div>`;
    labelFilters(document);
    expect(notes()).toEqual(['Showing: KU']);
});

test('print only the active layout even when controls share one wrapper', () => {
    page(select('Team', '*KU') + '<span hidden>' + select('Period', '*Q3') + '</span><dialog>' +
        select('Game', '*First') + '</dialog><input type="checkbox" checked aria-label="Starters"><input type="checkbox" checked>');
    labelFilters(document);
    expect(notes()).toEqual(['Showing: KU, Starters']);
});

test('nested rows identify each filter once', () => {
    page(select('Team', '*KU') + '<div class="flex-wrap">' + select('Period', '*Q3') + '</div>');
    labelFilters(document);
    expect(notes()).toEqual(['Showing: Q3', 'Showing: KU']);
});
