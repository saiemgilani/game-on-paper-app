// /nfl/coordinators ('nfl-coordinators') on real rows of nfl.coordinator_seasons (test/fixtures/README.md, nfl-coordinators.json).
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { coordinatorTTL } from '../src/resources/nflCoordinators';
import { coordinatorCheck } from '../src/resources/sdv/coachChecks';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(readFileSync(new URL('./fixtures/nfl-coordinators.json', import.meta.url)).toString()) as { columns: string[]; rows: unknown[][] };
const ROWS: Row[] = raw.rows.map((r) => Object.fromEntries(raw.columns.map((c, i) => [c, r[i]])));

test('unit pairs sharing a team abbreviation under different IDs get a short retry', () => {
    const first = ROWS[0];
    const unit = ROWS.filter(r => r.team_id === first.team_id && r.season === first.season);
    const conflict = unit.map(r => ({ ...r, team_id: Number(r.team_id) + 10000 }));
    const ttl = (data: Row[]) => coordinatorTTL({ data: data as Parameters<typeof coordinatorTTL>[0]['data'] });
    expect(ttl(unit)).toBe(86400);
    expect(ttl([...unit, ...conflict])).toBe(60);
    expect(ttl([...conflict, ...unit])).toBe(60);
});

const feed = { fail: false, rows: ROWS, calls: [] as { table: string; query: Row }[] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail) throw new Error('down');
        return feed.rows;
    },
    sdvIngestStamp: async () => '2026-12-26T22:21:00Z',
}));
const { COORDINATOR_COLUMNS, COORDINATOR_MODEL, coordinatorCareers, coordinatorsPath, expectedEpa, seasonUnits } = await import('../src/utils/nflCoordinators');
const { prepareCoordinators } = await import('../src/routes/nflCoordinators');
const { default: Page } = await import('../src/components/teamtools/Coordinators.astro');
const { isPlusPlayerPath } = await import('../src/utils/plus');
const { CACHE_KEY_PARAMS } = await import('../src/utils/cacheKey');

const LAUNCHED = { flagOverrides: { 'nfl-coordinators': true, 'gop-plus': true } };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = false; feed.rows = ROWS; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });
function request(path: string, locals: Row = {}) {
    const cache: Row[] = [];
    return { cache, astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { ...locals }, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any };
}
async function open(path: string, locals: Row = {}) {
    const { astro, cache } = request(path, locals), props = (await prepareCoordinators(astro))!;
    const page = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'nfl', ...locals } as any }));
    const text = page.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/\s+/g, ' ');
    expect(text).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
    return { props, page, text, status: astro.response.status, held: cache.some((v) => v.maxAge > 0) };
}
const order = (page: string) => [...page.matchAll(/<tr data-team="(\w+)"/g)].map((m) => m[1]);

