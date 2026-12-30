// ACC-2026-0454 ('hide-columns'): the column picker on the boards' real markup. Each board is rendered from the committed
// captures (test/fixtures/README.md) and parsed by jsdom with scripts on, so the picker's inline script runs where the page
// runs it: before its table is parsed. What a reader sees is read back through the page's own computed styles.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn, openPicker } from './helpers/columnPicker';
import { renderLocals } from './helpers/renderLocals';
import { loadJson, locals } from './helpers/tables';
import { seasonPlayerRows } from './nba/rows';

type Row = Record<string, any>;
const nfl = loadJson('nfl-summaries-2025.json');
const coaches = loadJson('nfl-coaches-2024.json') as Record<string, any[]>;
const boards = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2026.json.gz', import.meta.url))).toString()) as Record<string, Row[]>;
const games = JSON.parse(readFileSync(new URL('./fixtures/nba/player_games.json', import.meta.url)).toString()) as Record<string, any[]>;

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrievePlayerSummaries: async () => nfl.passing,
    retrieveCoachTendencies: async () => coaches.coach_tendencies,
    retrieveCoachCareers: async () => coaches.coach_careers,
    retrieveTeamTendencies: async () => coaches.team_tendencies,
    retrieveRows: async (_lg: string, table: string, q: Record<string, string>) =>
        (table === 'ncaa_rapm' ? (q.select === 'player_id,player' ? boards.mbbNames : boards.mbbImpact) : boards.mbbRates).slice(0, 40),
}));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => seasonPlayerRows(),
    retrieveSeasonPlayerGameRows: async () => Object.entries(games).flatMap(([pid, gs]) => gs.map((g) => ({
        season: 2026, person_id: Number(pid), game_id: g.game_id, team_id: g.team_id, team_tricode: 'BKN', attempts: g.attempts, makes: g.makes,
        fg3a: g.fg3a, fg3m: g.fg3m, game_date: g.date, opponent_id: g.opponent_id, opponent: g.opponent, venue: g.venue, win: g.win,
    }))),
}));

const OFF = { 'hide-columns': false };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); }, 60_000);

const passing = async (extra: Record<string, unknown> = { preview: true }, metric = 'EPAplay') => {
    const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
    return container.renderToString(Table, {
        props: { season: 2025, category: 'passing', metric }, locals: { ...locals('nfl'), ...extra } as App.Locals,
        request: new Request('https://gameonpaper.com/nfl/year/2025/players/passing'),
    });
};
const coachBoard = async () => {
    const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: undefined, board: 'tendencies', metric: '' }, locals: renderLocals({ league: 'nfl', preview: true }),
        request: new Request('https://gameonpaper.com/nfl/coaches/tendencies'),
    });
};
const collegeTeams = async () => {
    const { prepareLeaderboards } = await import('../src/routes/basketball/leaderboards');
    const { default: Route } = await import('../src/components/routes/BasketballLeaderboardsRoute.astro');
    const data = await prepareLeaderboards({
        params: {}, url: new URL('https://gameonpaper.com/mbb/leaderboards?season=2026&board=teams'), locals: { preview: true, flagOverrides: { 'bball-leaderboards-conference': false } },
        cache: { set: () => {} }, response: { headers: new Headers() },
    } as any, 'mbb');
    return container.renderToString(Route, { props: { data } as any, locals: { league: 'mbb', preview: true } as App.Locals });
};
const leaders = async () => {
    const { default: Page } = await import('../src/pages/nba/leaders.astro');
    return container.renderToString(Page, { request: new Request('https://gameonpaper.com/nba/leaders?season=2026'), locals: { preview: true } as App.Locals });
};

const URL_ = 'https://gameonpaper.com/nfl/year/2025/players/passing';
const KEY = 'gop-hidden-columns:nfl/players/passing';
const open = (page: string, opts: Parameters<typeof openPicker>[1] = {}) => openPicker(page, { url: URL_, ...opts });

