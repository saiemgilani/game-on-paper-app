// ACC-2026-0273: FBS freshman classes by position and home state (/recruiting). Every number is held to a second calculation in Python over
// the same real rosters (test/fixtures/README.md, cfb-freshman-classes.json.gz, which also records how ESPN's player ids agree).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreeColumns } from './helpers/plusLock';
import { CACHE_KEY_PARAMS } from '../src/utils/cacheKey';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Packed = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-freshman-classes.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as {
    /** the teams whose class can't be counted */
    left: number[]; total: number;
    /** team id and new freshmen */
    teams: [number, number][];
    /** state, new freshmen, and those at a school in the state */
    states: [string, number, number][];
    abroad: number; noHome: number; texasQb: number;
    ohio: { n: number; positions: [string, number][] };
};
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, (p as Packed).rows.map((r) => Object.fromEntries((p as Packed).columns.map((c, i) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as string[] };
const answer = (source: Row, name: string, query: Row = {}) => {
    const table = source.schema === 'ncaa_mfb' ? `ncaa_${query.season}` : name === 'rosters' ? `espn_${query.season}` : name;
    feed.calls.push(table);
    if (feed.fail.includes(table)) throw new Error('down');
    return feed.empty.includes(table) ? [] : DATA[table] ?? [];
};
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: Row, table: string, query: Row) => answer(source, table, query),
    ingestStamp: async () => '2026-12-23T22:21:00Z',
}));

const { FRESHMAN_GROUPS, freshmanBoard, freshmanClasses, freshmanPick } = await import('../src/utils/freshmanClasses');
const { prepareFreshmanClasses } = await import('../src/routes/freshmanClasses');
const { default: Page } = await import('../src/components/teamtools/FreshmanClasses.astro');

const states = new Map(DATA.team_info.map((t) => [t.team_id, t.state]));
const fbs = DATA.team_summaries.map((t) => ({ id: t.team_id, name: t.pos_team, state: states.get(t.team_id) ?? null }));
const classes = freshmanClasses(DATA.ncaa_2026 as any, DATA.ncaa_2025 as any, DATA.espn_2026 as any, fbs);
/** The NCAA's lists alone: Colorado State, Kansas State and Kentucky give too few classes, and 14 others too few hometowns. */
const alone = freshmanClasses(DATA.ncaa_2026 as any, DATA.ncaa_2025 as any, [], fbs);
const board = (q = '', c = classes) => freshmanBoard(c, freshmanPick(new URLSearchParams(q), c.teams));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });

async function at(path: string, locals: Row = {}) {
    const cache: Row[] = [];
    const astro = { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
    const props = await prepareFreshmanClasses(astro);
    const h = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
    return { h, props, astro, held: cache.some((c) => c && c.maxAge > 0) };
}
const shown = (h: string) => h.replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const part = (h: string, id: string) => { const from = h.indexOf(`id="${id}"`); if (from < 0) return null; const tag = /<(\w+)[^<]*$/.exec(h.slice(0, from))![1]; return h.slice(h.lastIndexOf('<', from), h.indexOf(`</${tag}>`, from)); };
const rowsOf = (h: string, id: string) => (part(h, id)!.split('<tbody')[1].match(/<tr[\s\S]*?<\/tr>/g) ?? []).map(shown);
const clean = (h: string) => expect(shown(h)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);

describe('who counts as a new freshman', () => {
    test('every team has the class the second calculation gives', () => {
        expect(classes.players).toHaveLength(oracle.total);
        expect(board().teams.map((t) => [t.id, t.n]).sort((a, b) => a[0] - b[0])).toEqual(oracle.teams);
    });
    test('a team with an incomplete roster is left out and named, not counted low or high', () => {
        expect(classes.left.map((t) => t.id)).toEqual(oracle.left);
        // without ESPN's classes three teams can't be counted
        expect(alone.left.map((t) => t.name)).toEqual(['Colorado State', 'Kansas State', 'Kentucky']);
        expect(alone.players.some((p) => [36, 2306, 96].includes(p.team))).toBe(false);
        // Memphis listed 82 players in 2023, so its 2024 redshirts would look new
        const memphis = freshmanClasses(DATA.memphis_2024 as any, DATA.memphis_2023 as any, [], fbs.filter((t) => t.id === 235));
        expect(DATA.memphis_2023).toHaveLength(82);
        expect([memphis.players.length, memphis.teams.length, memphis.left[0].id]).toEqual([0, 0, 235]);
    });
    test('every position on the rosters has a group, except the few with none listed', () => {
        const none = classes.players.filter((p) => p.group === null).length;
        expect(none).toBeLessThan(10);
        expect(board().positions.reduce((n, p) => n + p.n, 0)).toBe(oracle.total - none);
    });
});

describe('hometowns and names', () => {
    const one = (now: Row, last: Row[] = []) => freshmanClasses(
        [...DATA.ncaa_2026.filter((r) => r.team_name === now.team_name && r.player_class !== 'Fr.'), now] as any,
        [...DATA.ncaa_2025.filter((r) => r.team_name === now.team_name), ...last] as any, [], fbs).players;
    const georgia = DATA.ncaa_2026.find((r) => /, Georgia$/.test(r.hometown ?? ''))!;
    test('a state written in full is that state', () => {
        expect(georgia.hometown).toBe('Warner Robins, Georgia');
        expect(one({ ...georgia, player_class: 'Fr.' }).map((p) => p.home)).toEqual(['GA']);
    });
    test('a name on another roster is a transfer only from the same hometown', () => {
        const elsewhere = DATA.ncaa_2025.find((r) => r.team_name !== georgia.team_name && /, OH$/.test(r.hometown ?? ''))!, moved = { ...georgia, player_class: 'Fr.', player_name: elsewhere.player_name };
        expect(one({ ...moved, hometown: elsewhere.hometown }, [elsewhere])).toHaveLength(0);
        expect(one({ ...moved, hometown: 'Nowhere, OH' }, [elsewhere])).toHaveLength(1);
    });
});

describe('the board', () => {
    test('home states and the share who stayed match', () => {
        const b = board();
        expect([...b.byState].sort((x, y) => (x[0] < y[0] ? -1 : 1))).toEqual(oracle.states.map(([code, n]) => [code, n]));
        for (const s of b.states) {
            const [, n, stay] = oracle.states.find((o) => o[0] === s.code)!;
            // Alaska, D.C. and others have no FBS school; Air Force lists too few hometowns to judge Colorado
            if (s.stayed === null) expect(s.code === 'CO' || stay === 0, s.code).toBe(true);
            else expect(s.stayed, s.code).toBeCloseTo(stay / n, 10);
        }
        expect(b.states.filter((s) => s.stayed === null).map((s) => s.code).sort()).toEqual(['AK', 'CO', 'DC', 'MT', 'NH', 'RI', 'SD']);
        expect([b.abroad, b.noHome]).toEqual([oracle.abroad, oracle.noHome]);
        expect(b.total).toBe([...b.byState.values()].reduce((x, y) => x + y, 0) + b.abroad + b.noHome);
    });
    test('each table ignores the pick it lists and keeps the others', () => {
        const b = board('group=qb&state=tx&team=194'), all = board();
        expect(b.positions.find((p) => p.group === 'OL')!.average).toBeCloseTo(classes.players.filter((p) => p.group === 'OL' && p.home === 'TX').length / classes.teams.length, 10);
        expect(b.teams.reduce((n, t) => n + t.n, 0)).toBe(oracle.texasQb);
        expect(b.teams.every((t) => t.n > 0)).toBe(true);
        expect([...b.byState.values()].reduce((x, y) => x + y, 0)).toBeLessThanOrEqual(1);
        const ohio = board('team=194');
        expect(ohio.total).toBe(oracle.ohio.n);
        const n = Object.fromEntries(oracle.ohio.positions);
        expect(ohio.positions.map((p) => [p.group, p.n])).toEqual([['QB', n.QB], ['RB', n.RB], ['WR', n.WR], ['TE', n.TE], ['OL', n.OL], ['DL', n.DE + n.DT], ['LB', n.LB], ['DB', n.CB + n.S], ['ST', n.K + n.LS]]);
        expect(ohio.teams).toEqual(all.teams);
    });
    test('level teams share a rank, in every order', () => {
        for (const sort of ['size', 'home', 'qb']) {
            const { teams } = board(`sort=${sort}`), v = (t: (typeof teams)[number]) => (sort === 'size' ? t.n : sort === 'home' ? t.home ?? -1 : t.groups.QB);
            for (const t of teams) expect(t.rank, `${sort} ${t.name}`).toBe(1 + teams.filter((o) => v(o) > v(t)).length);
        }
    });
    test('a team that lists few hometowns has no in-state share', () => {
        const airForce = board().teams.find((t) => t.id === 2005)!;
        expect(airForce.n).toBeGreaterThan(0);
        expect(airForce.home).toBeNull();
        expect(board().teams.filter((t) => t.home === null)).toHaveLength(1);
        expect(board('', alone).teams.filter((t) => t.home === null)).toHaveLength(14);
    });
    test('the summary holds back the same shares the tables do', () => {
        for (const q of ['team=2005', 'state=CO', 'state=DC', 'state=AK&group=QB']) expect(board(q).stayed, q).toBeNull();
        expect(board('state=TX').stayed).toBeCloseTo(board().states.find((s) => s.code === 'TX')!.stayed!, 10);
        // BYU's own list has one hometown for 34 freshmen; a school left out would read as players who left Kentucky
        for (const q of ['team=252', 'state=UT', 'state=KY']) { expect(board(q, alone).stayed, q).toBeNull(); expect(board(q).stayed, q).not.toBeNull(); }
    });
    test('an address nobody offers reads as no pick, and every parameter is in the cache key', () => {
        expect(freshmanPick(new URLSearchParams('group=ATH&state=ZZ&team=999999&sort=stars'), classes.teams)).toEqual({ group: null, state: null, team: null, sort: 'size' });
        // the order can't be a column the picks take away
        expect(freshmanPick(new URLSearchParams('group=QB&sort=wr'), classes.teams).sort).toBe('size');
        expect(freshmanPick(new URLSearchParams('state=TX&sort=home'), classes.teams).sort).toBe('size');
        for (const p of ['season', 'group', 'state', 'team', 'sort']) expect(CACHE_KEY_PARAMS.has(p), p).toBe(true);
    });
});

describe('the page', () => {
    test('shows the totals, the map and every team, and names no player', async () => {
        const { h, held } = await at('/recruiting');
        clean(h);
        expect(held).toBe(true);
        expect(shown(part(h, 'freshman-summary')!)).toBe(`138 FBS teams have ${oracle.total.toLocaleString('en-US')} new freshmen, or 25.6 a team. Of those with a listed hometown, ${Math.round((100 * oracle.states.reduce((n, s) => n + s[2], 0)) / (oracle.total - oracle.noHome))}% stayed in their home state.`);
        const map = shown(part(h, 'freshman-map')!);
        for (const [code, n] of oracle.states) expect(map, code).toContain(`${code} ${n}`);
        expect(rowsOf(h, 'freshman-teams')).toHaveLength(138);
        expect(rowsOf(h, 'freshman-states')).toHaveLength(12);
        expect(rowsOf(h, 'freshman-positions')).toHaveLength(FRESHMAN_GROUPS.length);
        expect(shown(part(h, 'freshman-note')!)).not.toContain('Left out');
        const text = shown(h), names = DATA.ncaa_2026.filter((r) => r.player_class === 'Fr.').map((r) => r.player_name as string);
        expect(names.filter((n) => n.length > 8 && text.includes(n))).toEqual([]);
        expect(feed.calls.sort()).toEqual(['espn_2026', 'ncaa_2025', 'ncaa_2026', 'team_info', 'team_summaries']);
    });
    test('one team, one position and one state', async () => {
        const team = await at('/recruiting?team=194');
        clean(team.h);
        expect(shown(part(team.h, 'freshman-summary')!)).toContain(`Ohio State has ${oracle.ohio.n} new freshmen. The average FBS team has 25.6.`);
        expect(part(team.h, 'freshman-states')).toBeNull();
        expect(part(team.h, 'freshman-teams')).toContain('table-active');
        const qb = await at('/recruiting?group=QB&state=TX');
        clean(qb.h);
        expect(shown(part(qb.h, 'freshman-summary')!)).toContain(`138 FBS teams have ${oracle.texasQb} new freshmen at QB from Texas`);
        expect(shown(part(qb.h, 'freshman-teams')!.split('<tbody')[0])).toBe('Team Freshmen');
        // a link keeps the other picks
        expect(part(qb.h, 'freshman-map')).toMatch(/href="\/recruiting\?group=QB&(amp;|#38;)?state=FL"/);
        // which of a team's Texans are in Texas is not a question
        expect(shown(part((await at('/recruiting?team=251&state=TX')).h, 'freshman-summary')!)).toMatch(/^Texas has \d+ new freshmen from Texas\. The average FBS team has \d\.\d\.$/);
        const none = await at('/recruiting?group=ST&state=AK');
        clean(none.h);
        expect(shown(part(none.h, 'freshman-summary')!)).toBe('138 FBS teams have no new freshmen on special teams from Alaska.');
        expect(none.h).not.toContain('id="freshman-teams');
    });
    test('a failed read is a 503 nobody caches; a season without rosters says so', async () => {
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const table of ['ncaa_2026', 'ncaa_2025', 'espn_2026', 'team_summaries', 'team_info']) {
            feed.fail = [table];
            const r = await at('/recruiting');
            expect([r.astro.response.status, r.held], table).toEqual([503, false]);
            expect(r.h).toContain('id="freshman-unavailable"');
        }
        feed.fail = [];
        for (const table of ['ncaa_2025', 'espn_2026', 'team_info']) { feed.empty = [table]; expect((await at('/recruiting')).astro.response.status, table).toBe(503); }
        expect(quiet).toHaveBeenCalledTimes(8);
        feed.empty = ['ncaa_2026'];
        const r = await at('/recruiting');
        expect([r.astro.response.status, r.held]).toEqual([200, false]);
        expect(r.h).toContain('id="freshman-empty"');
    });
});

test('once Plus opened, a reader without it: the five largest classes by size, whatever the address picks', async () => {
    const free = await at('/recruiting?group=qb&state=ga&team=61', PLUS_OPEN), whole = await at('/recruiting');
    checkFreeColumns(free.h, whole.h, 'freshman-plus', 'freshman-teams', 5, ['Team', 'Freshmen']);
    for (const id of ['freshman-map', 'freshman-positions', 'freshman-states', 'freshman-state']) expect(free.h, id).not.toContain(`id="${id}"`);
    expect(free.held).toBe(true);
    expect(shown(part(free.h, 'freshman-summary')!)).toBe(shown(part(whole.h, 'freshman-summary')!));
});