describe('a season', () => {
    test('rating links keep the side and season and expose the active order', async () => {
        const { page, text } = await open('/nfl/coordinators?side=defense&season=2025&sort=rating');
        expect(text).toContain('lower adjusted EPA allowed per play');
        expect(page.match(/aria-sort="ascending"/g)).toHaveLength(1);
        const link = page.match(/href="([^"]+)" aria-label="Change, most improved first"/)![1];
        const next = await open(link.replaceAll('&amp;', '&'));
        expect(next.props).toMatchObject({ side: 'defense', sort: 'change', board: { season: 2025 } });
        expect(next.page.match(/aria-sort="descending"/g)).toHaveLength(1);
        const locked = await open('/nfl/coordinators', LAUNCHED);
        expect(locked.page).not.toContain('aria-label="Vs. Expected');
        expect(locked.page).toContain('aria-label="Rank, best unit first"');
    });

    test('opens on the newest season\'s offenses, best against expectations first, one row a team', async () => {
        const { page, text, held } = await open('/nfl/coordinators');
        const want = ROWS.filter((r) => r.season === 2026 && r.side === 'offense').sort((a, b) => b.above_expected - a.above_expected);
        expect(order(page)).toEqual([...new Set(want.map((r) => r.team))]);
        expect(text).toContain('2026 NFL Offensive Coordinators');
        expect(held).toBe(true);
        expect(feed.calls).toEqual([{ table: 'coordinator_seasons', query: { select: COORDINATOR_COLUMNS, limit: '5000' } }]);
        expect(COORDINATOR_COLUMNS.split(',')).toEqual(raw.columns);
    });
    test('a job that changed hands lists both, in order, with their weeks', async () => {
        const { page } = await open('/nfl/coordinators');
        const la = page.slice(page.indexOf('data-team="LAC"')).split('</tr>')[0];
        expect(la.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')).toMatch(/Mike McDaniel weeks 1-13 .*Shane Day weeks 14-15/);
    });
    test('a unit nobody is listed for says who the head coach was', async () => {
        const { text } = await open('/nfl/coordinators?season=2024');
        expect(text).toContain('None listed Head coach Kyle Shanahan');
    });
    test('each order sorts by its own number, and a defense that allows less is better', async () => {
        for (const [sort, key] of [['rating', 'rating'], ['change', 'change'], ['above', 'above_expected']] as const) {
            const units = seasonUnits(ROWS as any, 2026, 'defense', sort).map((u) => (u.row as Row)[key]);
            expect(units).toEqual([...units].sort((a, b) => b - a));
        }
        const best = seasonUnits(ROWS as any, 2026, 'defense', 'rating').map((u) => u.row.adj_epa);
        expect(best).toEqual([...best].sort((a, b) => a - b));
    });
    test('the expected number is on the scale of the unit\'s own', () => {
        for (const r of ROWS as any[]) {
            const want = expectedEpa(r);
            if (r.above_expected === null) expect(want).toBeNull();
            else expect(Math.sign(r.side === 'offense' ? r.adj_epa - want! : want! - r.adj_epa)).toBe(Math.sign(r.above_expected));
        }
    });
    test('a season with nothing before it has dashes, not zeros', async () => {
        const { props, page } = await open('/nfl/coordinators?season=2002&side=defense');
        expect(props.board).toMatchObject({ kind: 'season', season: 2002 });
        expect(page.match(/>—</g)).toHaveLength(3);
    });
    test('a publication gap cannot substitute another season or cache an empty ranking', async () => {
        for (const missing of [ROWS.filter(r => r.season !== 2024), ROWS.filter(r => r.season !== 2024 || r.side !== 'defense')]) {
            feed.rows = missing;
            const { props, text, status, held } = await open('/nfl/coordinators?season=2024&side=defense');
            expect([status, held, props.board]).toEqual([503, false, null]);
            expect(text).toContain('No 2024 defense rankings are available');
            expect(text).not.toContain('2026 NFL Defensive Coordinators');
        }
    });
    test('a single missing unit shortens both caches and keeps the other units available', async () => {
        const ttl = () => coordinatorTTL({ data: feed.rows as Parameters<typeof coordinatorTTL>[0]['data'] });
        expect(ttl()).toBe(86400);
        const unit = ROWS.find(r => r.season === 2024 && r.side === 'offense')!;
        feed.rows = ROWS.filter(r => r.season !== unit.season || r.side !== unit.side || r.team_id !== unit.team_id);
        expect(ttl()).toBe(60);
        const { astro, cache } = request('/nfl/coordinators?season=2024&side=defense');
        expect((await prepareCoordinators(astro))?.board).toMatchObject({ kind: 'season', season: 2024 });
        expect(cache.at(-1)).toMatchObject({ maxAge: 60, swr: 0 });
    });
    test('a vacant unit cannot simultaneously have a credit or an assignment', () => {
        const vacant = ROWS.find(r => r.coach_name === null)!;
        const named = ROWS.find(r => r.coach_id && r.share === 1)!;
        const filled = { ...vacant, coach_id: named.coach_id, coach_name: named.coach_name, share: 1 };
        for (const data of [[...ROWS, filled], [filled, ...ROWS], ROWS.map(r => r === vacant ? { ...r, share: 0.5 } : r)]) {
            expect(coordinatorTTL({ data: data as Parameters<typeof coordinatorTTL>[0]['data'] })).toBe(60);
        }
    });
    test('the two past units with weeks nobody is named for count as complete, and no other gap does', () => {
        const ttl = (rows: Row[]) => coordinatorTTL({ data: rows as Parameters<typeof coordinatorTTL>[0]['data'] });
        const credit = (season: number, team: string, side: string) => ROWS.filter(r => r.season === season && r.team === team && r.side === side).reduce((sum, r) => sum + r.share, 0);
        expect(credit(2022, 'IND', 'offense')).toBeCloseTo(16 / 17);
        expect(credit(2023, 'CHI', 'defense')).toBeCloseTo(2 / 17);
        expect(ttl(ROWS)).toBe(86400);
        // a lost row or another share in one of the two, and a gap in any other past unit
        const colts = ROWS.find(r => r.season === 2022 && r.team === 'IND' && r.weeks === '1-8')!;
        const full = ROWS.find(r => r.season === 2023 && r.team === 'KC' && r.share === 1)!;
        expect(ttl(ROWS.filter(r => r !== colts))).toBe(60);
        expect(ttl(ROWS.map(r => r === colts ? { ...r, share: 0.5 } : r))).toBe(60);
        expect(ttl(ROWS.map(r => r === colts ? { ...r, weeks: '10-18' } : r))).toBe(60);
        const interim = ROWS.find(r => r.season === 2022 && r.team === 'IND' && r.weeks === '10-18')!;
        const swapped = ROWS.map(r => r === colts ? { ...r, weeks: interim.weeks } : r === interim ? { ...r, weeks: colts.weeks } : r);
        expect(ttl(swapped)).toBe(60);
        expect(ttl([...ROWS].reverse())).toBe(86400);
        expect(ttl(ROWS.map(r => r === full ? { ...r, share: 0.5 } : r))).toBe(60);
    });
    test('a full share cannot hide overlapping weeks in a change of coordinator', async () => {
        const late = ROWS.find(r => r.season === 2026 && r.team === 'LAC' && r.weeks === '14-15')!;
        const ttl = (rows: Row[]) => coordinatorTTL({ data: rows as Parameters<typeof coordinatorTTL>[0]['data'] });
        for (const weeks of ['13-15', '14-19', '15-14', 'shared', null]) {
            feed.rows = ROWS.map(r => r === late ? { ...r, weeks } : r);
            expect(ttl(feed.rows)).toBe(60);
            expect(ttl([...feed.rows].reverse())).toBe(60);
        }
        // Swapping the two shares preserves both the week ranges and the
        // total. Six of seven games cannot fit into weeks 14 and 15.
        const early = ROWS.find(r => r.season === 2026 && r.team === 'LAC' && r.weeks === '1-13')!;
        const swapped = ROWS.map(r => r === late ? { ...r, share: early.share } : r === early ? { ...r, share: late.share } : r);
        expect(ttl(swapped)).toBe(60);
        expect(ttl([...swapped].reverse())).toBe(60);
        const sameUnit = (r: Row) => r.season === late.season && r.team === late.team && r.side === late.side;
        expect(ttl(ROWS.map(r => sameUnit(r) ? { ...r, share: 0.5 } : r))).toBe(60);
        // A regular season has a bye. An apparent 17/18 + 1/18 split cannot be correct.
        const noBye = ROWS.map(r => r === early ? { ...r, weeks: '1-17', share: 17 / 18 }
            : r === late ? { ...r, weeks: '18', share: 1 / 18 } : r);
        expect(ttl(noBye)).toBe(60);
        expect(ttl([...noBye].reverse())).toBe(60);
        expect(ttl(noBye.map(r => r.weeks === '1-17' ? { ...r, share: 16 / 17 }
            : r.weeks === '18' ? { ...r, share: 1 / 17 } : r))).toBe(ttl(ROWS));
        const undated = ROWS.map(r => sameUnit(r) ? { ...r, weeks: 'shared' } : r);
        expect(ttl(undated)).toBe(60);
        const halves = undated.map(r => sameUnit(r) ? { ...r, share: 0.5 } : r);
        expect(ttl(halves)).toBe(ttl(ROWS));
        expect(ttl(halves.map(r => sameUnit(r) ? { ...r, coach_id: late.coach_id } : r))).toBe(60);
        feed.rows = ROWS.map(r => r === late ? { ...r, weeks: '13-15' } : r);
        const path = '/nfl/coordinators?season=2026';
        expect((await open(path)).text).toContain('Incomplete coordinator credits');
        const { astro, cache } = request(path);
        await prepareCoordinators(astro);
        expect(cache.at(-1)).toMatchObject({ maxAge: 60, swr: 0 });
    });
    test('season rows distinguish known open weeks from incomplete publication', async () => {
        expect((await open('/nfl/coordinators?season=2022')).text).toContain('No coordinator listed for week 9');
        const path = '/nfl/coordinators?season=2023&side=defense';
        expect((await open(path)).text).toContain('No coordinator listed after week 2');
        const bears = ROWS.find(r => r.season === 2023 && r.team === 'CHI' && r.side === 'defense')!;
        feed.rows = ROWS.map(r => r === bears ? { ...r, weeks: '3-4' } : r);
        expect(coordinatorTTL({ data: feed.rows as Parameters<typeof coordinatorTTL>[0]['data'] })).toBe(60);
        const moved = (await open(path)).text;
        expect(moved).toContain('Incomplete coordinator credits');
        expect(moved).not.toContain('No coordinator listed after week 2');
        feed.rows = ROWS.map(r => r === bears ? { ...r, share: null } : r);
        expect((await open(path)).text).toContain('Incomplete coordinator credits');
        feed.rows = ROWS.map(r => r === bears ? { ...r, coach_name: null, coach_id: null, share: null } : r);
        expect(coordinatorTTL({ data: feed.rows as Parameters<typeof coordinatorTTL>[0]['data'] })).toBe(60);
    });
    test('an incomplete shared job or a missing ID keeps the unit visible and retries its credit', async () => {
        const shared = ROWS.find(r => r.share === 0.5)!;
        const path = `/nfl/coordinators?season=${shared.season}&side=${shared.side}`;
        for (const rows of [ROWS.filter(r => r !== shared), ROWS.map(r => r === shared ? { ...r, coach_id: null } : r)]) {
            feed.rows = rows;
            expect(coordinatorTTL({ data: rows as Parameters<typeof coordinatorTTL>[0]['data'] })).toBe(60);
            const { astro, cache } = request(path);
            expect((await prepareCoordinators(astro))?.board?.kind).toBe('season');
            expect(cache.at(-1)).toMatchObject({ maxAge: 60, swr: 0 });
        }
        const { page, text, status } = await open(path);
        expect(status).toBe(200);
        expect(text).toContain(shared.coach_name);
        expect(page).not.toContain('>' + shared.coach_name + '</a>');
    });
    test('switching sides from an unpublished offense keeps the requested season', async () => {
        feed.rows = ROWS.filter(r => r.season <= 2025 && (r.season !== 2024 || r.side === 'defense'));
        const { page, status, props } = await open('/nfl/coordinators?season=2024');
        expect([status, props.seasons[0], props.missingSeason]).toEqual([503, 2025, 2024]);
        expect(page).toContain('<option selected disabled>2024 unavailable</option>');
        const defense = page.match(/<option value="([^"]+)">Defensive Coordinators<\/option>/)?.[1].replaceAll('&amp;', '&');
        expect(defense).toBe('/nfl/coordinators?side=defense&season=2024');
        const recovered = await open(defense!);
        expect(recovered.status).toBe(200);
        expect(recovered.props).toMatchObject({ side: 'defense', board: { kind: 'season', season: 2024 } });
    });
    test('an unknown season, side or order falls back to the default view', async () => {
        const { props } = await open('/nfl/coordinators?season=1950&side=kicking&sort=nope');
        expect(props).toMatchObject({ side: 'offense', sort: 'above', board: { kind: 'season', season: 2026 } });
    });
});