describe('the gate', () => {
    test('public: every visitor gets the menu', async () => {
        expect(await passing({})).toContain('data-flag="hide-columns"');
    });

    test('off (an admin override): not a byte on the board', async () => {
        const off = await passing({ preview: true, flagOverrides: OFF });
        expect(off).not.toMatch(/hide-columns|data-columns|gop-hidden/);
        const on = await passing();
        const picker = on.slice(on.indexOf('<div class="d-flex justify-content-end mb-2 d-print-none'), on.indexOf('<div class="table-responsive">'));
        expect(picker).toMatch(/<\/script>\s*$/);
        expect(on.replace(picker, '')).toBe(off);
    });
});

describe('a player board', () => {
    let html: string;
    beforeAll(async () => { html = await passing(); });

    test('every column is offered once, named as its header; the rank and name are not, and the sorted column is locked', async () => {
        const p = await open(html);
        const all = p.heads();
        expect(all.slice(0, 5)).toEqual(['Rk', 'Player', 'EPA/DB', 'Team', 'Games']); // the phone's copy of the sorted column is the third
        const names = p.boxes().map((b) => b.nextElementSibling!.textContent);
        expect(names.map((n) => n!.replace(' (sorted)', ''))).toEqual(all.filter((_, i) => i > 2));
        expect(p.boxes().filter((b) => b.disabled).map((b) => b.nextElementSibling!.textContent)).toEqual(['EPA/DB (sorted)']);
        expect(p.boxes().every((b) => b.checked)).toBe(true);
        expect(p.button()).toBe('Hide columns');
        expect(p.root.classList.contains('invisible')).toBe(false);
        expect(p.hide()).toBeNull();
        expect(p.stored()).toEqual({});
    });

    test('unticking hides the column in every row, writes the link and is remembered; ticking brings it back', async () => {
        const p = await open(html, { url: `${URL_}?sort=EPAplay` });
        const all = p.heads();
        p.toggle('Games');
        expect(p.heads()).toEqual(all.filter((h) => h !== 'Games'));
        expect(p.widths()).toEqual(new Set([all.length - 1]));
        expect(p.button()).toBe('1 column hidden');
        expect(p.dom.window.location.href).toBe(`${URL_}?sort=EPAplay&hide=games`);
        expect(p.stored()).toEqual({ 'gop-hidden-columns:nfl/players/passing': ['games'] });
        p.toggle('Team');
        expect(p.button()).toBe('2 columns hidden');
        p.toggle('Team'); p.toggle('Games');
        expect(p.heads()).toEqual(all);
        expect(p.dom.window.location.href).toBe(`${URL_}?sort=EPAplay`);
        expect(p.stored()).toEqual({});
    });

    test('Hide all leaves the rank, the name and the sorted column (both its copies); one tick then isolates a column', async () => {
        const p = await open(html);
        const all = p.heads();
        p.press('none');
        expect(p.heads()).toEqual(['Rk', 'Player', 'EPA/DB', 'EPA/DB']);
        expect(p.widths()).toEqual(new Set([4]));
        p.toggle('Games');
        expect(p.heads()).toEqual(['Rk', 'Player', 'EPA/DB', 'Games', 'EPA/DB']);
        p.press('all');
        expect(p.heads()).toEqual(all);
        expect([p.hide(), p.stored()]).toEqual([null, {}]);
    });

    test('the browser\'s choice is applied on the next visit, and the link then carries it', async () => {
        const p = await open(html, { stored: { 'gop-hidden-columns:nfl/players/passing': ['games', 'team'] } });
        expect(p.heads()).not.toContain('Games');
        expect(p.heads()).not.toContain('Team');
        expect(p.hide()).toBe('team.games');
    });

    test('a shared link wins over the browser\'s choice and does not replace it until the reader changes something', async () => {
        const p = await open(html, { url: `${URL_}?hide=team`, stored: { [KEY]: ['games', 'gone-column'] } });
        expect(p.heads()).toContain('Games');
        expect(p.heads()).not.toContain('Team');
        expect(p.stored()).toEqual({ [KEY]: ['games', 'gone-column'] });
        p.toggle('Games');
        // a column this season's board does not have stays remembered
        expect(p.stored()[KEY].toSorted()).toEqual(['games', 'gone-column', 'team']);
        expect(p.hide()).toBe('team.games.gone-column');
        // Show all means all of them, a column of another season's board too
        p.press('all');
        expect([p.hide(), p.stored()]).toEqual([null, {}]);
    });

    test('a shared link\'s columns stay hidden through the board\'s own menus, whose addresses drop ?hide=, until the reader changes something', async () => {
        const first = await open(html, { url: `${URL_}?hide=team.games`, stored: { [KEY]: ['wpa'] } });
        const second = await open(html, { url: `${URL_}?sort=EPAplay`, ...first.next() });
        expect(second.heads()).not.toContain('Team');
        expect(second.heads()).not.toContain('Games');
        expect(second.hide()).toBe('team.games');
        second.press('all');
        expect([second.stored(), second.stored('sessionStorage')]).toEqual([{}, {}]);
        expect((await open(html, second.next())).heads()).toContain('Team');
        // another link in the same visit replaces the first one's columns
        const other = await open(html, { url: `${URL_}?hide=games`, ...first.next() });
        expect(other.heads()).toContain('Team');
        expect(other.heads()).not.toContain('Games');
    });

    test('Back shows today\'s choice, not the one its address was left with', async () => {
        const before = await open(html, { url: URL_, stored: { [KEY]: ['team'] } });
        expect(before.hide()).toBe('team');
        const state = before.dom.window.history.state;
        const after = await open(html, { url: `${URL_}?sort=EPAplay`, ...before.next() });
        after.toggle('Team');
        // the page loads again under its old address, with its history entry's state
        const back = await open(html, { url: before.dom.window.location.href, state, ...after.next() });
        expect(back.heads()).toContain('Team');
        expect(back.hide()).toBeNull();
        // or the browser kept the page whole and shows it again
        before.dom.window.localStorage.clear();
        before.dom.window.dispatchEvent(Object.assign(new before.dom.window.Event('pageshow'), { persisted: true }));
        expect(before.heads()).toContain('Team');
        expect([before.hide(), before.button()]).toEqual([null, 'Hide columns']);
    });

    test('"Back to top" (a # link) leaves no entry that later reads as somebody\'s link, and Back within the page keeps the address true', async () => {
        const p = await open(html);
        const { window: w } = p.dom;
        const popped = () => new Promise((r) => w.addEventListener('popstate', () => setTimeout(r), { once: true }));
        p.toggle('Team');
        const top = popped();
        w.location.hash = '#top';
        await top;
        const entry = { url: w.location.href, state: w.history.state };
        expect(p.hide()).toBe('team');
        const next = await open(html, { url: `${URL_}?sort=EPAplay`, ...p.next() });
        next.toggle('Team');
        const back = await open(html, { ...entry, ...next.next() });
        expect(back.heads()).toContain('Team');
        expect(back.stored('sessionStorage')).toEqual({});
        p.toggle('Team');
        const left = popped();
        w.history.back();
        await left;
        expect([p.heads().includes('Team'), p.hide()]).toEqual([true, null]);
    });

    test('a hidden column this board does not have can be let go of with Show all', async () => {
        const p = await open(html, { url: `${URL_}?hide=another-season` });
        expect([p.button(), p.hide()]).toEqual(['Hide columns', 'another-season']);
        p.press('all');
        expect([p.hide(), p.stored(), p.stored('sessionStorage')]).toEqual([null, {}, {}]);
        expect(p.doc.querySelector<HTMLButtonElement>('[data-columns-all]')!.disabled).toBe(true);
    });

    test('with storage blocked, the link is always followed and other history state is kept', async () => {
        const p = await open(html, { url: `${URL_}?hide=team`, state: { other: 1 }, blocked: true });
        expect(p.heads()).not.toContain('Team');
        expect(p.dom.window.history.state).toEqual({ other: 1 });
        const kept = await open(html, { url: `${URL_}?hide=team`, state: { other: 1 } });
        expect(kept.dom.window.history.state).toMatchObject({ other: 1 });
        expect(Object.keys(kept.dom.window.history.state)).toHaveLength(2);
    });

    test('an open menu follows width and moves focus when a choice disappears', async () => {
        const p = await open(html);
        const css = p.doc.head.appendChild(p.doc.createElement('style'));
        const at = p.heads().indexOf('Games') + 1;
        const button = p.root.querySelector('[data-columns-button]');
        p.root.dispatchEvent(new p.dom.window.Event('show.bs.dropdown'));
        p.box('Games').focus();
        css.textContent = 'th:nth-child(' + at + ') {display:none}';
        p.dom.window.dispatchEvent(new p.dom.window.Event('resize'));
        expect(p.doc.activeElement).toBe(button);
        expect(p.box('Games').closest('.d-none')).not.toBeNull();
        p.toggle('Games');
        expect(p.hide()).toBeNull();
        css.remove();
        p.dom.window.dispatchEvent(new p.dom.window.Event('resize'));
        expect(p.box('Games').closest('.d-none')).toBeNull();
        expect(p.box('Games').checked).toBe(true);
    });

    test('sort changes restore the same choice unless it becomes locked', async () => {
        const p = await open(html);
        const mark = (text: string) => {
            const th = [...p.board().querySelectorAll('th')].find(t => t.textContent?.trim() === text)!;
            th.setAttribute('aria-sort', 'descending');
            p.board().dispatchEvent(new p.dom.window.Event('leader-sort'));
        };
        p.box('Games').focus();
        mark('Team');
        expect(p.doc.activeElement).toBe(p.box('Games'));
        mark('Games');
        expect(p.doc.activeElement).toBe(p.root.querySelector('[data-columns-button]'));
        expect(p.box('Games').disabled).toBe(true);
    });

    test('a phone: a column left out at that width is not offered, and Hide all turns off once the rest are hidden', async () => {
        const p = await open(html);
        // what d-none d-md-table-cell does below md
        const css = p.doc.head.appendChild(p.doc.createElement('style'));
        const at = p.heads().indexOf('Games') + 1;
        css.textContent = `th:nth-child(${at}), td:nth-child(${at}) { display: none }`;
        p.root.dispatchEvent(new p.dom.window.Event('show.bs.dropdown', { bubbles: true }));
        expect(p.box('Games').closest('.d-none')).not.toBeNull();
        const none = p.root.querySelector<HTMLButtonElement>('[data-columns-none]')!;
        expect(none.disabled).toBe(false);
        p.press('none');
        expect(none.disabled).toBe(true);
        expect(p.stored()[KEY]).not.toContain('games');
    });

    test('hiding the sorted column by link is ignored while it is sorted, and applies once another is', async () => {
        const url = `${URL_}?hide=epa-db`;
        expect((await open(html, { url })).heads()).toContain('EPA/DB');
        const other = await open(await passing({ preview: true }, 'games'), { url });
        expect(other.heads()).not.toContain('EPA/DB');
    });

    test('opening a board never rewrites an unreadable or newer saved column format', async () => {
        for (const raw of ['not json', '{"v":2}', '[ "team" ]']) {
            const p = await open(html, { stored: { [KEY]: raw } });
            expect(p.dom.window.localStorage.getItem(KEY)).toBe(raw);
            p.dom.window.close();
        }
    });

    test('an unknown session record does not override the saved columns', async () => {
        const p = await open(html, { stored: { [KEY]: ['team'] }, session: { [KEY]: { version: 2 } } });
        expect(p.heads()).not.toContain('Team');
        expect(p.stored('sessionStorage')).toEqual({ [KEY]: { version: 2 } });
    });

    test('Back honors the shared URL when storage has since become inaccessible', async () => {
        const p = await open(html, { url: URL_ + '?hide=team', state: { [KEY]: true }, blocked: true });
        expect(p.heads()).not.toContain('Team');
    });

    test('failed storage writes leave a shareable address for Back', async () => {
        const p = await open(html, { state: { other: 42 } });
        const w = p.dom.window;
        w.Storage.prototype.setItem = () => { throw new w.DOMException('full', 'QuotaExceededError'); };
        p.toggle('Team');
        expect(p.hide()).toBe('team');
        expect(w.history.state).toEqual({ other: 42 });
        w.dispatchEvent(new w.PageTransitionEvent('pageshow', { persisted: true }));
        expect(p.heads()).not.toContain('Team');
    });

    test('failed Show all overrides an older saved choice on reload', async () => {
        const p = await open(html, { stored: { [KEY]: ['team'] } });
        const w = p.dom.window;
        w.Storage.prototype.removeItem = () => { throw new w.DOMException('blocked', 'SecurityError'); };
        p.press('all');
        expect(p.hide()).toBe('');
        const again = await open(html, { url: w.location.href, ...p.next() });
        expect(again.heads()).toContain('Team');
    });

    test('Show all survives repeated reloads while storage stays readable but refuses writes', async () => {
        let p = await open(html, { stored: { [KEY]: ['team'] }, readOnlyStorage: true });
        expect(p.heads()).not.toContain('Team');
        p.press('all');
        for (let reload = 0; reload < 2; reload++) {
            const w = p.dom.window;
            const options = { url: w.location.href, state: w.history.state, ...p.next() };
            w.close();
            p = await open(html, { ...options, readOnlyStorage: true });
            expect(p.heads()).toContain('Team');
            expect(p.stored()).toEqual({ [KEY]: ['team'] });
        }
        expect(p.hide()).toBe('');
        p.dom.window.close();
    });

    test('history throttling does not drop keyboard focus after Show all', async () => {
        const p = await open(html, { url: URL_ + '?hide=team' });
        const w = p.dom.window;
        w.history.replaceState = () => { throw new w.DOMException('blocked', 'SecurityError'); };
        p.press('all');
        expect(p.heads()).toContain('Team');
        expect(w.document.activeElement).toBe(p.root.querySelector('[data-columns-none]'));
    });

    test('junk in the link or the store hides nothing and breaks nothing', async () => {
        for (const stored of ['not json', { a: 1 }, [1, null, '} body{display:none']]) {
            const p = await open(html, { url: `${URL_}?hide=${encodeURIComponent('nope.<img>.')}`, stored: { 'gop-hidden-columns:nfl/players/passing': stored } });
            expect(p.button()).toBe('Hide columns');
            p.toggle('Games');
            expect(p.heads()).not.toContain('Games');
        }
    });
});

