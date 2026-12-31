// ACC-2026-0604, 0568, 0567 and 0605: NFL Draft picks by college, coaches against their talent, high schools, and awards. The first three
// run on real rows of the published tables (test/fixtures/README.md, cfb-pipeline.json.gz), held to a second calculation in Python over the
// same rows or, for a pick's school, to the roster that carries the same player id. The awards are the shipped file against known totals.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN, checkFreeColumns } from './helpers/plusLock';
import { nameKey } from '../src/utils/officialBox';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Packed = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-pipeline.json.gz', import.meta.url))).toString()) as Record<string, any>;
const oracle = raw.oracle as {
    /** picks by draft */
    years: [number, number][];
    /** `year-pick` to the team id of the roster his player id is on */
    rosterTeam: Record<string, number>;
    /** the 2026 draft by home state */
    homes: Record<string, number>;
    /** coach, seasons, average distance, seasons above, average talent rank, average result rank, last season */
    coaches: [string, number, number, number, number, number, number][];
    /** players and FBS players, 2025 */
    highSchools: Record<string, [number, number]>;
    /** the 2026 picks whose name is on their school's packed roster to the letter */
    exactPicks: number[];
};
const DATA: Record<string, Row[]> = Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'oracle').map(([k, p]) =>
    [k, (p as Packed).rows.map((r) => Object.fromEntries((p as Packed).columns.map((c, i) => [c, r[i]])))]));

/** ESPN's ids of the Senior Bowl, Shrine Bowl and like teams. */
const ALL_STARS = new Set([3144, 3145, 3146, 3147, 3193, 3194, 125290, 125291]);

const feed = { fail: [] as string[], empty: [] as string[], calls: [] as { table: string; query: Row }[] };
const answer = (source: Row, name: string, query: Row = {}) => {
    const table = name === 'rosters' ? (source.schema === 'ncaa_mfb' ? 'ncaa_rosters' : 'home_rosters') : name;
    feed.calls.push({ table, query });
    if (feed.fail.includes(table)) throw new Error('down');
    if (feed.empty.includes(table) || (table.endsWith('_rosters') && String(query.season) !== '2025')) return [];
    const rows = DATA[table], on = ['season', 'division'].filter((k) => query[k] !== undefined && rows[0] && k in rows[0]);
    return rows.filter((r) => on.every((k) => String(r[k]) === String(query[k])));
};
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: Row, table: string, query: Row) => answer(source, table, query),
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
    ingestStamp: async () => '2026-12-23T22:21:00Z',
}));

const { DRAFT_FIRST_YEAR, draftHomes, draftPicks, draftSchools, draftSpan, filterPicks, lastCollege, picksByYear, schoolTotals } = await import('../src/utils/draftPipeline');
const { coachTalent, COACH_MIN_SEASONS } = await import('../src/utils/coachTalent');
const { collegesOf, findHighSchools, highSchoolKey, highSchools } = await import('../src/utils/highSchools');
const { HONORS, ALL_AMERICA, allAmericaSeasons, allAmericaTeam, allAmericaTotals, bySchool, honorSchools, honorsPick, schoolHonors, winners } = await import('../src/utils/honors');
const { prepareDraft } = await import('../src/routes/draftPipeline');
const { prepareCoachTalent, prepareTalentPicks, talentView } = await import('../src/routes/coachTalent');
const { prepareTalent } = await import('../src/routes/programBoards');
const { prepareHighSchools } = await import('../src/routes/highSchools');
const { default: Draft } = await import('../src/components/teamtools/DraftPipeline.astro');
const { default: Coaches } = await import('../src/components/teamtools/CoachTalent.astro');
const { default: Talent } = await import('../src/components/teamtools/TalentResults.astro');
const { default: Schools } = await import('../src/components/teamtools/HighSchools.astro');
const { default: Honors } = await import('../src/components/teamtools/Honors.astro');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = []; feed.calls = []; });
afterEach(() => { vi.restoreAllMocks(); });

