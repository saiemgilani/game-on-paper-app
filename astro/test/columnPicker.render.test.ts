// ACC-2026-0454 ('hide-columns'): the column picker on the boards' real markup. Each board is rendered from the committed
// captures (test/fixtures/README.md) and parsed by jsdom with scripts on, so the picker's inline script runs where the page
// runs it: before its table is parsed. What a reader sees is read back through the page's own computed styles.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM, VirtualConsole } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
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
/** the page after it loaded, with what this browser remembered before */
async function open(page: string, { url = URL_, stored = {} as Record<string, unknown> } = {}) {
    // the islands' own scripts would import their built modules, which a test has none of
    const html = page.replace(/<script(?![^>]*>\(function \(doc, root\))[^>]*>[\s\S]*?<\/script>/g, '');
    const dom = new JSDOM(`<!DOCTYPE html><html><head></head><body>${html}</body></html>`, {
        url, runScripts: 'dangerously', virtualConsole: new VirtualConsole(),
        beforeParse: (w) => { for (const [k, v] of Object.entries(stored)) w.localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); },
    });
    const doc = dom.window.document;
    if (doc.readyState !== 'complete') await new Promise((r) => dom.window.addEventListener('load', r));
    const $ = <T extends Element = HTMLElement>(sel: string) => doc.querySelector<T>(sel)!;
    const root = $('[data-flag="hide-columns"]');
    const shown = (el: Element) => dom.window.getComputedStyle(el).display !== 'none';
    const label = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('button, i, [aria-hidden="true"]').forEach((n) => n.remove()); return c.textContent!.replace(/\s+/g, ' ').trim(); };
    const board = () => [...doc.querySelectorAll('table')].find((t) => root.compareDocumentPosition(t) & 4)!;
    const boxes = () => [...root.querySelectorAll<HTMLInputElement>('input')];
    const box = (name: string) => boxes().find((b) => b.nextElementSibling!.textContent!.replace(' (sorted)', '') === name)!;
    return {
        dom, doc, root, board, boxes, box,
        button: () => $('[data-columns-button]').textContent,
        heads: (row = -1) => [...[...board().tHead!.rows].at(row)!.cells].filter(shown).map(label),
        /** cells shown in each body row that has one cell per column */
        widths: () => new Set([...board().tBodies].flatMap((b) => [...b.rows]).filter((r) => r.cells.length > 1).map((r) => [...r.cells].filter(shown).length)),
        toggle: (name: string) => { const b = box(name); b.checked = !b.checked; b.dispatchEvent(new dom.window.Event('change', { bubbles: true })); },
        press: (which: 'all' | 'none') => $(`[data-columns-${which}]`).click(),
        stored: () => Object.fromEntries(Object.keys(dom.window.localStorage).map((k) => [k, JSON.parse(dom.window.localStorage.getItem(k)!)])),
        hide: () => new URL(dom.window.location.href).searchParams.get('hide'),
    };
}

describe('the gate', () => {
    test('off (public, or an admin override): not a byte on the board', async () => {
        const off = await passing({ preview: true, flagOverrides: OFF });
        expect(off).not.toMatch(/hide-columns|data-columns|gop-hidden/);
        const on = await passing();
        const picker = on.slice(on.indexOf('<div class="d-flex justify-content-end mb-2 d-print-none'), on.indexOf('<div class="table-responsive">'));
        expect(picker).toMatch(/<\/script>\s*$/);
        expect(on.replace(picker, '')).toBe(off);
        expect(await passing({})).not.toContain('hide-columns');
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
        const key = 'gop-hidden-columns:nfl/players/passing';
        const p = await open(html, { url: `${URL_}?hide=team`, stored: { [key]: ['games', 'gone-column'] } });
        expect(p.heads()).toContain('Games');
        expect(p.heads()).not.toContain('Team');
        expect(p.stored()).toEqual({ [key]: ['games', 'gone-column'] });
        p.toggle('Games');
        // a column this season's board does not have stays remembered
        expect(p.stored()[key].toSorted()).toEqual(['games', 'gone-column', 'team']);
        expect(p.hide()).toBe('team.games');
    });

    test('hiding the sorted column by link is ignored while it is sorted, and applies once another is', async () => {
        const url = `${URL_}?hide=epa-db`;
        expect((await open(html, { url })).heads()).toContain('EPA/DB');
        const other = await open(await passing({ preview: true }, 'games'), { url });
        expect(other.heads()).not.toContain('EPA/DB');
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
    expect([...p.root.querySelectorAll('[data-columns-list] > .small')].map((n) => n.textContent)).toEqual(groups.map((g) => g[0]).filter(Boolean));
    expect(p.boxes().some((b) => /[▲▼]/.test(b.nextElementSibling!.textContent!))).toBe(false);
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
