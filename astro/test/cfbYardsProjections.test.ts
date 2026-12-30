// /yards ('cfb-yards-projections') on two real games and every earlier game of their four teams (test/fixtures/README.md,
// cfb-yards-projections.json.gz). `oracle` is what sportsdataverse-py's project_cfb_yards projects from the same rows.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Table = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-yards-projections.json.gz', import.meta.url))).toString());
const rowsOf = (t: Table): Row[] => t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c, r[i]])));
const DATA: Record<string, Row[]> = { schedule: rowsOf(raw.schedule), ratings_weekly: rowsOf(raw.ratings_weekly), player_box: rowsOf(raw.player_box) };
const ORACLE = { teams: rowsOf(raw.oracle.teams), players: rowsOf(raw.oracle.players) };

const feed = { fail: [] as string[], empty: [] as string[], edit: (_table: string, rows: Row[]) => rows, calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table)) throw new Error('down');
        if (feed.empty.includes(table)) return [];
        const keep = Object.entries(query).filter(([k]) => k !== 'select' && k !== 'limit');
        return feed.edit(table, DATA[table].filter((r) => keep.every(([k, v]) => String(r[k]) === v)));
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { YARDS_VIEWS, openingWeek } = await import('../src/utils/yardsProjection');
const { prepareYards } = await import('../src/routes/seasonTools');
const { default: YardsPage } = await import('../src/components/teamtools/YardsProjections.astro');