function request(path: string) {
    const cache: Row[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: any, props: unknown, path = '/') =>
    withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
const shown = (h: string) => h.replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
/** One element's markup, by id. */
const part = (h: string, id: string) => { const at = h.indexOf(`id="${id}"`); if (at < 0) return null; const tag = /<(\w+)[^<]*$/.exec(h.slice(0, at))![1]; return h.slice(at, h.indexOf(`</${tag}>`, at)); };
const rowsOf = (h: string, id: string) => (part(h, id)!.split('<tbody')[1].match(/<tr[\s\S]*?<\/tr>/g) ?? []).map(shown);
const clean = (h: string) => expect(shown(h)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);
const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});
const held = (cache: Row[]) => cache.some((c) => c && c.maxAge > 0);
const refused = (r: ReturnType<typeof request>) => { expect(r.astro.response.status).toBe(503); expect(r.astro.response.headers.get('Retry-After')).toBe('60'); expect(held(r.cache)).toBe(false); };

const colleges = draftSchools(DATA.team_info as any);
const picks = draftPicks(DATA.players as any, colleges);

describe('NFL Draft picks by college', () => {
    test('holds every pick of every draft once', () => {
        expect(oracle.years).toHaveLength(2026 - DRAFT_FIRST_YEAR + 1);
        for (const [year, n] of oracle.years) {
            const own = picks.filter((p) => p.year === year);
            expect(own, `${year}`).toHaveLength(n);
            expect(new Set(own.map((p) => p.pick)).size, `${year}`).toBe(n);
        }
        expect(picks.every((p, i) => i === 0 || picks[i - 1].year > p.year || (picks[i - 1].year === p.year && picks[i - 1].pick < p.pick))).toBe(true);
    });
    test("a pick's school is the one whose roster he was on the season before", () => {
        // 28 are on an all-star game's roster, which names no school
        const real = Object.entries(oracle.rosterTeam).filter(([, team]) => !ALL_STARS.has(team));
        expect(real).toHaveLength(1500);
        const off = real.filter(([key, team]) => picks.find((p) => `${p.year}-${p.pick}` === key)?.school?.id !== team);
        // Kaden Prather and Tyre West: the draft list names no college
        expect(off.map(([key]) => key).sort()).toEqual(['2025-240', '2026-222']);
    });
    test('every college of the list is a school we know, and every position has a group', () => {
        // seven Canadian or closed programs, and three whose program ended or was renamed: counted, but with no page to link
        expect([...new Set(picks.filter((p) => p.school && !colleges.byId.has(p.school.id ?? -1)).map((p) => p.school!.name))].sort()).toEqual(['Bethel College (Tenn.)', 'Humboldt State',
            'Manitoba (Canada)', 'McGill', 'Nebraska-Omaha', 'Regina', "St. Paul's College", 'Stillman College', 'University of British Columbia', 'Western Ontario']);
        expect(picks.filter((p) => p.group === null).map((p) => p.position)).toEqual([]);
    });
    test('the first college listed is the last one attended', () => {
        expect(lastCollege('Colorado; Jackson State University')).toBe('Colorado');
        expect(lastCollege('NA')).toBeNull();
        expect(lastCollege(null)).toBeNull();
        expect(picks.find((p) => p.name === 'Travis Hunter')!.school!.name).toBe('Colorado');
    });
    test('school totals add up, and level schools share a rank', () => {
        const last5 = filterPicks(picks, { from: 2022, to: 2026, group: null, rounds: null, school: null }), totals = schoolTotals(last5);
        expect(totals.reduce((n, t) => n + t.picks, 0)).toBe(last5.filter((p) => p.school).length);
        for (const t of totals) {
            expect(t.first + t.early + t.late).toBe(t.picks);
            expect(Object.values(t.groups).reduce((a, b) => a + b, 0)).toBe(t.picks);
            expect(t.rank).toBe(1 + totals.filter((o) => o.picks > t.picks || (o.picks === t.picks && (o.first > t.first || (o.first === t.first && o.early > t.early)))).length);
        }
    });
    test('home states match the count by player id', () => {
        const homes = draftHomes(DATA.home_rosters as any), by: Record<string, number> = {};
        for (const p of picks) if (p.year === 2026 && p.espnId) { const h = homes.byPlayer.get(p.espnId); if (h) by[h.state] = (by[h.state] ?? 0) + 1; }
        expect(by).toEqual(oracle.homes);
    });
    test('the address picks one draft or a run of them', () => {
        expect(draftSpan(null, 2026)).toEqual({ span: '2026', from: 2026, to: 2026 });
        expect(draftSpan('last5', 2026)).toEqual({ span: 'last5', from: 2022, to: 2026 });
        expect(draftSpan('all', 2026)).toEqual({ span: 'all', from: 2008, to: 2026 });
        for (const bad of ['2007', '2027', '1e3', 'x']) expect(draftSpan(bad, 2026).span).toBe('2026');
    });
    test('the page lists the schools and the map for the newest draft', async () => {
        const r = request('/draft'), view = await prepareDraft(r.astro);
        expect(held(r.cache)).toBe(true);
        const h = await html(Draft, { view }, '/draft');
        clean(h);
        const map = part(h, 'draft-map')!;
        for (const [state, n] of Object.entries(oracle.homes)) expect(shown(map), state).toContain(`${state} ${n} `);
        expect(rowsOf(h, 'draft-schools')).toHaveLength(60);
        expect(part(h, 'draft-players')).toBeNull();
        expect(feed.calls.filter((c) => c.table === 'home_rosters').map((c) => c.query.season)).toEqual(['2025', '2025']);
    });
    test("a school's page has its years, and a state its players", async () => {
        const view = (await prepareDraft(request('/draft?draft=all&school=61').astro))!;
        const own = picks.filter((p) => p.school?.id === 61);
        expect(view.shown).toHaveLength(own.length);
        expect(view.years).toEqual(picksByYear(own, 2008, 2026));
        expect(view.homes).toBeUndefined();
        const h = await html(Draft, { view }, '/draft?draft=all&school=61');
        clean(h);
        expect(shown(h)).toMatch(/georgia Picks by Draft/i);
        const ga = (await prepareDraft(request('/draft?state=ga').astro))!;
        expect(ga.shown).toHaveLength(oracle.homes.GA);
        const g = await html(Draft, { view: ga }, '/draft?state=ga');
        clean(g);
        expect(rowsOf(g, 'draft-players')).toHaveLength(oracle.homes.GA);
        expect(rowsOf(g, 'draft-players').every((x) => x.includes(', GA'))).toBe(true);
    });
    test('position and round leave only those picks, and unknown values change nothing', async () => {
        const view = (await prepareDraft(request('/draft?draft=last10&group=qb&round=1').astro))!;
        expect(view.picks.length).toBeGreaterThan(20);
        expect(view.picks.every((p) => p.group === 'QB' && p.round === 1 && p.year >= 2017)).toBe(true);
        clean(await html(Draft, { view }, '/draft?draft=last10&group=qb&round=1'));
        const odd = (await prepareDraft(request('/draft?group=zz&round=9&school=abc&state=zz').astro))!;
        expect([odd.group, odd.rounds, odd.school, odd.state]).toEqual([null, null, null, null]);
    });
    test('a failed or cut list answers 503, and failed rosters cost the map only', async () => {
        quiet();
        for (const table of ['players', 'team_info']) for (const how of ['fail', 'empty'] as const) {
            feed.fail = []; feed.empty = []; feed[how] = [table];
            const r = request('/draft'), view = await prepareDraft(r.astro);
            expect(view).toBeNull();
            refused(r);
            expect(await html(Draft, { view }, '/draft')).toContain('id="draft-unavailable"');
        }
        feed.empty = []; feed.fail = ['home_rosters'];
        const r = request('/draft?state=GA'), view = await prepareDraft(r.astro);
        expect(view!.homes).toBeNull();
        expect(view!.state).toBeNull();
        expect(r.astro.response.status).toBe(200);
        expect(held(r.cache)).toBe(false);
        const h = await html(Draft, { view }, '/draft?state=GA');
        clean(h);
        expect(h).toContain('id="draft-map-unavailable"');
    });
});

