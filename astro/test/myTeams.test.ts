// @vitest-environment jsdom
/**
 * 'gop-plus': the browser half of "My teams" (utils/myTeams.ts, components/schedule/MyTeamsFilter.astro). The filter
 * hides games without a starred team; the list is localStorage first and syncs with /plus/api/teams only for a
 * browser that opened /plus signed in.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { applyMyTeams, cleanIds, gamesOnPage, initMyTeams, listKey, mountSheet, pendingKey, PLUS_HINT_KEY, syncedKey, teamsOnPage, viewKey } from '../src/utils/myTeams';

type Team = [id: string, abbr: string, location: string];
// The page as the scoreboard renders it, cut down: nothing on a game names its teams but its logos' team-logo-<id>.
// A phone row (GameCompactRow): logo, then .gb-abbr with the rank ahead and the possession dot after.
const row = (id: string, a: Team, b: Team) => `<a class="game-banner border" id="${id}">
    <span class="gb-side"><span class="gb-logo"><img class="team-logo-${a[0]}" src="/logos/${a[0]}.png" alt=""></span><span class="gb-abbr fw-bold"><span class="gb-rank text-muted">#4</span> ${a[1]}<span class="gb-ball ms-1"><span class="visually-hidden">${a[1]} has the ball</span></span></span></span>
    <span class="gb-pts">21</span><span class="gb-mid">Final</span><span class="gb-pts">14</span>
    <span class="gb-side gb-side-home"><span class="gb-abbr">${b[1]}</span><span class="gb-logo"><img class="team-logo-${b[0]}" src="/logos/${b[0]}.png" alt=""></span></span></a>`;
// A desktop card (GameThumb > TeamRow): logo, then the name in .h4; with full names, the location from md up
const team = ([tid, abbr, loc]: Team) => `<div class="m-0 d-flex"><div class="d-flex me-auto">
    <img class="float-start align-self-center me-2 team-logo-${tid}" src="/logos/${tid}.png" alt="">
    <div class="d-flex flex-column me-3"><div class="d-flex align-items-center"><span class="small text-muted me-1">#4</span>${loc
        ? `<span class="align-self-center h4 mb-0 d-flex"><span class="team-row-name"><span class="d-none d-md-inline" title="${loc}">${loc}</span><span class="d-md-none">${abbr}</span></span><span class="ms-1 text-primary">&#8226;</span></span>`
        : `<span class="align-self-center h4 mb-0"><strong>${abbr}</strong> <span class="ms-1 text-primary">&#8226;</span></span>`}</div>
    <p class="small">(9-2)</p></div></div><span class="align-self-center h4"><strong>21</strong></span></div>`;
const card = (id: string, a: Team, b: Team, cls = '') => `<div class="col-xl-3 col-lg-6${cls}" id="${id}"><div class="row border"><div class="col p-3">${team(a)}${team(b)}<a class="btn btn-sm" href="/game/1">Stats</a></div></div></div>`;
const TTU: Team = ['1', 'TTU', ''];
const UTAH: Team = ['2', 'UTAH', 'Utah'];
const ODD: Team = ['3', 'WSU&lt;b&gt;x', 'Somewhere'];
const TBD: Team = ['4', 'TBD', ''];

const page = () => {
    document.head.innerHTML = '';
    document.body.innerHTML = `<div class="container">
        <div id="my-teams" data-league="cfb" style="visibility: hidden">
            <button data-my-teams-view="all"></button><button data-my-teams-view="mine"></button>
            <button data-my-teams-edit aria-haspopup="dialog"></button><span data-my-teams-note></span>
        </div>
        <div class="game-compact-list"><h6 class="gb-slot" id="s1"></h6>${row('r1', TTU, UTAH)}<h6 class="gb-slot" id="s2"></h6>${row('r2', ODD, TBD)}</div>
        <div class="row mb-3">${card('g1', TTU, UTAH)}${card('g2', ODD, TBD, ' d-flex flex-column')}</div>
        <div class="row mb-3"><div class="col-12"><p>Because there are active games, this page auto-refreshes.</p></div></div>
        </div>`;
};
const byId = (id: string) => document.getElementById(id)!;
const flush = () => new Promise((r) => setTimeout(r, 0));
const sheetOf = () => document.getElementById('my-teams-sheet') as HTMLDialogElement;
const open = () => (document.querySelector('[data-my-teams-edit]') as HTMLButtonElement).click();

// jsdom has no HTMLDialogElement.showModal
beforeEach(() => { localStorage.clear(); page(); (HTMLDialogElement.prototype as any).showModal = function () { /* opened */ }; });

