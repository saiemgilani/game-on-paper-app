// ACC-2026-0566, 0568, 0570 and 0571: results against talent, where players come from, role changes and the team page's strip, on real
// rows of the published 2026 college tables (test/fixtures/README.md, cfb-program-boards.json.gz). Each board is held to a second
// calculation of the same rule, written in Python over the same rows (`oracle`).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreeColumns, checkFreePart } from './helpers/plusLock';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Packed = { columns: string[]; rows: unknown[][] };
type Change = [id: string, recent: number, before: number, recentGames: number, beforeGames: number];
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-program-boards.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as {
    talent: { n: number; slope: number; r2: number; over: [number, number][] };
    hometowns: Record<string, { inst: number; near: number; known: number }>;
    roles: Record<'carries' | 'targets', { up: Change[]; down: Change[] }>;
};
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, (p as Packed).rows.map((r) => Object.fromEntries((p as Packed).columns.map((c, i) => [c, r[i]])))]));

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[], portal: [] as Row[] };
const answer = (table: string, query: Row = {}) => {
    feed.calls.push({ table, query });
    if (feed.fail.includes(table)) throw new Error('down');
    return feed.empty.includes(table) ? [] : DATA[table] ?? [];
};
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => answer(table, query),
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
    retrieveTeamSeasonPercentiles: async () => [],
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamCoachSeasons: async () => [],
    retrieveTeamSchedule: async (_y: unknown, id: string) => {
        try { return { events: answer('games').filter((g) => [g.home_id, g.away_id].map(String).includes(String(id))), failed: false }; } catch { return { events: [], failed: true }; }
    },
}));
vi.mock('../src/resources/sdv/teamPanels', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv/teamPanels')>()),
    retrieveTeamRatingsWeekly: async (_y: unknown, id: string) => { try { return answer('ratings_weekly').filter((r) => String(r.team_id) === String(id)); } catch { return null; } },
}));
vi.mock('../src/resources/portalTotals', async (orig) => ({
    ...(await orig<typeof import('../src/resources/portalTotals')>()),
    retrievePortalRows: async () => { answer('portal_entries'); return feed.portal; },
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Georgia', name: 'Bulldogs', color: '500000', alternateColor: 'ffffff' }),
}));