describe('coaches against their talent', () => {
    const all = coachTalent(DATA.team_talent as any, DATA.team_summaries as any, DATA.coach_tendencies as any, { picks, newest: 2026 });
    test('every coach matches the second calculation', () => {
        expect(all).toHaveLength(oracle.coaches.length);
        const by = new Map(all.map((c) => [c.coach, c]));
        for (const [coach, n, over, above, talentRank, netRank, last] of oracle.coaches) {
            const c = by.get(coach)!;
            expect([c.seasons, c.above, c.current], coach).toEqual([n, above, last === 2026]);
            expect(c.over, coach).toBeCloseTo(over, 5);
            expect(c.talentRank, coach).toBeCloseTo(talentRank, 3);
            expect(c.netRank, coach).toBeCloseTo(netRank, 3);
            expect(c.stops.reduce((a, s) => a + s.seasons, 0), coach).toBe(n);
        }
        expect(all.every((c, i) => i === 0 || all[i - 1].over >= c.over)).toBe(true);
        expect(Math.min(...all.map((c) => c.seasons))).toBe(COACH_MIN_SEASONS);
    });
    test('picks are those of the spring after each season', () => {
        const seasons = DATA.coach_tendencies.filter((c) => c.coach === 'Kirby Smart');
        const own = picks.filter((p) => p.school?.id === 61 && seasons.some((s) => s.season === p.year - 1));
        const c = all.find((x) => x.coach === 'Kirby Smart')!;
        expect(c.stops).toHaveLength(1);
        expect(c.picks).toBe(own.length);
        // his 2026 season has no draft after it yet
        expect(c.pickSeasons).toBe(c.seasons - 1);
        // a coach whose last season was before the first draft held has no count, not zero
        const early = all.find((x) => x.stops[0].to < DRAFT_FIRST_YEAR - 1)!;
        expect([early.picks, early.pickSeasons]).toEqual([null, 0]);
    });
    test('the page shows every coach, or those of this season', async () => {
        for (const [view, n] of [['coach', oracle.coaches.length], ['current', oracle.coaches.filter((c) => c[6] === 2026).length]] as const) {
            const r = request(`/talent?view=${view}`), props = await prepareCoachTalent(r.astro, view);
            expect(held(r.cache)).toBe(true);
            const h = await html(Coaches, props, `/talent?view=${view}`);
            clean(h);
            expect(rowsOf(h, 'coach-talent-table')).toHaveLength(n);
        }
        expect(feed.calls.find((c) => c.table === 'coach_tendencies')!.query.role).toBe('HC');
        expect(['coach', 'current', 'x', null].map(talentView)).toEqual(['coach', 'current', 'team', 'team']);
    });
    test('a failed draft list costs the picks, a failed table the page', async () => {
        quiet();
        feed.fail = ['players'];
        const r = request('/talent?view=coach'), props = await prepareCoachTalent(r.astro, 'coach');
        expect(r.astro.response.status).toBe(200);
        // the last word on the cache is "do not hold"
        expect(r.cache.at(-1)?.maxAge ?? 0).toBe(0);
        const h = await html(Coaches, props, '/talent?view=coach');
        clean(h);
        expect(h).not.toContain('NFL picks</abbr>');
        expect(shown(h)).toContain('The NFL picks are temporarily unavailable.');
        for (const table of ['team_talent', 'team_summaries', 'coach_tendencies']) {
            feed.fail = [table];
            const q = request('/talent?view=coach'), none = await prepareCoachTalent(q.astro, 'coach');
            expect(none.coaches).toBeNull();
            refused(q);
            expect(await html(Coaches, none, '/talent?view=coach')).toContain('id="talent-unavailable"');
        }
    });
    test("the season board carries the next draft's picks, and no column before there is one", async () => {
        const r = request('/talent?season=2025'), props = await prepareTalent(r.astro), next = await prepareTalentPicks(r.astro, 2025);
        const own = picks.filter((p) => p.year === 2026 && p.school);
        expect([...next!.values()].reduce((a, b) => a + b, 0)).toBe(own.length);
        const h = await html(Talent, { ...props, picks: next }, '/talent?season=2025');
        clean(h);
        expect(h).toContain('Players drafted in the 2026 NFL Draft');
        expect(await prepareTalentPicks(request('/talent').astro, 2026)).toBeNull();
        expect(await prepareTalentPicks(request('/talent?season=2006').astro, 2006)).toBeNull();
        expect(await html(Talent, { ...props, picks: null }, '/talent?season=2025')).not.toContain('NFL picks</abbr>');
    });
});