describe('the page, read in the browser', () => {
    test('every game (card and phone row) with its teams, from the logos alone', () => {
        const games = gamesOnPage(document);
        expect([...games.keys()].map((g) => g.id)).toEqual(['r1', 'r2', 'g1', 'g2']);
        expect([...games.values()]).toEqual([['1', '2'], ['3', '4'], ['1', '2'], ['3', '4']]);
    });

    test('one entry per real team, sorted, with the abbreviation a phone shows and the logo the page loaded', () => {
        expect(teamsOnPage(document)).toEqual([
            { id: '1', abbr: 'TTU', logo: '/logos/1.png' },
            { id: '2', abbr: 'UTAH', logo: '/logos/2.png' },
            { id: '3', abbr: 'WSU<b>x', logo: '/logos/3.png' },  // the TBD placeholder is left out
        ]);
        // the cards alone (no phone rows): the same names, without the rank, the dot or the md+ location
        document.querySelector('.game-compact-list')!.remove();
        expect(teamsOnPage(document).map((t) => t.abbr)).toEqual(['TTU', 'UTAH', 'WSU<b>x']);
    });
});

describe('the filter', () => {
    test('hides games without a starred team, and empty kickoff headers; off, everything shows', () => {
        expect(applyMyTeams(document, new Set(['1']), true)).toBe(2);
        // the rows that are not games (the auto-refresh note) are never touched
        expect(document.querySelector<HTMLElement>('.col-12')!.hidden).toBe(false);
        expect([byId('g1').hidden, byId('g2').hidden, byId('r1').hidden, byId('r2').hidden]).toEqual([false, true, false, true]);
        expect([byId('s1').hidden, byId('s2').hidden]).toEqual([false, true]);
        // a column with .d-flex (display:flex !important) would ignore `hidden`; the inline important rule does not
        expect(byId('g2').style.getPropertyValue('display')).toBe('none');
        expect(byId('g2').style.getPropertyPriority('display')).toBe('important');
        expect(byId('g1').style.getPropertyValue('display')).toBe('');
        expect(applyMyTeams(document, new Set(['1']), false)).toBe(4);
        expect(byId('s2').hidden).toBe(false);
        expect(byId('g2').style.getPropertyValue('display')).toBe('');
        expect(cleanIds(['1', 1, 'x', '1', null, '-2'])).toEqual(['1']);
    });

    test('init: the stored list and view apply, and the bar shows; an anonymous browser never calls the API', async () => {
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        localStorage.setItem(viewKey('cfb'), 'mine');
        const calls: string[] = [];
        initMyTeams(document, () => localStorage, async (u) => { calls.push(u); return new Response('{}'); });
        await flush();
        expect(byId('my-teams').style.visibility).toBe('');
        expect([byId('g1').hidden, byId('g2').hidden]).toEqual([true, false]);
        expect(calls).toEqual([]);
    });

    test('searching a long slate never submits the dialog or drops a hidden star', () => {
        initMyTeams(document, () => localStorage, async () => new Response('{}'));
        open();
        const sheet = sheetOf();
        sheet.open = true; // the local showModal stub does not set the open attribute
        const field = sheet.querySelector<HTMLInputElement>('input[type="search"]')!;
        const filter = (term: string) => { field.focus(); field.value = term; field.dispatchEvent(new Event('input')); };
        const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
        const ttu = sheet.querySelector<HTMLInputElement>('[data-my-team][value="1"]')!;
        filter('ttu');
        expect(press('Enter')).toBe(false);
        expect(document.activeElement).toBe(ttu);
        ttu.click();
        press('ArrowUp');
        expect(document.activeElement).toBe(field);
        filter('zzz');
        expect(press('Enter')).toBe(false);
        expect(sheet.querySelector('[role=status]')!.textContent).toContain('No matching');
        expect(press('Escape')).toBe(false);
        expect(field.value).toBe('');
        filter('Utah');
        expect(ttu.parentElement!.hidden).toBe(true);
        expect(sheet.querySelector('[role=status]')!.textContent).toBe('1 of 3 teams');
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['1']);
        open();
        expect(field.value).toBe('');
        expect(ttu.checked).toBe(true);
        expect(ttu.parentElement!.hidden).toBe(false);
    });

    test('init builds the dialog after the bar (no team list yet), with its styles, once', () => {
        expect(sheetOf()).toBeNull();
        initMyTeams(document, () => localStorage, async () => new Response('{}'));
        const sheet = sheetOf();
        expect(sheet.previousElementSibling).toBe(byId('my-teams'));
        expect(byId('my-teams').querySelector('[data-my-teams-edit]')!.getAttribute('aria-controls')).toBe('my-teams-sheet');
        expect(sheet.querySelector('button[value="save"]')).not.toBeNull();
        // the sheet's markup, built element by element: a labelled modal form whose buttons close it with a value
        expect(document.getElementById(sheet.getAttribute('aria-labelledby')!)!.textContent).toBe('My teams');
        expect(sheet.querySelector('form')!.getAttribute('method')).toBe('dialog');
        expect([...sheet.querySelectorAll('button[type="submit"]')].map((b) => [b.getAttribute('value'), b.textContent, b.getAttribute('aria-label')]))
            .toEqual([['cancel', '', 'Close'], ['cancel', 'Cancel', null], ['save', 'Save', null]]);
        expect(sheet.querySelector('.modal-body [data-my-teams-grid]')).not.toBeNull();
        expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(0);
        expect(document.head.querySelectorAll('style')).toHaveLength(1);
        expect(document.head.textContent).toContain('#my-teams-sheet .my-teams-grid');
    });

    test('no <dialog> support: no Choose teams button and no sheet; the filter still works', () => {
        delete (HTMLDialogElement.prototype as any).showModal;
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        localStorage.setItem(viewKey('cfb'), 'mine');
        initMyTeams(document, () => localStorage, async () => new Response('{}'));
        expect(document.querySelector('[data-my-teams-edit]')).toBeNull();
        expect(sheetOf()).toBeNull();
        expect(document.querySelectorAll('style')).toHaveLength(0);  // no orphaned sheet styles either
        expect([byId('g1').hidden, byId('g2').hidden]).toEqual([true, false]);
    });

    test('the sheet is built once: a second mount reuses it and adds no second style', () => {
        const first = mountSheet(document, byId('my-teams'));
        expect(mountSheet(document, byId('my-teams'))).toBe(first);
        expect(document.querySelectorAll('#my-teams-sheet')).toHaveLength(1);
        expect(document.querySelectorAll('style')).toHaveLength(1);
    });

    test('init twice (the script evaluated twice): one sheet, one style, one set of listeners, so one save and one PUT', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(syncedKey('cfb'), String(Date.now()));  // no account read: only the save's PUT counts
        const puts: unknown[] = [];
        const fetchFn = async (_u: string, init?: RequestInit) => {
            if (init?.method === 'PUT') puts.push(JSON.parse(String(init.body)));
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: [] }, set: ['cfb'] });
        };
        initMyTeams(document, () => localStorage, fetchFn);
        initMyTeams(document, () => localStorage, fetchFn);
        expect(document.querySelectorAll('#my-teams-sheet')).toHaveLength(1);
        expect(document.querySelectorAll('style')).toHaveLength(1);
        const sheet = sheetOf();
        let opens = 0;
        (sheet as any).showModal = () => { opens++; };
        open();
        expect(opens).toBe(1);
        (sheet.querySelector('[data-my-team][value="1"]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        await flush(); await flush();
        expect(puts).toEqual([{ cfb: ['1'] }]);
    });

    test('a team-logo-0 placeholder (whatever its label) is never offered, so never saved', () => {
        byId('g2').insertAdjacentHTML('afterend', card('g3', ['0', 'TBA', ''], TTU));
        expect(teamsOnPage(document).map((t) => t.id)).toEqual(['1', '2', '3']);
        initMyTeams(document, () => localStorage, async () => new Response('{}'));
        open();
        const sheet = sheetOf();
        sheet.querySelectorAll<HTMLInputElement>('[data-my-team]').forEach((b) => { b.checked = true; });
        expect(sheet.querySelector('[data-my-team][value="0"]')).toBeNull();
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['1', '2', '3']);
    });

    test('a team logo outside a game (card or phone row) is not listed', () => {
        document.body.insertAdjacentHTML('afterbegin', `<header>${team(['77', 'NOPE', ''])}</header>`);
        expect(teamsOnPage(document).map((t) => t.id)).toEqual(['1', '2', '3']);
        expect([...gamesOnPage(document).values()].flat()).not.toContain('77');
    });

    test('storage off: the bar still works for this page', () => {
        initMyTeams(document, () => { throw new Error('SecurityError'); }, async () => new Response('{}'));
        expect(byId('my-teams').style.visibility).toBe('');
        expect(byId('g1').hidden).toBe(false);
    });
});

