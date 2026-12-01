// @vitest-environment jsdom
/**
 * 'gop-plus': the browser half of "My teams" (utils/myTeams.ts, components/schedule/MyTeamsFilter.astro). The filter
 * hides games without a starred team; the list is localStorage first and syncs with /plus/api/teams only for a
 * browser that opened /plus signed in.
 */
import { beforeEach, describe, expect, test } from 'vitest';
import { applyMyTeams, cleanIds, initMyTeams, listKey, parseTeamList, pendingKey, PLUS_HINT_KEY, syncedKey, viewKey } from '../src/utils/myTeams';

const page = () => {
    document.body.innerHTML = `
        <div id="my-teams" data-league="cfb" data-logo-league="ncaa" data-teams="1:TTU,2:UTAH,3:%3Cb%3Ex" style="visibility: hidden">
            <button data-my-teams-view="all"></button><button data-my-teams-view="mine"></button>
            <button data-my-teams-edit></button><span data-my-teams-note></span>
        </div>
        <div data-team-ids="1,2" id="g1"></div><div data-team-ids="3,4" id="g2"></div>
        <div><h6 class="gb-slot" id="s1"></h6><a data-team-ids="1,9" id="r1"></a><h6 class="gb-slot" id="s2"></h6><a data-team-ids="5,6" id="r2"></a></div>`;
};
const byId = (id: string) => document.getElementById(id)!;
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { localStorage.clear(); page(); });

describe('the filter', () => {
    test('hides games without a starred team, and empty kickoff headers; off, everything shows', () => {
        expect(applyMyTeams(document, new Set(['1']), true)).toBe(2);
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
        document.body.insertAdjacentHTML('beforeend', `<dialog id="my-teams-sheet"><div data-my-teams-grid></div></dialog>`);
        const sheet = document.getElementById('my-teams-sheet') as HTMLDialogElement;
        (sheet as any).showModal = () => {};
        initMyTeams(document, () => localStorage, async (_u, init) => {
            calls.push(init?.method ?? 'GET');
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: ['12'] }, set: ['cfb', 'nfl'] });
        });
        await flush();
        expect(calls).toEqual([]);  // synced a moment ago: no read
        // the checkboxes exist only once the dialog opens, built from data-teams; text never becomes markup
        expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(0);
        (document.querySelector('[data-my-teams-edit]') as HTMLButtonElement).click();
        const boxes = sheet.querySelectorAll<HTMLInputElement>('[data-my-team]');
        expect([...boxes].map((b) => b.value)).toEqual(['1', '2', '3']);
        expect(boxes[0].checked).toBe(false);  // nothing starred locally, and the throttled init read no account
        expect(sheet.querySelector('b')).toBeNull();
        expect(sheet.textContent).toContain('<b>x');
        (document.querySelector('[data-my-teams-edit]') as HTMLButtonElement).click();
        expect(sheet.querySelectorAll('[data-my-team]')).toHaveLength(3);  // built once
        (sheet.querySelector('[data-my-team]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        await flush(); await flush(); await flush();
        expect(calls).toEqual(['PUT']);  // a save writes this league only, so it needs no fresh read first
    });

    test('the team list attribute: id:abbr pairs, encoded, malformed parts dropped', () => {
        expect(parseTeamList('68:TTU,2641:UTAH,x:BAD,:NOID,12:%E0%A4%A,57:uga')).toEqual([['68', 'TTU'], ['2641', 'UTAH'], ['57', 'uga']]);
        expect(parseTeamList(undefined)).toEqual([]);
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

    test('a slow account read that started before a save never undoes it', async () => {
        localStorage.setItem(PLUS_HINT_KEY, '1');
        document.body.insertAdjacentHTML('beforeend', `<dialog id="my-teams-sheet"><div data-my-teams-grid></div></dialog>`);
        const sheet = document.getElementById('my-teams-sheet') as HTMLDialogElement;
        (sheet as any).showModal = () => {};
        let releaseGet!: () => void;
        const gate = new Promise<void>((r) => { releaseGet = r; });
        const puts: unknown[] = [];
        initMyTeams(document, () => localStorage, async (_u, init) => {
            if (init?.method === 'PUT') { puts.push(JSON.parse(String(init.body))); return Response.json({ ok: true, teams: { cfb: ['2'], nfl: [] }, set: ['cfb'] }); }
            await gate;  // the GET is slow
            return Response.json({ ok: true, teams: { cfb: ['1'], nfl: [] }, set: ['cfb'] });
        });
        (document.querySelector('[data-my-teams-edit]') as HTMLButtonElement).click();
        (sheet.querySelector('[data-my-team][value="2"]') as HTMLInputElement).checked = true;
        sheet.returnValue = 'save';
        sheet.dispatchEvent(new Event('close'));
        await flush();
        releaseGet();
        await flush(); await flush(); await flush();
        expect(JSON.parse(localStorage.getItem(listKey('cfb'))!)).toEqual(['2']);
    });

    test('reopening after a Save and dismissing (Escape) saves nothing', async () => {
        document.body.insertAdjacentHTML('beforeend', `<dialog id="my-teams-sheet"><div data-my-teams-grid></div></dialog>`);
        const sheet = document.getElementById('my-teams-sheet') as HTMLDialogElement;
        (sheet as any).showModal = () => {};
        initMyTeams(document, () => localStorage, async () => Response.json({}));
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