describe('high schools', () => {
    const board = highSchools(DATA.ncaa_rosters as any, colleges, picks.filter((p) => p.year === 2026));
    test('one school under all its spellings', () => {
        for (const s of ['Buford HS', 'Buford High School', 'Buford', 'BUFORD High', 'Buford (Ga.) H.S.', 'Buford H..S.']) expect(highSchoolKey(s), s).toBe('buford');
        expect(highSchoolKey('Saint John Bosco Senior High School')).toBe(highSchoolKey('St. John Bosco HS'));
        expect(highSchoolKey('IMG')).toBe(highSchoolKey('IMG Academy'));
        // a name that only starts like the ending keeps it
        expect(highSchoolKey('Highland')).toBe('highland');
        expect(highSchoolKey('')).toBe('');
    });
    test('schools match a count by name pattern', () => {
        for (const [slug, [players, fbs]] of Object.entries(oracle.highSchools)) {
            const own = board.schools.find((s) => s.key === slug.replaceAll('-', ' ') && (s.state === 'GA' || s.state === 'NV'))!;
            expect([own.players.length, own.fbs], slug).toEqual([players, fbs]);
        }
        expect(board.rows).toBe(DATA.ncaa_rosters.length);
        expect(board.schools.reduce((n, s) => n + s.players.length, 0)).toBe(board.named);
        for (const s of board.schools) expect(s.rank).toBe(1 + board.schools.filter((o) => o.players.length > s.players.length || (o.players.length === s.players.length && o.fbs > s.fbs)).length);
    });
    test('picks go to the player of that name at that college, and to one player each', () => {
        const found = board.schools.flatMap((s) => s.players.flatMap((p) => (p.pick ? [{ pick: p.pick, college: p.college.id, name: p.name }] : [])));
        expect(found).toHaveLength(board.picks);
        expect(new Set(found.map((f) => f.pick.pick)).size).toBe(found.length);
        expect(found.every((f) => f.pick.school!.id === f.college)).toBe(true);
        // the player's own name, or a shorter or longer first name with the same last name (Cam and Cameron)
        const parts = (s: string) => { const w = nameKey(s).split(' '); return [w[0], w.slice(1).join(' ')]; };
        for (const f of found) {
            const [a, last] = parts(f.pick.name), [b, own] = parts(f.name);
            expect(own, f.name).toBe(last);
            expect(a.startsWith(b) || b.startsWith(a), `${f.pick.name} and ${f.name}`).toBe(true);
        }
        const numbers = new Set(found.map((f) => f.pick.pick));
        expect(oracle.exactPicks.filter((n) => !numbers.has(n))).toEqual([]);
    });
    test('search takes every word', () => {
        expect(findHighSchools(board.schools, 'bishop gor').map((s) => s.key)).toContain('bishop gorman');
        expect(findHighSchools(board.schools, 'gorman xyz')).toEqual([]);
        expect(findHighSchools(board.schools, '  ')).toEqual([]);
        const gorman = board.schools.find((s) => s.key === 'bishop gorman')!;
        expect(collegesOf(gorman).reduce((n, c) => n + c.n, 0)).toBe(gorman.players.length);
    });
    test('the page: the list, a state, a search and a school', async () => {
        const at = async (path: string) => { const r = request(path), view = await prepareHighSchools(r.astro), h = await html(Schools, { view }, path); clean(h); return { r, view: view!, h }; };
        const list = await at('/high-schools?season=2025');
        expect(held(list.r.cache)).toBe(true);
        expect(list.view.draft).toBe(2026);
        expect(rowsOf(list.h, 'high-schools')).toHaveLength(60);
        const nv = await at('/high-schools?season=2025&state=nv');
        expect(nv.view.schools.every((s) => s.state === 'NV')).toBe(true);
        expect(nv.view.schools[0]).toMatchObject({ key: 'bishop gorman', rank: 1 });
        const own = await at('/high-schools?season=2025&school=buford&state=GA');
        expect(rowsOf(own.h, 'high-school-players')).toHaveLength(oracle.highSchools.buford[0]);
        expect(shown(part(own.h, 'high-school-summary')!)).toContain(`${oracle.highSchools.buford[0]} players on 2025 Division I rosters, ${oracle.highSchools.buford[1]} in the FBS.`);
        expect((await at('/high-schools?season=2025&school=nowhere-at-all')).h).toContain('id="high-school-missing"');
        const none = await at('/high-schools?season=2025&q=%22%3E%3Cb%3Ezzz');
        expect(none.h).toContain('id="high-schools-none"');
        // the words asked for are text, in the title and in the box
        expect(part(none.h, 'high-schools-title')).toMatch(/&lt;b(>|&gt;)zzz/);
        expect(none.h).not.toContain('"><b>zzz');
        // this season's rosters are not in the packed rows
        const empty = await at('/high-schools');
        expect([empty.view.ready, empty.view.draft]).toEqual([false, undefined]);
        expect(empty.h).toContain('id="high-schools-empty"');
    });
    test('failed rosters answer 503, a failed draft list costs the picks', async () => {
        quiet();
        for (const table of ['ncaa_rosters', 'team_info']) {
            feed.fail = [table];
            const r = request('/high-schools?season=2025'), view = await prepareHighSchools(r.astro);
            expect(view).toBeNull();
            refused(r);
            expect(await html(Schools, { view }, '/high-schools?season=2025')).toContain('id="high-schools-unavailable"');
        }
        feed.fail = ['players'];
        const r = request('/high-schools?season=2025'), view = await prepareHighSchools(r.astro);
        expect(view!.draft).toBeNull();
        expect(held(r.cache)).toBe(false);
        const h = await html(Schools, { view }, '/high-schools?season=2025');
        clean(h);
        expect(h).toContain('id="high-schools-draft-unavailable"');
        expect(h).not.toContain('Drafted</abbr>');
    });
});