describe('the Plus sync', () => {
    test("the account's list wins once it has one", async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        initMyTeams(document, () => localStorage, async () => Response.json({ ok: true, teams: { cfb: ['1'], nfl: [] }, set: ['cfb'] }));
        await flush(); await flush();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['1']);
    });

    test('an empty account starts from the local list (one PUT, both leagues kept)', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        const puts: unknown[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return Response.json({ ok: true, teams: { cfb: ['3'], nfl: ['12'] }, set: ['cfb', 'nfl'] }); }
            return Response.json({ ok: true, teams: { cfb: [], nfl: ['12'] }, set: ['nfl'] });
        });
        await flush(); await flush(); await flush();
        expect(puts).toEqual([{ cfb: ['3'] }]);  // this league only: the NFL list is never re-sent from a stale copy
    });

    test('a list cleared on another device stays cleared (the league was saved, empty)', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        const methods: string[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            methods.push(init?.method ?? 'GET');
            return Response.json({ ok: true, teams: { cfb: [], nfl: [] }, set: ['cfb'] });
        });
        await flush(); await flush();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual([]);
        expect(methods).toEqual(['GET']);  // no push of the stale local list
        expect(localStorage.getItem(syncedKey('cfb'))).not.toBeNull();
        expect(localStorage.getItem(syncedKey('nfl'))).toBeNull();  // per league
    });

    test('a 401 (signed out, lapsed) drops the hint and keeps the local list', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['3']));
        initMyTeams(document, () => localStorage, async () => new Response('{}', { status: 401 }));
        await flush(); await flush();
        expect(localStorage.getItem(PLUS_HINT_KEY)).toBeNull();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['3']);
    });

    test('the minute auto-refresh does not re-read the account; a save still reaches it', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(syncedKey('cfb'), String(Date.now()));
        const calls: string[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            calls.push(init?.method ?? 'GET');
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: ['12'] }, set: ['cfb', 'nfl'] });
        });
        const sheet = sheetOf();
        await flush();
        expect(calls).toEqual([]);  // synced a moment ago: no read
        // the checkboxes exist only once the dialog opens, built from the page's logos; text never becomes markup
        expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(0);
        open();
        const boxes = sheet.querySelectorAll<HTMLInputElement>('[data-my-team]');
        expect([...boxes].map((b) => b.value)).toEqual(['1', '2', '3']);
        expect(boxes[0].checked).toBe(false);  // nothing starred locally, and the throttled init read no account
        // each label reuses the page's logo: its src (already loaded) and its team-logo-<id> class (the dark-mode swap)
        expect([...sheet.querySelectorAll('img')].map((i) => [i.className, i.getAttribute('src')])).toEqual([
            ['team-logo-1', '/logos/1.png'], ['team-logo-2', '/logos/2.png'], ['team-logo-3', '/logos/3.png']]);
        expect(sheet.querySelector('b')).toBeNull();
        expect(sheet.textContent).toContain('WSU<b>x');
        open();
        expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(3);  // built once
        (sheet.querySelector('[data-my-team]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        await flush(); await flush(); await flush();
        expect(calls).toEqual(['PUT']);  // a save writes this league only, so it needs no fresh read first
    });

    test('a save the account never confirmed (offline, a 503) wins over the account on the next load', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['2']));
        localStorage.setItem(pendingKey('cfb'), '1');
        const puts: unknown[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return Response.json({ ok: true, teams: { cfb: ['2'], nfl: [] }, set: ['cfb'] }); }
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: [] }, set: ['cfb'] });
        });
        await flush(); await flush(); await flush();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['2']);
        expect(puts).toEqual([{ cfb: ['2'] }]);
        expect(localStorage.getItem(pendingKey('cfb'))).toBeNull();  // confirmed now
    });

    test('a PUT the server answers without this league (not live for that request) leaves the save pending', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), JSON.stringify(['2']));
        localStorage.setItem(pendingKey('cfb'), '1');
        initMyTeams(document, () => localStorage, async (_u, init) => init?.method === 'PUT'
            ? Response.json({ ok: true, teams: { nfl: [] }, set: [] })
            : Response.json({ ok: true, teams: { nfl: [] }, set: [] }));
        await flush(); await flush(); await flush();
        expect(localStorage.getItem(pendingKey('cfb'))).toBe('1');
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['2']);
    });

    test.each([{}, { ok: true, teams: {}, set: ['cfb'] },
        { ok: true, teams: { cfb: ['1', null] }, set: ['cfb'] }])('an incomplete account read cannot clear or seed a list (%j)', async body => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(listKey('cfb'), '["2"]');
        const calls: string[] = [];
        initMyTeams(document, () => localStorage, async (_, init) => {
            calls.push(init?.method ?? 'GET');
            return Response.json(body);
        });
        await flush();
        expect(calls).toEqual(['GET']);
        expect(localStorage.getItem(listKey('cfb'))).toBe('["2"]');
        expect(localStorage.getItem(syncedKey('cfb'))).toBeNull();
    });

    test('a late account read preserves both new choices and untouched remote stars', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        const response = Promise.withResolvers<Response>();
        initMyTeams(document, () => localStorage, () => response.promise);
        open();
        const boxes = sheetOf().querySelectorAll<HTMLInputElement>('[data-my-team]');
        boxes[1].checked = true;
        response.resolve(Response.json({ ok: true, teams: { cfb: ['1'] }, set: ['cfb'] }));
        await flush();
        expect([boxes[0].checked, boxes[1].checked]).toEqual([true, true]);
    });

    test('a late GET does not overwrite a newer list from another tab', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        const response = Promise.withResolvers<Response>();
        initMyTeams(document, () => localStorage, () => response.promise);
        localStorage.setItem(listKey('cfb'), '["2"]');
        response.resolve(Response.json({ ok: true, teams: { cfb: ['1'] }, set: ['cfb'] }));
        await flush();
        expect(localStorage.getItem(listKey('cfb'))).toBe('["2"]');
    });

    test.each(['different list', 'newer tab', 'newer edit'])('a stale confirmation leaves the save pending (%s)', async source => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        localStorage.setItem(syncedKey('cfb'), String(Date.now()));
        const first = Promise.withResolvers<Response>();
        let count = 0;
        initMyTeams(document, () => localStorage, async () => ++count === 1 ? first.promise : new Response(null, { status: 503 }));
        const save = (index: number) => {
            open();
            sheetOf().querySelectorAll<HTMLInputElement>('[data-my-team]')[index].checked = true;
            sheetOf().returnValue = 'save';
            sheetOf().dispatchEvent(new Event('close'));
        };
        save(0);
        if (source === 'newer tab') localStorage.setItem(listKey('cfb'), '["2"]');
        if (source === 'newer edit') save(1);
        first.resolve(Response.json({ ok: true, teams: { cfb: [source === 'different list' ? '2' : '1'] }, set: ['cfb'] }));
        await flush();
        expect(localStorage.getItem(pendingKey('cfb'))).toBe('1');
    });

    test('a slow account read that started before a save never undoes it', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        let releaseGet!: () => void;
        const gate = new Promise<void>((r) => { releaseGet = r; });
        const puts: unknown[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return Response.json({ ok: true, teams: { cfb: ['2'], nfl: [] }, set: ['cfb'] }); }
            await gate;  // the GET is slow
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: [] }, set: ['cfb'] });
        });
        const sheet = sheetOf();
        open();
        (sheet.querySelector('[data-my-team][value="2"]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        await flush();
        releaseGet();
        await flush(); await flush(); await flush();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['2']);
    });

    test('reopening after a Save and dismissing (Escape) saves nothing', async () => {
        initMyTeams(document, () => localStorage, async () => Response.json({}));
        const sheet = sheetOf();
        const edit = document.querySelector('[data-my-teams-edit]') as HTMLButtonElement;
        edit.click();
        (sheet.querySelector('[data-my-team][value="1"]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['1']);
        edit.click();  // reopen: returnValue is reset
        (sheet.querySelector('[data-my-team][value="2"]') as HTMLInputElement).checked = true;
        sheet.dispatchEvent(new Event('close'));  // Escape: no new returnValue
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['1']);
    });
});