test('a coach board: its full-width divider keeps the width of the columns left', async () => {
    const p = await open(await coachBoard(), { url: 'https://gameonpaper.com/nfl/coaches/tendencies' });
    const divider = p.board().querySelector<HTMLTableCellElement>('tr.coach-partial-divider td')!;
    const all = p.heads();
    expect(divider.colSpan).toBe(all.length);
    p.toggle('Teams'); p.toggle('Seasons');
    expect(divider.colSpan).toBe(all.length - 2);
    expect(p.widths()).toEqual(new Set([all.length - 2]));
    p.press('all');
    expect(divider.colSpan).toBe(all.length);
});

test('a basketball board: columns sit under their group, and a group heading narrows, then goes', async () => {
    const p = await open(await collegeTeams(), { url: 'https://gameonpaper.com/mbb/leaderboards?season=2026&board=teams' });
    const top = () => [...p.board().tHead!.rows[0].cells].slice(1).filter((c) => p.dom.window.getComputedStyle(c).display !== 'none').map((c) => [c.textContent, c.colSpan] as const);
    const groups = top();
    const all = p.heads();
    expect(groups.length).toBeGreaterThan(1);
    expect(p.boxes().length).toBe(all.length);
    expect([...p.root.querySelectorAll('[data-columns-list] .small')].map((n) => n.textContent)).toEqual(groups.map((g) => g[0]).filter(Boolean));
    expect(p.boxes().some((b) => /[▲▼]/.test(b.nextElementSibling!.textContent!))).toBe(false);
    // a screen reader hears each group's name; a column outside any group is never inside one
    const sections = [...p.root.querySelectorAll('[data-columns-list] > div')];
    expect(sections.map((s) => [s.getAttribute('role') ? p.doc.getElementById(s.getAttribute('aria-labelledby')!)!.textContent : '', s.querySelectorAll('input').length])).toEqual(groups);
    const sorted = all.findIndex((h) => p.box(h).disabled);
    const at = groups.findIndex((_, i) => { const from = groups.slice(0, i).reduce((n, g) => n + g[1], 0); return sorted < from || sorted >= from + groups[i][1]; });
    const from = groups.slice(0, at).reduce((n, g) => n + g[1], 0);
    const mine = all.slice(from, from + groups[at][1]);
    p.toggle(mine[0]);
    if (mine.length > 1) expect(top()[at]).toEqual([groups[at][0], groups[at][1] - 1]);
    mine.slice(1).forEach(p.toggle);
    expect(top()).toEqual(groups.filter((_, i) => i !== at));
    expect(p.widths()).toEqual(new Set([all.length - mine.length + 1]));
    p.press('all');
    expect(top()).toEqual(groups);
});