const { talentResults } = await import('../src/utils/talentResults');
const { hometowns, hometownSort, milesBetween, sortHometowns } = await import('../src/utils/hometowns');
const { roleChanges, roleKind } = await import('../src/utils/roleChanges');
const { kickoffText, pulseGame, pulseMaxAge, pulseRating, PULSE_MAX_AGE } = await import('../src/utils/teamPulse');
const { prepareHometowns, prepareRoles, prepareTalent } = await import('../src/routes/programBoards');
const { loadTeamProfile } = await import('../src/routes/teamProfile');
const { default: Talent } = await import('../src/components/teamtools/TalentResults.astro');
const { default: Homes } = await import('../src/components/teamtools/Hometowns.astro');
const { default: Roles } = await import('../src/components/teamtools/RoleChanges.astro');
const { default: TeamRoute } = await import('../src/components/routes/TeamProfileRoute.astro');
const { default: Pulse } = await import('../src/components/team/TeamPulse.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const portal = (from: string | null, to: string | null) => ({ position: 'WR', from_school: from, to_school: to, status_norm: to ? 'committed' : 'entered', entered_at: '2026-12-10T12:00:00Z' });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; feed.portal = []; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

function request(path: string, params: Row = {}, locals: Row = {}) {
    const cache: Row[] = [];
    return { astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: any, props: unknown, path = '/') =>
    withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const clean = (h: string) => expect(shown(h)).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const held = (c: Row[]) => c.some((v) => v.maxAge > 0);

describe('results against talent', () => {
    test('the line, its fit and every team agree with the second calculation', () => {
        const b = talentResults(DATA.team_talent as any, DATA.team_summaries as any)!;
        expect(b.teams).toHaveLength(oracle.talent.n);
        expect(b.share).toBeCloseTo(oracle.talent.r2, 6);
        const mine = new Map(b.teams.map((t) => [t.id, t]));
        for (const [id, over] of oracle.talent.over) expect(mine.get(id)!.over).toBeCloseTo(over, 5);
        expect(b.teams.map((t) => t.id).slice(0, 5)).toEqual(oracle.talent.over.slice(0, 5).map(([id]) => id));
        const [low, high] = [...b.teams].sort((x, y) => x.talent - y.talent).filter((_, i, a) => i === 0 || i === a.length - 1);
        expect((high.expected - low.expected) / (high.talent - low.talent)).toBeCloseTo(oracle.talent.slope, 8);
    });
    test('a talent of zero is a missing number, so that team is left out', () => {
        const id = oracle.talent.over[0][0];
        const zeroed = DATA.team_talent.map((r) => (Number(r.team_id) === id ? { ...r, talent_composite: 0 } : r));
        expect(talentResults(zeroed as any, DATA.team_summaries as any)!.teams.some((t) => t.id === id)).toBe(false);
        expect(talentResults([], DATA.team_summaries as any)).toBeNull();
    });
    test('the page lists each team once and names the ones with no talent number', async () => {
        const { astro, cache } = request('/talent');
        const props = await prepareTalent(astro);
        const page = await html(Talent, props, '/talent');
        expect(page.match(/<tr data-team="/g)).toHaveLength(oracle.talent.n);
        expect(props.missing.length).toBe(DATA.team_summaries.filter((r) => r.net_adj_epa !== null).length - oracle.talent.n);
        if (props.missing.length) expect(shown(page)).toContain(props.missing[0]);
        expect(held(cache)).toBe(true);
        clean(page);
    });
});

describe('hometowns', () => {
    const teams = DATA.team_info.map((t) => ({ team_id: Number(t.team_id), name: String(t.team_id) }));
    const board = () => hometowns(2026, DATA.rosters as any, DATA.team_info as any, teams);
    test('in-state counts and the share within 350 miles agree with the second calculation', () => {
        const h = board();
        expect(h.teams).toHaveLength(12);
        for (const t of h.teams) {
            const o = oracle.hometowns[t.id];
            expect(t.home).toBe(o.inst);
            expect(t.nearShare).toBeCloseTo(o.near / o.known, 6);
        }
        expect([...h.byState.values()].reduce((a, b) => a + b, 0) + h.international).toBe(h.players);
    });
    test('miles: Athens, Georgia to Atlanta is about 60', () => {
        expect(milesBetween([33.95, -83.375], [33.749, -84.388])).toBeGreaterThan(58);
        expect(milesBetween([33.95, -83.375], [33.749, -84.388])).toBeLessThan(62);
    });
    test('no distance is given for a season with too few mapped hometowns, and sorting by it falls back', () => {
        expect(hometowns(2016, DATA.rosters as any, DATA.team_info as any, teams).teams.every((t) => t.nearShare === null)).toBe(true);
        expect(hometownSort('near', 2016)).toBe('home');
        expect(hometownSort('near', 2026)).toBe('near');
        const order = sortHometowns(board().teams, 'near').map((t) => t.nearShare!);
        expect(order).toEqual([...order].sort((a, b) => b - a));
    });
    test('a state on the map opens that state, an unknown one opens none', async () => {
        const { astro } = request('/hometowns?state=ga');
        const props = await prepareHometowns(astro);
        expect(props.state).toBe('GA');
        const page = await html(Homes, props, '/hometowns?state=ga');
        expect(page).toContain('id="hometown-state"');
        expect(page).toContain('id="hometown-map"');
        clean(page);
        expect((await prepareHometowns(request('/hometowns?state=constructor').astro)).state).toBeNull();
    });
    test('one team colours the map with its own players', async () => {
        const props = await prepareHometowns(request('/hometowns?team=61').astro);
        expect(props.team?.id).toBe(61);
        expect(await html(Homes, props, '/hometowns?team=61')).toMatch(new RegExp(`Georgia: ${oracle.hometowns['61'].inst} players`));
    });
});

describe('role changes', () => {
    const teams = new Set(DATA.team_info.map((t) => Number(t.team_id)));
    test.each(['carries', 'targets'] as const)('%s: both lists agree with the second calculation', (kind) => {
        const b = roleChanges(DATA.adv_player_usage as any, DATA.schedule as any, teams, kind);
        for (const side of ['up', 'down'] as const) {
            expect(oracle.roles[kind][side].length).toBeGreaterThan(5);
            expect(new Set(b[side].map((r) => r.playerId))).toEqual(new Set(oracle.roles[kind][side].map(([id]) => id)));
            const mine = new Map(b[side].map((r) => [r.playerId, r]));
            for (const [id, recent, before, rg, bg] of oracle.roles[kind][side]) {
                const r = mine.get(id)!;
                expect(r.recent).toBeCloseTo(recent, 5);
                expect(r.before).toBeCloseTo(before, 5);
                expect([r.recentGames, r.beforeGames]).toEqual([rg, bg]);
            }
        }
    });
    test('targets are not offered for a season whose plays leave the target out', () => {
        expect(roleKind('targets', 2024)).toBe('carries');
        expect(roleKind('targets', 2026)).toBe('targets');
        expect(roleKind('anything', 2026)).toBe('carries');
    });
    test('the page shows both lists', async () => {
        const { astro, cache } = request('/roles');
        const page = await html(Roles, await prepareRoles(astro), '/roles');
        expect(page).toContain('id="roles-up"');
        expect(page).toContain('id="roles-down"');
        expect(page).toContain(`data-player="${oracle.roles.carries.up[0][0]}"`);
        expect(held(cache)).toBe(true);
        clean(page);
    });
});

describe('a failed read or an empty season', () => {
    test.each([
        ['/talent', prepareTalent, Talent, 'talent', 'team_talent', 'team_summaries'],
        ['/hometowns', prepareHometowns, Homes, 'hometowns', 'rosters', 'team_summaries'],
        ['/roles', prepareRoles, Roles, 'roles', 'adv_player_usage', 'adv_player_usage'],
    ] as const)('%s says so and is not held', async (path, prepare, Page, id, broken, empty) => {
        quiet();
        for (const [how, table, notice] of [['fail', broken, 'unavailable'], ['empty', empty, 'empty']] as const) {
            feed.fail = []; feed.empty = [];
            feed[how] = [table];
            const { astro, cache } = request(path);
            const page = await html(Page, await (prepare as any)(astro), path);
            expect(page).toContain(`id="${id}-${notice}"`);
            expect(held(cache)).toBe(false);
            clean(page);
        }
    });
    test('one table without rows while the others have them is a fault, not an empty season', async () => {
        const error = quiet();
        feed.empty = ['rosters'];
        const { astro } = request('/hometowns');
        expect((await prepareHometowns(astro)).towns).toBeNull();
        expect(error).toHaveBeenCalled();
    });
});

describe('the team page strip', () => {
    const NOW = Date.parse('2026-12-24T10:00:00Z');
    const of = (id: number) => DATA.games.filter((g) => [Number(g.home_id), Number(g.away_id)].includes(id)) as any;
    const weeks = (id: number) => DATA.ratings_weekly.filter((r) => Number(r.team_id) === id) as any;
    test('next game: the first one not played; last game: once nothing is scheduled', () => {
        // Georgia plays BYU on January 1; Arizona State lost its bowl to Washington on December 22
        expect(pulseGame(of(61), 61, NOW)).toMatchObject({ opponentId: 252, opponentRank: 8, side: 'vs.', neutral: true, result: null });
        expect(pulseGame(of(9), 9, NOW)).toMatchObject({ opponentId: 264, result: { won: false, pf: 23, pa: 41 } });
        // hours after kickoff without a final, the game is neither next nor last
        const [next] = of(61).filter((g: Row) => !g.completed);
        expect(pulseGame(of(61), 61, Date.parse(next.start_date) + 5 * 3600e3)!.result).not.toBeNull();
        expect(pulseGame([], 61, NOW)).toBeNull();
    });
    test('rating: against the week before the last counted game, so weeks off are not "no change"', () => {
        // Arizona State: rank 54 after 10 games (week 12), 67 after 11, and the weeks in between repeat it
        expect(pulseRating(weeks(9), 2026)).toMatchObject({ rank: 67, week: 15, fromRank: 54, fromWeek: 12 });
        expect(pulseRating(weeks(61), 2026)).toMatchObject({ rank: 2, week: 15, fromRank: 2, fromWeek: 13 });
        expect(pulseRating(weeks(9).slice(0, 1), 2026)?.fromRank ?? null).toBeNull();
        expect(pulseRating([], 2026)).toBeNull();
    });
    test('the page is held until the next game would be over, and never over six hours', () => {
        const game = pulseGame(of(61), 61, NOW)!, kick = Date.parse(game.kickoff);
        expect(pulseMaxAge(game, NOW)).toBe(PULSE_MAX_AGE);
        expect(pulseMaxAge(game, kick)).toBe(4 * 3600);
        expect(pulseMaxAge(game, kick + 4 * 3600e3)).toBe(60);
        expect(pulseMaxAge(null, NOW)).toBe(PULSE_MAX_AGE);
    });
    test('kickoff in Eastern time; a game with no time set gives its day', () => {
        expect(kickoffText('2027-01-01T21:00:00Z', false)).toBe('Fri, Jan 1, 4:00 PM ET');
        expect(kickoffText('2027-01-01T21:00:00Z', true)).toBe('Fri, Jan 1, time TBD');
    });
    test('drawn: a tie, one place, and a part with nothing to show left out', async () => {
        const game = pulseGame(of(9), 9, NOW)!;
        const page = await html(Pulse, { teamId: 9, pulse: { game: { ...game, result: { won: null, pf: 20, pa: 20 } }, portal: null, rating: { season: 2026, week: 9, rank: 4, net: 0.2, fromRank: 5, fromWeek: 8 } } });
        expect(shown(page)).toContain('T 20-20');
        expect(shown(page)).toContain('Up 1 place from week 8 to week 9');
        expect(page).not.toContain('id="pulse-portal"');
        clean(page);
        expect((await html(Pulse, { teamId: 9, pulse: { game: null, portal: null, rating: null } })).trim()).toBe('');
    });
    const ON = { flagOverrides: { 'cfb-team-pulse': true } };
    test('the way to the losses and gains by position is there only with its own flag', async () => {
        const draw = async (locals: Row) => container.renderToString(Pulse as any, {
            props: { teamId: 61, pulse: { game: null, rating: null, portal: { season: 2027, losses: 2, gains: 1, open: 1 } } } as any,
            request: new Request('https://gameonpaper.com/team/61'), locals: { league: 'cfb', ...locals } as any,
        });
        expect(await draw({ flagOverrides: { 'cfb-portal-team': true } })).toMatch(/href="\/portal\?season=2027&(amp;|#38;)?team=61"/);
        expect(await draw({})).not.toContain('team=61');
    });
    test('the route reads all three with the flag on, and none with it off or for the NFL', async () => {
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        // counts written by hand: only the two public totals are drawn
        feed.portal = [portal('Georgia', null), portal('Georgia', 'Alabama'), portal('Alabama', 'Georgia')];
        const on = request('/team/61', { id: '61' }, ON);
        const data = await loadTeamProfile(on.astro, 'cfb') as Row;
        expect(data.pulse.portal).toMatchObject({ season: 2027, losses: 2, gains: 1, open: 1 });
        expect(data.pulse.game.opponentId).toBe(252);
        expect(data.pulse.rating).toMatchObject({ rank: 2, fromRank: 2 });
        expect(on.cache.some((c) => c.maxAge === PULSE_MAX_AGE)).toBe(true);
        const page = await html(TeamRoute, data, '/team/61');
        expect(page.indexOf('id="team-pulse"')).toBeGreaterThan(page.indexOf('<h1'));
        expect(shown(page)).toContain('2 out, 1 in');
        for (const [locals, league] of [[{ flagOverrides: { 'cfb-team-pulse': false } }, 'cfb'], [ON, 'nfl']] as const) {
            feed.calls = [];
            const off = request('/team/61', { id: '61' }, locals);
            const plain = await loadTeamProfile(off.astro, league) as Row;
            expect(plain).not.toHaveProperty('pulse');
            if (league === 'cfb') expect(await html(TeamRoute, plain, '/team/61')).not.toContain('team-pulse');
            expect(feed.calls.filter((c) => ['games', 'ratings_weekly', 'portal_entries'].includes(c.table))).toEqual([]);
        }
    });
    test.each(['games', 'ratings_weekly', 'portal_entries'])('a failed %s read drops its part alone, and the page is not held', async (table) => {
        quiet();
        vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
        feed.portal = [portal('Georgia', 'Alabama')];
        feed.fail = [table];
        const { astro, cache } = request('/team/61', { id: '61' }, ON);
        const { pulse } = await loadTeamProfile(astro, 'cfb') as Row;
        expect([pulse.game, pulse.rating, pulse.portal].map((p) => p === null)).toEqual([table === 'games', table === 'ratings_weekly', table === 'portal_entries']);
        expect(cache.at(-1)?.maxAge ?? 0).toBe(0);
        expect(astro.response.headers.get('Cache-Control')).toBe('no-store');
    });
});

test('once Plus opened, a reader without it gets the first five role changes each way', async () => {
    const whole = await prepareRoles(request('/roles').astro), r = request('/roles', {}, PLUS_OPEN), free = await prepareRoles(r.astro);
    checkFreePart(await html(Roles, free, '/roles'), await html(Roles, whole, '/roles'), 'roles-plus');
    const ids = (list: Row[]) => list.map((p) => [p.team, p.player]);
    for (const way of ['up', 'down'] as const) {
        expect(whole.boards![way].length).toBeGreaterThan(5);
        expect(ids(free.boards![way])).toEqual(ids(whole.boards![way]).slice(0, 5));
    }
    expect(held(r.cache)).toBe(true);
});

test('once Plus opened, the team strip keeps its game and rating, and its portal count is a card where there is one', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-28T17:00:00Z'), toFake: ['Date'] });
    const r = request('/team/61', { id: '61' }, { flagOverrides: { ...PLUS_OPEN.flagOverrides, 'cfb-team-pulse': true } });
    feed.portal = [portal('Georgia', null)];
    const data = await loadTeamProfile(r.astro, 'cfb') as Row;
    expect(data.pulse.portal).toBeNull();
    expect(data.pulse.rating).not.toBeNull();
    const page = await html(TeamRoute, data, '/team/61');
    expect(page).toContain('id="pulse-plus"');
    expect(page).not.toContain('id="pulse-portal"');
    expect(page).not.toContain('/charts/team-epa');
    // before the portal season has a row there is nothing behind a card
    feed.portal = [];
    const early = await loadTeamProfile(request('/team/61', { id: '61' }, { flagOverrides: { ...PLUS_OPEN.flagOverrides, 'cfb-team-pulse': true } }).astro, 'cfb') as Row;
    expect(early.portalLocked).toBe(false);
    expect(await html(TeamRoute, early, '/team/61')).not.toContain('id="pulse-plus"');
});

test('hometowns once Plus opened, without it: the whole map, the first five teams by in-state share, and nothing picked', async () => {
    const path = '/hometowns', whole = await html(Homes, await prepareHometowns(request(path).astro), path);
    const props = await prepareHometowns(request('/hometowns?state=ga&team=61&sort=states', {}, PLUS_OPEN).astro), free = await html(Homes, props, path);
    checkFreeColumns(free, whole, 'hometowns-plus', 'hometown-teams', 5, ['Team', 'In state']);
    expect([props.state, props.team, props.sort]).toEqual([null, null, 'home']);
    const map = (h: string) => h.split('id="hometown-map"')[1].split('</svg>')[0];
    expect(map(free)).toBe(map(whole));
    expect(free).not.toMatch(/id="hometown-(team|sort)"/);
});