describe('awards and All-America teams', () => {
    const count = (rows: { school: { name: string }; n: number }[], name: string) => rows.find((s) => s.school.name === name)?.n ?? 0;
    test('the Heisman: one winner a year since 1935, and the schools with the most', () => {
        const heisman = winners(HONORS, HONORS.awards[0].key);
        expect(HONORS.awards[0].name).toContain('Heisman');
        expect(heisman.map((w) => w.year)).toEqual(Array.from({ length: 2026 - 1935 + 1 }, (_, i) => 2026 - i));
        const by = (y: number) => heisman.find((w) => w.year === y)!;
        expect([1935, 1961, 1974, 1975, 1997, 2005, 2019, 2023].map((y) => by(y).name)).toEqual(['Jay Berwanger', 'Ernie Davis', 'Archie Griffin', 'Archie Griffin', 'Charles Woodson', 'Reggie Bush', 'Joe Burrow', 'Jayden Daniels']);
        // through 2024: Ohio State, Notre Dame and Oklahoma seven each, USC eight with 2005
        const past = bySchool(heisman.filter((w) => w.year <= 2024));
        expect(['USC', 'Ohio State', 'Notre Dame', 'Oklahoma'].map((s) => count(past, s))).toEqual([8, 7, 7, 7]);
    });
    test('the consensus teams: whole seasons, no player twice', () => {
        const seasons = allAmericaSeasons(HONORS);
        expect([seasons[0], seasons.at(-1)]).toEqual([HONORS.through, 1889]);
        expect(seasons).toHaveLength(HONORS.through - 1889 + 1);
        for (const y of seasons) {
            const team = allAmericaTeam(HONORS, y);
            expect(team.length, `${y}`).toBeGreaterThanOrEqual(11);
            expect(new Set(team.map((p) => `${p.name}|${p.school.key}`)).size, `${y}`).toBe(team.length);
        }
        expect(allAmericaTeam(HONORS, 2019).filter((p) => p.position === 'QB')).toMatchObject([{ name: 'Joe Burrow', unanimous: true, school: { name: 'LSU' } }]);
        expect(allAmericaTotals(HONORS).reduce((n, s) => n + s.n, 0)).toBe(HONORS.allAmericans.length);
    });
    test('every index points at a school, and every linked school is one we know', () => {
        const rows = [...HONORS.allAmericans, ...HONORS.awards.flatMap((a) => a.rows)];
        expect(rows.every((r) => HONORS.schools[r[1]] !== undefined)).toBe(true);
        expect(new Set(HONORS.schools.map(([name]) => name)).size).toBe(HONORS.schools.length);
        for (const s of honorSchools(HONORS)) if (s.id !== null) expect(colleges.byId.has(s.id), s.name).toBe(true);
        for (const s of honorSchools(HONORS)) expect(s.fbs, s.name).toBe(s.id !== null && colleges.fbs.has(s.id));
    });
    test('the address asks for an award, a season or a school', () => {
        const pick = (q: string) => honorsPick(new URLSearchParams(q), HONORS);
        const first = HONORS.awards[0].key;
        expect(pick('')).toEqual({ award: first, season: HONORS.through, school: null });
        expect(pick('award=zz&season=1800&school=zz')).toEqual({ award: first, season: HONORS.through, school: null });
        expect(pick('award=all-america&season=1925')).toMatchObject({ award: ALL_AMERICA, season: 1925 });
        for (const s of honorSchools(HONORS)) expect(schoolHonors(HONORS, s.key)!.school.name).toBe(s.name);
        expect(schoolHonors(HONORS, 'zz')).toBeNull();
    });
    test('the page: every award, a season and a school', async () => {
        for (const a of HONORS.awards) {
            const h = await html(Honors, {}, `/honors?award=${a.key}`);
            clean(h);
            expect(rowsOf(h, 'honors-winners'), a.key).toHaveLength(a.rows.length);
        }
        const team = await html(Honors, {}, '/honors?award=all-america&season=1925');
        clean(team);
        expect(rowsOf(team, 'honors-winners')).toHaveLength(allAmericaTeam(HONORS, 1925).length);
        const texas = schoolHonors(HONORS, 'texas')!, own = await html(Honors, {}, '/honors?school=texas');
        clean(own);
        expect(rowsOf(own, 'honors-own-awards')).toHaveLength(texas.awards.length);
        expect(rowsOf(own, 'honors-own-teams')).toHaveLength(texas.allAmericans.length);
    });
});