describe('coordinators over several seasons', () => {
    test('missing expectations keep career unit ratings without a bogus comparison', async () => {
        feed.rows = ROWS.map(r => r.coach_name === 'Steve Spagnuolo' ? { ...r, above_expected: null, expected: null } : r);
        const { page, props } = await open('/nfl/coordinators?view=all&side=defense');
        expect(props.board?.kind === 'all' && props.board.people[0]).toMatchObject({ name: 'Steve Spagnuolo', seasons: 8, rated: 0, above: null });
        expect(page).not.toMatch(/NaN|0 of 0/);
    });
    test('needs three seasons, counts part of a season as part, and is not a ranking', async () => {
        const people = coordinatorCareers(ROWS as any, 'defense');
        expect(people.map((p) => p.name)).toContain('Steve Spagnuolo');
        expect(people[0]).toMatchObject({ name: 'Steve Spagnuolo', seasons: 8, first: 2019, last: 2026 });
        const spags = ROWS.filter((r) => r.coach_name === 'Steve Spagnuolo');
        expect(people[0].above).toBeCloseTo(spags.reduce((n, r) => n + r.above_expected, 0) / 8, 10);
        expect(people.every((p) => p.seasons >= 3)).toBe(true);
        expect([...people].sort((a, b) => b.seasons - a.seasons)).toEqual(people);
        const { page, text } = await open('/nfl/coordinators?view=all&side=defense');
        expect(page).toContain('aria-sort="descending"');
        expect(text).toContain('In order of seasons, not a ranking.');
        expect(text).toContain('have not helped predict the next season');
        expect(page).not.toMatch(/hulk-bg-level/);
    });
    test('the page says a record does not carry over because the held-out seasons say so', () => {
        for (const side of Object.values(COORDINATOR_MODEL.sides)) {
            expect(side.passed).toBe(true);
            expect(side.record.passed).toBe(false);
        }
    });
    test('one coordinator has a page of seasons, and an unknown one is a 404', async () => {
        const id = ROWS.find((r) => r.coach_name === 'Eric Bieniemy')!.coach_id;
        const { page, text } = await open(`/nfl/coordinators?coach=${id}`);
        expect(page).toMatch(/aria-label="\d{4} NFL offense coordinators"/);
        expect(page).toContain('aria-sort="descending"');
        expect(text).toContain("Eric Bieniemy's Seasons as an NFL Coordinator");
        for (const r of ROWS.filter((x) => x.coach_id === id)) expect(text).toContain(String(r.season));
        expect(await prepareCoordinators(request('/nfl/coordinators?coach=nobody').astro)).toBeUndefined();
    });
});