test('the NBA leaders: follows the island when it redraws its columns, and the ranked value stays', async () => {
    const p = await open(await leaders(), { url: 'https://gameonpaper.com/nba/leaders?season=2026' });
    expect(p.boxes().filter((b) => b.disabled).map((b) => p.boxes().indexOf(b))).toEqual([1]);
    p.toggle('Team');
    const head = p.board().tHead!.rows[0];
    // what Leaderboards.svelte does when a change board is picked: one more column before the last
    const th = p.doc.createElement('th'); th.textContent = 'Season eFG%';
    head.insertBefore(th, head.lastElementChild);
    [...p.board().tBodies].flatMap((b) => [...b.rows]).filter((r) => r.cells.length > 1).forEach((r) => r.insertBefore(p.doc.createElement('td'), r.lastElementChild));
    await new Promise((r) => setTimeout(r, 0));
    expect(p.box('Season eFG%').checked).toBe(true);
    expect(p.heads()).toContain('Season eFG%');
    expect(p.heads()).not.toContain('Team');
    p.toggle('Season eFG%');
    expect(p.heads()).not.toContain('Season eFG%');
    expect(p.hide()).toBe('team.season-efg-pct');
});

test('the NBA leaders: a link keeps a column only another change board has', async () => {
    const url = 'https://gameonpaper.com/nba/leaders?season=2026&hide=season-efg-pct.team';
    const p = await openPicker(await leaders(), { url });
    expect(p.heads()).not.toContain('Team');
    expect(p.hide()).toBe('team.season-efg-pct');
});

test('no table to hide columns from: the menu leaves no gap', async () => {
    const page = await leaders();
    const p = await openPicker(page.replace(/<table[\s\S]*?<\/table>/g, ''), { url: 'https://gameonpaper.com/nba/leaders' });
    expect(p.root.classList.contains('d-none')).toBe(true);
});

test('football players: each column hides by itself', async () => { await checkEveryColumn(await passing(), URL_, { locked: ['EPA/DB'] }); });