describe('once Plus opened, for a reader without it', () => {
    const free = async (prepare: (a: any) => Promise<any>, Page: unknown, path: string) => {
        const r = request(path);
        r.astro.locals = { ...PLUS_OPEN };
        const view = await prepare(r.astro);
        return { view, h: await html(Page, { view }, path), held: held(r.cache) };
    };
    test('the draft page keeps its totals and its first ten colleges, whatever the address asks', async () => {
        const got = await free(prepareDraft, Draft, '/draft?draft=last10&group=qb&round=1&state=GA');
        const whole = await html(Draft, { view: await prepareDraft(request('/draft').astro) }, '/draft');
        checkFreeColumns(got.h, whole, 'draft-plus', 'draft-schools', 10, ['College', 'Picks', 'R1', 'R2-3', 'R4-7']);
        expect(got.held).toBe(true);
        expect(got.h).not.toMatch(/id="draft-players"|<select/);
    });
    test('the high schools page keeps five schools', async () => {
        const got = await free(prepareHighSchools, Schools, '/high-schools?season=2025&state=TX');
        const whole = await html(Schools, { view: await prepareHighSchools(request('/high-schools?season=2025').astro) }, '/high-schools?season=2025');
        checkFreeColumns(got.h, whole, 'high-schools-plus', 'high-schools', 5, ['High school', 'State', 'Players']);
        expect(got.held).toBe(true);
    });
    test('talent keeps ten teams against the line, without the chart or the numbers behind it', async () => {
        const at = async (path: string, locals: Row) => { const r = request(path); r.astro.locals = { ...locals }; return html(Talent, { ...await prepareTalent(r.astro), picks: null }, path); };
        const got = await at('/talent?season=2025', PLUS_OPEN), whole = await at('/talent?season=2025', {});
        checkFreeColumns(got, whole, 'talent-plus', 'talent-table', 10, ['Team', 'Vs. talent']);
        expect(whole).toContain('id="talent-chart"');
        expect(got).not.toMatch(/id="talent-(chart|missing)"/);
    });
});