describe('Plus and failures', () => {
    test('a reader without Plus gets the first five units, their ranks and names, and no paid number reaches the page', async () => {
        for (const path of ['/nfl/coordinators', '/nfl/coordinators?sort=change', '/nfl/coordinators?sort=above&side=defense', '/nfl/coordinators?season=2025']) {
            const { astro } = request(path, LAUNCHED), props = (await prepareCoordinators(astro))!;
            const units = props.board!.kind === 'season' ? props.board!.units : [];
            expect(units.length).toBeGreaterThan(0);
            expect(units.length).toBeLessThanOrEqual(5);
            for (const r of units.flatMap((u) => [u.row, ...u.people])) expect([r.talent, r.talent_rank, r.expected, r.above_expected, r.change]).toEqual([null, null, null, null, null]);
            expect(units.map((u) => u.row.rank)).toEqual(units.map((u) => u.row.rank).toSorted((a, b) => a! - b!));
            const { page, text } = await open(path, LAUNCHED);
            expect(page).toContain('id="coordinators-plus"');
            expect(page).toMatch(/\d{4}(?: \(Plus\))?<\/option>\s*<option[^>]*>All seasons \(Plus\)/);
            expect(text).not.toMatch(/Vs\. Expected|Talent |Change\b/);
            expect(props.sort).toBe('rating');
        }
    });
    test('a Plus reader gets them', async () => {
        const { page, text } = await open('/nfl/coordinators', { ...LAUNCHED, plus: { email: 'a@b.c' } });
        expect(page).not.toContain('id="coordinators-plus"');
        expect(text).toContain('Vs. Expected');
    });
    test('the middleware reads the entitlement here, and every parameter is in the cache key', () => {
        expect(isPlusPlayerPath('/nfl/coordinators', (f) => f === 'nfl-coordinators')).toBe(true);
        expect(isPlusPlayerPath('/nfl/coordinators', () => false)).toBe(false);
        for (const k of new URL(coordinatorsPath({ side: 'defense', season: 2025, sort: 'change', coach: 'x' }), 'https://x').searchParams.keys()) expect(CACHE_KEY_PARAMS.has(k), k).toBe(true);
        expect(CACHE_KEY_PARAMS.has('view')).toBe(true);
    });
    test('a failed, empty or cut read is a 503 nobody caches', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const set of [() => { feed.fail = true; }, () => { feed.rows = []; }, () => { feed.rows = Array.from({ length: 5000 }, () => ROWS[0]); }]) {
            feed.fail = false; feed.rows = ROWS; set();
            const { text, status, held } = await open('/nfl/coordinators');
            expect([status, held]).toEqual([503, false]);
            expect(text).toContain('temporarily unavailable');
        }
    });
});

