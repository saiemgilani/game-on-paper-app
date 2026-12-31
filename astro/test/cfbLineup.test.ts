// Lineups from real seasons (/ballot 'cfb-award-ballot', /all-time-roster 'cfb-all-time-roster'), conference membership (/conferences/history,
// 'cfb-conference-history') and the kneel-out calculator (/kneel, 'football-kneel-out'), on the rows in test/fixtures/README.md,
// cfb-lineup.json.gz. `oracle` is a second calculation with polars; its conferences come from the schedule, not from the table the page reads.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-lineup.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as { ballot: Record<string, [string, number][]>; uga_qb: [string, number, number][]; changes: number; sec: [number, number, number] };
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, p.rows.map((r: unknown[]) => Object.fromEntries(p.columns.map((c: string, i: number) => [c, r[i]])))]));
const feed = { fail: [] as string[], empty: [] as string[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        if (feed.fail.includes(table)) throw new Error('down');
        if (feed.empty.includes(table)) return [];
        const same = ['season', 'team_id', 'pos_team_id', 'position_group'].filter((k) => query[k] !== undefined);
        return DATA[table].filter((r) => same.every((k) => String(r[k]) === query[k]) && (!query.season__gte || r.season >= Number(query.season__gte)));
    },
}));
const { SLOTS, decodeLineup, encodeLineup, fill, place, spots } = await import('../src/utils/lineup');
const { conferenceHistory, joinerRanks, stayText } = await import('../src/utils/conferenceHistory');
const { KNEEL_START, clock, decodeKneel, encodeKneel, kneelPlan, mostKneeled } = await import('../src/utils/kneelOut');
const { prepareAllTimeRoster, prepareBallot, prepareConferenceHistory } = await import('../src/routes/lineup');
const { default: BallotPage } = await import('../src/components/teamtools/AwardBallot.astro');
const { default: RosterPage } = await import('../src/components/teamtools/AllTimeRoster.astro');
const { default: ConferencePage } = await import('../src/components/teamtools/ConferenceHistory.astro');
const { default: KneelPage } = await import('../src/components/teamtools/KneelOutPage.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string) {
    const cache: Row[] = [];
    return { cache, astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
const html = async (Page: unknown, props: unknown, path: string) =>
    withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);
const CLEAN = /NaN|undefined|null|Infinity/;

describe('the ballot', async () => {
    const props = await prepareBallot(request('/ballot?season=2025').astro);
    const options = props.options!;
    test('the leaders at each position match the second calculation', () => {
        for (const [group, leaders] of Object.entries(oracle.ballot)) {
// by the number, since two receivers tie for third; everyone second-counted is on the list
            expect(options[group].slice(0, 3).map((c) => Number(c.line.split(' ')[0].replace(',', ''))), group).toEqual(leaders.map(([, v]) => (group === 'P' ? Number(v.toFixed(1)) : v)));
            for (const [name] of leaders) expect(options[group].map((c) => c.name)).toContain(name);
        }
        expect(options.QB[0].line).toMatch(/^4,044 yards, \d+ TD, \d+ INT$/);
        expect(Object.values(options).every((o) => o.length <= 20 && new Set(o.map((c) => c.key)).size === o.length)).toBe(true);
    });
    test('every position has its spots, and defenders only from 2023', async () => {
        const list = spots(props.groups);
        expect(list).toHaveLength(SLOTS.reduce((n, s) => n + s.count, 0));
        expect([list[1].label, list[0].label]).toEqual(['Running back 1', 'Quarterback']);
        expect(options.DL.length).toBeGreaterThan(0);
        const old = await prepareBallot(request('/ballot?season=2022').astro);
        expect(old.groups).toEqual(['QB', 'RB', 'WR', 'TE', 'K', 'P']);
    });
    test('a player holds one spot: choosing him again moves him', () => {
        const list = spots(props.groups), [a, b] = options.RB;
        let l = list.map(() => null) as (string | null)[];
        l = place(l, 1, a.key);
        l = place(l, 2, b.key);
        l = place(l, 1, b.key);
        expect([l[1], l[2]]).toEqual([b.key, a.key]);
        expect(place(l, 1, null)[1]).toBeNull();
    });
    test('the leaders fill what is open, and a link round-trips', () => {
        const list = spots(props.groups);
        const mine = place(list.map(() => null), 0, options.QB[2].key);
        const full = fill(mine, list, options);
        expect(full[0]).toBe(options.QB[2].key);
        expect(new Set(full).size).toBe(list.length);
        expect(decodeLineup(encodeLineup(full), list, options)).toEqual(full);
        expect(decodeLineup(null, list, options).every((k) => k === null)).toBe(true);
        // a stranger, and the same player twice, leave their spots open
        const bad = [...full]; bad[0] = '1'; bad[2] = bad[1];
        expect(decodeLineup(encodeLineup(bad), list, options).map((k) => k === null).slice(0, 3)).toEqual([true, false, true]);
    });
    test('the page', async () => {
        const h = await html(BallotPage, props, '/ballot?season=2025');
        const text = shown(h);
        expect(h).toContain('data-flag="cfb-award-ballot"');
        expect(h).toMatch(/<h1[^>]*>\d{4} All-America Ballot Builder<\/h1>/);
        expect(text).toContain(`0 of ${spots(props.groups).length} spots filled.`);
        expect(text).toContain('Drew Mestemaker, North Texas: 4,044 yards');
        expect(text).not.toMatch(CLEAN);
        expect((h.match(/<select id="spot-[^>]*>/g) ?? []).every((s) => / disabled/.test(s))).toBe(true);
    });
    test('no players yet and a failed read are not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const early = request('/ballot');
        feed.empty = Object.keys(DATA);
        expect([(await prepareBallot(early.astro)).options, held(early.cache)]).toEqual([undefined, false]);
        feed.empty = []; feed.fail = ['usage_tackles'];
        const down = request('/ballot?season=2025');
        expect((await prepareBallot(down.astro)).options).toBeNull();
        expect([down.astro.response.status, held(down.cache)]).toEqual([503, false]);
    });
});

describe('the all-time roster', () => {
    test("one team's best seasons since 2014, a player's years apart", async () => {
        const { astro, cache } = request('/all-time-roster?team=61');
        const props = await prepareAllTimeRoster(astro);
        expect(held(cache)).toBe(true);
        expect(props.options!.QB.slice(0, 3).map((c) => [c.name, c.season])).toEqual(oracle.uga_qb.map(([name, season]) => [name, season]));
        const beck = props.options!.QB.filter((c) => c.name === 'Carson Beck');
        expect(new Set(beck.map((c) => c.key)).size).toBe(beck.length);
        // two of his seasons still fill one spot only
        const list = spots(props.groups);
        const l = place(place(list.map(() => null), 0, beck[0].key), 0, beck[1].key);
        expect(l.filter(Boolean)).toEqual([beck[1].key]);
        const h = await html(RosterPage, props, '/all-time-roster?team=61');
        expect(h).toContain('data-flag="cfb-all-time-roster"');
        expect(h).toMatch(/<h1[^>]*>\w[^<]* Historic Roster Builder<\/h1>/);
        expect(shown(h)).toContain('Stetson Bennett IV, 2022: 3,827 yards');
        expect(shown(h)).not.toMatch(CLEAN);
        expect(props.groups).not.toContain('LB');
    });
    test('a team with no rows and a failed read are not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const none = request('/all-time-roster?team=2');
        const props = await prepareAllTimeRoster(none.astro);
        expect(props.team!.id).toBe('2');
        // the fixture holds 2025's leaders of every team, so this one is short a table: an outage, never half a roster
        expect(props.options === null || props.options === undefined).toBe(true);
        expect(held(none.cache)).toBe(false);
        feed.fail = ['team_summaries'];
        const down = request('/all-time-roster');
        expect(shown(await html(RosterPage, await prepareAllTimeRoster(down.astro), '/all-time-roster'))).toContain('unavailable right now');
    });
});

describe('conference membership', () => {
    const h = conferenceHistory(DATA.team_summaries as any)!;
    const moved = (name: string) => h.moves.filter((m) => m.name === name).map((m) => [m.season, m.from, m.to]);
    test("the changes match the schedule's own conferences", () => {
        // the second count joins one season to the next, so it can't see the one team that changed while sitting out 2020
        const across = h.moves.filter((m) => m.from && m.to);
        expect(across.length).toBe(oracle.changes + 1);
        expect(moved('UConn')).toContainEqual([2021, 'American Athletic', 'FBS Independents']);
        const sec = joinerRanks(h.moves, 'SEC')!;
        expect([sec.teams, sec.before, sec.after].map((v) => Math.round(v * 1e6) / 1e6)).toEqual(oracle.sec);
    });
    test('the five rows with a wrong conference make no move', () => {
        for (const name of ['Florida State', 'LSU', 'North Carolina', 'South Carolina']) expect(moved(name), name).toEqual([]);
        expect(moved('Navy')).toEqual([[2015, 'FBS Independents', 'American Athletic']]);
    });
    test('a new name for the same league is not a move, and Notre Dame was in the ACC for 2020', () => {
        expect(moved('Oregon').map((m) => m[0])).toEqual([2024]);
        expect(moved('Cincinnati')).toEqual([[2023, 'American Athletic', 'Big 12'], [2005, 'Conference USA', 'Big East']]);
        expect(moved('Notre Dame')).toEqual([[2021, 'ACC', 'FBS Independents'], [2020, 'FBS Independents', 'ACC']]);
        expect(h.conferences).not.toContain('Pac-10');
        const nd = h.members.get('ACC')!.find((m) => m.name === 'Notre Dame')!;
        expect([nd.stays, nd.seasons]).toEqual([[[2020, 2020]], 1]);
    });
    test('new and departed teams, and the text of a stay', () => {
        expect(moved('UAB')).toEqual([[2023, 'Conference USA', 'American Athletic'], [2017, null, 'Conference USA'], [2015, 'Conference USA', null]]);
        expect([stayText([[2004, 2010], [2014, 2026]], 2026), stayText([[2020, 2020]], 2026)]).toEqual(['2004 to 2010, 2014 on', '2020']);
        expect(conferenceHistory([])).toBeNull();
    });
    test('the page, one conference at a time', async () => {
        const { astro, cache } = request('/conferences/history?conference=Big%20East');
        const props = await prepareConferenceHistory(astro);
        expect([props.conference, held(cache)]).toEqual(['Big East', true]);
        const page = await html(ConferencePage, props, '/conferences/history?conference=Big%20East');
        expect(page).toContain('data-flag="cfb-conference-history"');
        expect(shown(page)).toContain('Last played football in 2012');
        expect(shown(page)).not.toMatch(CLEAN);
        const sec = await prepareConferenceHistory(request('/conferences/history?conference=nope').astro);
        expect(sec.conference).toBe('SEC');
        expect(shown(await html(ConferencePage, sec, '/conferences/history'))).toContain('16 members in 2026, 16 since 2004.');
    });
    test('a failed read is not held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = ['team_summaries'];
        const { astro, cache } = request('/conferences/history');
        const props = await prepareConferenceHistory(astro);
        expect([props.history, astro.response.status, held(cache)]).toEqual([null, 503, false]);
        expect(shown(await html(ConferencePage, props, '/conferences/history'))).toContain('unavailable right now');
    });
});

describe('kneeling it out', () => {
    test('by hand: first down, no timeouts, stopped at 2:00', () => {
        // 2:00 snap, 1:58, 1:19 snap, 1:17, 0:38 snap, 0:36, out before a fourth
        const plan = kneelPlan({ seconds: 120, down: 1, timeouts: 0, running: false });
        expect(plan.left).toBe(0);
        expect(plan.steps.map((s) => [s.down, clock(s.snap), clock(s.whistle), s.after])).toEqual([[1, '2:00', '1:58', 'runs'], [2, '1:19', '1:17', 'runs'], [3, '0:38', '0:36', 'runs']]);
    });
    test('the chart: 41 seconds less for each down gone or timeout left', () => {
        expect([0, 1, 2, 3].map((t) => clock(mostKneeled(1, t)))).toEqual(['2:00', '1:26', '0:47', '0:08']);
        expect([1, 2, 3, 4].map((d) => clock(mostKneeled(d, 0)))).toEqual(['2:00', '1:24', '0:43', '0:02']);
        for (const d of [1, 2, 3, 4]) for (const t of [1, 2, 3]) expect(mostKneeled(d, t)).toBeLessThanOrEqual(mostKneeled(d, t - 1));
    });
    test('the clock stops at 2:00 once, and a running clock burns up to 39 seconds first', () => {
        const over = kneelPlan({ seconds: 150, down: 1, timeouts: 0, running: false });
        expect(over.steps.filter((s) => s.after === 'two-minute')).toHaveLength(1);
        expect(over.left).toBeGreaterThan(0);
        expect(kneelPlan({ seconds: 159, down: 1, timeouts: 0, running: true }).steps[0].snap).toBe(120);
        expect(kneelPlan({ seconds: 30, down: 4, timeouts: 0, running: true })).toEqual({ left: 0, steps: [] });
        expect(kneelPlan({ seconds: 30, down: 4, timeouts: 1, running: true }).left).toBe(28);
    });
    test('the defense never does worse by having a timeout, at any clock', () => {
        for (let s = 1; s <= 300; s++) for (const down of [1, 2, 3, 4]) for (const running of [false, true]) {
            const left = [0, 1, 2, 3].map((timeouts) => kneelPlan({ seconds: s, down, timeouts, running }).left);
            expect(left, `${s} ${down} ${running}`).toEqual([...left].sort((a, b) => a - b));
        }
    });
    test('links and the page', async () => {
        const state = { seconds: 95, down: 2, timeouts: 3, running: true };
        expect(decodeKneel(encodeKneel(state))).toEqual(state);
        for (const bad of [null, '', '0-1-0-0', '301-1-0-0', '90-5-0-0', '90-1-4-0', '90-1-0-2']) expect(decodeKneel(bad)).toEqual(KNEEL_START);
        const h = await html(KneelPage, {}, '/kneel');
        expect(h).toContain('data-flag="football-kneel-out"');
        expect(h).toContain('<title>Kneel Down Clock Calculator | Game on Paper</title>');
        expect(h).toMatch(/<h1[^>]*>Kneel Down Clock Calculator<\/h1>/);
        expect(shown(h)).not.toContain('Kneel It Out');
        expect(shown(h)).toContain('The team with the ball is ahead. Can they kneel on every down they have left until the game is over?');
        expect(shown(h)).toContain('No. Kneeling leaves');
        expect(shown(h)).toMatch(/1st 2:00 1:26 0:47 0:08/);
        expect(shown(h)).not.toMatch(CLEAN);
    });
});

test('once Plus opened, a reader without it builds one team from five players a spot', async () => {
    const path = '/all-time-roster?team=61', r = request('/all-time-roster?team=333');
    r.astro.locals = { ...PLUS_OPEN };
    const props = await prepareAllTimeRoster(r.astro), all = await prepareAllTimeRoster(request(path).astro);
    checkFreePart(await html(RosterPage, props, path), await html(RosterPage, all, path), 'roster-builder-plus');
    expect([props.team!.id, props.teams]).toEqual(['61', []]);
    for (const [spot, list] of Object.entries(props.options!)) expect(list.map((c) => c.key)).toEqual(all.options![spot].slice(0, 5).map((c) => c.key));
    expect(all.options!.QB.length).toBeGreaterThan(5);
    expect(held(r.cache)).toBe(true);
});