const NOW = Date.parse('2026-12-24T12:00:00Z');
const LAUNCHED = { flagOverrides: { 'cfb-yards-projections': true, 'gop-plus': true } };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.edit = (_t, rows) => rows; feed.calls = []; vi.spyOn(Date, 'now').mockReturnValue(NOW); });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string, locals: Row = {}) {
    const cache: Row[] = [];
    return { cache, astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
async function open(path: string, locals: Row = {}) {
    const { astro, cache } = request(path, locals), props = await prepareYards(astro);
    const page = withoutRoot(await container.renderToString(YardsPage as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', ...locals } as any }));
    const text = page.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/\s+/g, ' ');
    expect(text).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
    return { props, page, text, held: cache.some((v) => v.maxAge > 0) };
}
/** Before the two week-9 games: they are not finished and have no box score. */
const beforeKickoff = (table: string, rows: Row[]) => {
    const next = new Set(DATA.schedule.filter((g) => g.week === 9).map((g) => g.game_id));
    if (table === 'schedule') return rows.map((g) => (next.has(g.game_id) ? { ...g, completed: false } : g));
    return table === 'player_box' ? rows.filter((r) => !next.has(r.game_id)) : rows;
};

describe('the projections', () => {
    test.each(YARDS_VIEWS.map((v) => [v.key, v] as const))('%s agree with sportsdataverse-py on every line', async (_key, view) => {
        const { board } = await prepareYards(request(`/yards?view=${view.key}`).astro);
        expect(board).toMatchObject({ week: 9, weeks: [9], opening: 9 });
        const stat = view.key === 'receivers' ? 'receiving_yards' : view.stat;
        const want = (view.players ? ORACLE.players : ORACLE.teams).filter((r) => r.stat === stat);
        expect(want.length).toBeGreaterThanOrEqual(4);
        expect(board!.lines).toHaveLength(want.length);
        for (const line of board!.lines) {
            const row = want.find((r) => String(r.game_id) === line.gameId && String(r.team_id) === line.team.id && (!line.player || r.athlete_id === line.player.id))!;
            expect(String(row.opponent_id)).toBe(line.opponent.id);
            if (line.player) expect(line.player.name).toBe(row.athlete_name);
            expect(line.average).toBeCloseTo(row.season_average, 8);
            expect(line.projection).toBeCloseTo(row.projection, 8);
            expect([line.low, line.high]).toEqual(line.player ? [row.low_if_plays, row.high_if_plays] : [row.low, row.high]);
        }
        const order = board!.lines.map((l) => l.projection);
        expect(order).toEqual([...order].sort((a, b) => b - a));
    });
    test('what happened is the box score, and a week ahead has the same projections without it', async () => {
        const { board } = await prepareYards(request('/yards').astro);
        const thrown = (l: { gameId: string; team: { id: string } }) => DATA.player_box.filter((r) => r.category === 'passing' && String(r.game_id) === l.gameId && String(r.team_id) === l.team.id).reduce((n, r) => n + Number(r.passingYards), 0);
        for (const l of board!.lines) expect([l.played, l.actual]).toEqual([true, thrown(l)]);
        expect(board!.record).toEqual({ inside: board!.lines.filter((l) => l.actual! >= l.low && l.actual! <= l.high).length, of: 4 });
        feed.edit = beforeKickoff;
        vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-30T12:00:00Z'));
        const ahead = (await prepareYards(request('/yards').astro)).board!;
        expect(ahead.lines.map((l) => [l.team.id, l.projection, l.actual, l.played])).toEqual(board!.lines.map((l) => [l.team.id, l.projection, null, false]));
        expect(ahead.record).toBeNull();
        // still unfinished in December: it was never played
        vi.spyOn(Date, 'now').mockReturnValue(NOW);
        expect((await prepareYards(request('/yards').astro)).board).toBeUndefined();
    });
    test('the page opens on the newest full week', () => {
        const weeks = (counts: Record<number, number>) => Object.entries(counts).flatMap(([w, n]) => Array<number>(n).fill(Number(w)));
        // team-games that could be projected in the last weeks of 2026: week 14 is title games, week 15 Army-Navy
        expect(openingWeek(weeks({ 3: 2, 4: 108, 12: 132, 13: 138, 14: 20, 15: 2 }))).toBe(13);
        expect(openingWeek(weeks({ 4: 12, 5: 6 }))).toBe(5);
    });
});

describe('the page', () => {
    test('a finished week: the picks stay in the links, and it is held', async () => {
        const { page, text, held, props } = await open('/yards?season=2026&view=team-rushing&conference=ACC');
        expect(text).toContain('2026 College Football Yards Projections');
        expect(props.conferences).toEqual(['ACC', 'SEC']);
        expect(page.match(/<tr data-row=/g)).toHaveLength(2);
        expect(page).toMatch(/value="\/yards\?view=passers&(#38;|amp;)?conference=ACC"/);
        expect(page).toContain('href="/game/401858281"');
        const pitt = props.board!.lines.find((l) => l.team.id === '221')!;
        expect(text).toContain(`${Math.round(pitt.average)} ${Math.round(pitt.projection)} 93 to 301 ${pitt.actual}`);
        expect(text).toMatch(/Week 9: \d of 4 teams in all conferences finished inside their range/);
        expect(held).toBe(true);
    });
    test('before the games there is no result column', async () => {
        feed.edit = beforeKickoff;
        vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-30T12:00:00Z'));
        const { page, text } = await open('/yards');
        expect(page).toContain('id="yards-table"');
        expect(text).not.toContain('Finished');
        expect(page).not.toContain('id="yards-record"');
    });
    test('players are named, linked and marked by team; without a line in the game there is a dash', async () => {
        const name = ORACLE.players.find((r) => r.stat === 'receiving_yards')!;
        feed.edit = (table, rows) => (table === 'player_box' ? rows.filter((r) => !(r.athlete_id === name.athlete_id && r.game_id === name.game_id)) : rows);
        const { page, props } = await open('/yards?view=receivers');
        expect(page).toContain(`href="/players/${name.athlete_id}">${String(name.athlete_name).replace("'", '&#39;')}</a>`);
        expect(props.board!.lines.find((l) => l.player!.id === name.athlete_id)).toMatchObject({ actual: null, played: true });
        expect(page.match(/<td class="text-center numeral">—<\/td>/g)!.length).toBeGreaterThanOrEqual(1);
        expect(page).toContain('if he plays');
    });
    test('a range below zero is kept for a runner, and shown from zero for a passer', async () => {
        const runners = await open('/yards?view=runners');
        expect(runners.props.board!.lines.find((l) => l.player!.id === 5191162)).toMatchObject({ low: -19, high: 34 });
        expect(runners.text).toContain('-19 to 34');
        // every passer's completions kept and his yards taken away: the model's low end falls below zero
        feed.edit = (table, rows) => (table === 'player_box' ? rows.map((r) => ('passingYards' in r && r.passingYards !== null ? { ...r, passingYards: '1' } : r)) : rows);
        const { props, text } = await open('/yards?view=passers');
        const below = props.board!.lines.filter((l) => l.low < 0);
        expect(below.length).toBeGreaterThan(0);
        for (const l of below) expect(text).toContain(` 0 to ${l.high} `);
        expect(text).not.toMatch(/ -\d+ to \d/);
    });
    test('a list of players needs Plus, a list of teams does not', async () => {
        const name = ORACLE.players.find((r) => r.stat === 'passing_yards')!.athlete_name;
        const locked = await open('/yards?view=passers', LAUNCHED);
        expect(locked.page).toContain('id="yards-plus"');
        expect(locked.page).not.toContain('id="yards-table"');
        expect(locked.page).not.toContain(name);
        expect(JSON.stringify(locked.props)).not.toContain(name);
        const reader = await open('/yards?view=passers', { ...LAUNCHED, plus: { email: 'fan@example.com', tier: 'plus' } });
        expect(reader.page).toContain(name);
        expect(reader.page).not.toContain('id="yards-plus"');
        expect((await open('/yards', LAUNCHED)).page).toContain('id="yards-table"');
    });
    test.each([['team-passing', 'teams'], ['team-rushing', 'teams'], ['passers', 'passers'], ['runners', 'runners'], ['receivers', 'receivers']])(
        'a cut %s list says so once, above the table and outside what Compact view hides', async (view, noun) => {
        const { props, page } = await open(`/yards?view=${view}`);
        expect(page).not.toContain('id="yards-more"');
        // the fixture has two games, so its real lines are repeated past the 100 that are listed
        const { lines } = props.board!, many = Array.from({ length: 120 }, (_, i) => lines[i % lines.length]);
        const cutList = async (locked: boolean) => withoutRoot(await container.renderToString(YardsPage as any, { props: { ...props, locked, board: { ...props.board!, lines: many } } as any, request: new Request('https://gameonpaper.com/yards?view=passers'), locals: { league: 'cfb' } as any }));
        expect(await cutList(true)).not.toContain('id="yards-more"');
        const long = await cutList(false);
        const { document } = new JSDOM(long).window, notes = document.querySelectorAll('#yards-more');
        expect([...notes].map((n) => n.textContent)).toEqual([`The 100 highest are listed, of 120. Pick a conference to see all of its ${noun}.`]);
        expect(long.match(/highest are listed/g)).toHaveLength(1);
        expect(notes[0].closest('[data-intro]')).toBeNull();
        expect(notes[0].previousElementSibling!.hasAttribute('data-intro')).toBe(true);
    });
    test('a week, list or conference that is not on offer is the default', async () => {
        const { props } = await open('/yards?week=40&view=kickers&conference=Nowhere');
        expect([props.board!.week, props.view.key, props.conference]).toEqual([9, 'team-passing', null]);
    });
});

describe('the reads', () => {
    test('one a category, with ESPN\'s column names', async () => {
        await prepareYards(request('/yards').astro);
        expect(feed.calls.map((c) => c.table).sort()).toEqual(['player_box', 'player_box', 'player_box', 'ratings_weekly', 'schedule']);
        expect(feed.calls.find((c) => c.query.category === 'passing')!.query.select).toBe('game_id,team_id,athlete_id,athlete_name,completions/passingAttempts,passingYards');
    });
    test.each([['fail', 'player_box'], ['fail', 'schedule'], ['empty', 'player_box'], ['empty', 'ratings_weekly']] as const)('%s %s is an outage, not held', async (how, table) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed[how] = [table];
        const { page, held } = await open('/yards');
        expect(page).toContain('id="yards-unavailable"');
        expect(held).toBe(false);
    });
    test('a new season without ratings yet says when it starts', async () => {
        feed.empty = ['ratings_weekly'];
        feed.edit = (table, rows) => (table === 'schedule' ? rows.map((g) => ({ ...g, completed: g.week < 2 })) : rows);
        const { page, held } = await open('/yards');
        expect(page).toContain('id="yards-empty"');
        expect(held).toBe(false);
    });
});