test('a coordinator ID needs a display name but a vacant assignment remains valid', () => {
    const identified = ROWS.find(r => r.coach_id !== null)!;
    const vacant = ROWS.find(r => r.coach_id === null && r.coach_name === null)!;
    expect(coordinatorCheck({ count: 1, next: null, data: [vacant] })).toBe(true);
    for (const coach_name of [null, ' ']) {
        expect(coordinatorCheck({ count: 1, next: null, data: [{ ...identified, coach_name }] })).toBe(false);
    }
});

test('historical and talent ranks are positive whole places when published', () => {
    const check = (data: Row[]) => coordinatorCheck({ data, count: data.length, next: null });
    expect(check(ROWS)).toBe(true);
    for (const key of ['last_rank', 'talent_rank']) {
        const row = ROWS.find(r => r[key] != null)!;
        for (const rank of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) expect(check([{ ...row, [key]: rank }])).toBe(false);
        expect(check([{ ...row, [key]: null }])).toBe(true);
    }
});

test('unit credit reconciles to the published rating after independent five-place rounding', () => {
    const row = ROWS.find(r => r.expected != null && Math.abs(r.rating - r.expected - r.above_expected) > 0.000009)!;
    const check = (patch: Row) => coordinatorCheck({ count: 1, next: null, data: [{ ...row, ...patch }] });
    expect(check({})).toBe(true);
    expect(check({ above_expected: null, expected: null })).toBe(true);
    expect(check({ above_expected: null })).toBe(false);
    expect(check({ expected: null })).toBe(false);
    expect(check({ above_expected: row.above_expected + 0.00004 })).toBe(false);
});

test('shared coordinators cannot disagree on a unit rating or count twice', () => {
    const page = { data: ROWS, count: ROWS.length, next: null };
    expect(coordinatorCheck(page)).toBe(true);
    expect(coordinatorCheck({ ...page, next: 'more' })).toBe(false);
    expect(coordinatorCheck({ ...page, data: [...ROWS, ROWS[0]], count: ROWS.length + 1 })).toBe(false);
    const split = ROWS.find(r => r.share === 0.5)!;
    const changed = ROWS.map(r => r === split ? { ...r, rating: r.rating + 1 } : r);
    expect(coordinatorCheck({ ...page, data: changed })).toBe(false);
});

describe('publication integrity across coordinator seasons', () => {
    const current = ROWS.find(r => r.team === 'KC' && r.season === 2022 && r.side === 'offense')!;
    const vacancy = ROWS.find(r => !r.coach_name)!;
    const ttl = (row: Row, patch: Row) => coordinatorTTL({
        data: ROWS.map(r => r === row ? { ...r, ...patch } : r).reverse() as Parameters<typeof coordinatorTTL>[0]['data'],
    });
    const accepted = (patch: Row) => coordinatorCheck({ count: 1, next: null, data: [{ ...current, ...patch }] });

    test('a unit rank must be an NFL place even when the prior season is absent', () => {
        expect(accepted({})).toBe(true);
        for (const key of ['rank', 'last_rank', 'talent_rank']) {
            for (const rank of [-1, 0, 1.5, 33]) expect(accepted({ [key]: rank })).toBe(false);
        }
    });
    test('assignment labels cannot reinterpret a string as interim status or a number as weeks', () => {
        for (const patch of [{ is_interim: 'false' }, { weeks: 1 }, { weeks: ' ' }, { head_coach: ['Andy Reid'] }]) {
            expect(accepted(patch)).toBe(false);
        }
    });
    test('a vacant unit cannot certify weeks or an interim coach', () => {
        expect(ttl(vacancy, {})).toBe(86400);
        expect(ttl(vacancy, { weeks: '1-8' })).toBe(60);
        expect(ttl(vacancy, { is_interim: true })).toBe(60);
    });
    test('both units of one team must carry the same seasonal team code', () => {
        expect(ttl(current, { team: vacancy.team })).toBe(60);
    });
    test('the previous rank and change reconcile to the same team and side regardless of feed order', () => {
        expect(ttl(current, {})).toBe(86400);
        expect(ttl(current, { last_rank: current.last_rank + 1 })).toBe(60);
        expect(ttl(current, { change: current.change + 0.00004 })).toBe(60);
    });
});
