// The bracket simulator ('bball-bracket-picker', ACC-2026-0527) on the real 2026 men's projected field and pregame ratings, with every team's
// chance to reach every round worked out apart from the site (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const load = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const FIX = load('bracket-sim-mbb-2026');
const PAGE = load('bracketology-mbb-2026');
const FIELD = PAGE.bracket.filter((r: any) => r.bid);
const DAY = '2026-04-07';
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { projectedField, type FieldRow } from '../src/utils/bracketology';
import { choose, decode, encode, margin, merge, none, partsOf, picksChance, play, settle, sidesOf, simBracket, winChance, type Winners } from '../src/utils/bracketSim';
import { matchupModel, ratingOn, type PriorRow } from '../src/utils/matchupProjection';
import { prepareBracketPicker } from '../src/routes/basketball/bracketPicker';
import { bballOnly } from './helpers/flags';

const PRIORS: PriorRow[] = FIX.priors.map((r: unknown[]) => Object.fromEntries(FIX.columns.map((c: string, i: number) => [c, r[i]])));
const M = matchupModel(PRIORS, false)!;
const B = simBracket(projectedField(FIELD as any[])!, (r, seed) => ({ id: r.team_id, name: r.team, abbr: r.team, seed, rating: ratingOn(PRIORS, r.team_id, DAY)! }));
const GAMES = 67;
const at = (name: string) => B.teams.findIndex((t) => t.name === name);
/** The site's generator for a repeatable draw (mulberry32). */
const draws = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** The round each game decides, for the answer key's names. */
const ROUND = (g: number) => (g < 4 ? null : g === 66 ? 'title' : g > 63 ? 'final' : ((i) => (i < 8 ? 'r32' : i < 12 ? 's16' : i < 14 ? 'e8' : 'f4'))((g - 4) % 15));

describe('the bracket and its chances', () => {
    test('a bid needs an actual team, a finite score and an explicit selection method', () => {
        for (const patch of [{ team_id: 0 }, { team_id: String(FIELD[1].team_id) }, { resume_score: null }, { auto_bid: 'false' }, { bid: 'true' }]) {
            expect(projectedField([{ ...FIELD[0], ...patch }, ...FIELD.slice(1)])).toBeNull();
        }
    });
    test('the same prior wins when the response is reversed or a rating is malformed', () => {
        const row = PRIORS[0], id = Number(row.home_team_id);
        const expected = ratingOn(PRIORS, id, DAY);
        expect(expected).not.toBeNull();
        expect(ratingOn([...PRIORS].reverse(), id, DAY)).toBe(expected);
        expect(ratingOn([{ ...row, home_rating: ' ' } as any], id, DAY)).toBeNull();
        expect(ratingOn([{ ...row, game_date: '2026-02-29' }], id, DAY)).toBeNull();
    });
    test('67 games, each fed by earlier ones, 68 teams once each, the parts cover every game', () => {
        expect(B.games).toHaveLength(GAMES);
        expect(new Set(B.teams.map((t) => t.id)).size).toBe(68);
        const slots = B.games.flat();
        expect(slots.flatMap((s) => ('team' in s ? [s.team] : [])).sort((a, b) => a - b)).toEqual(B.teams.map((_, i) => i));
        expect(slots.flatMap((s) => ('game' in s ? [s.game] : [])).sort((a, b) => a - b)).toEqual(Array.from({ length: GAMES - 1 }, (_, i) => i));
        B.games.forEach((g, i) => g.forEach((s) => { if ('game' in s) expect(s.game).toBeLessThan(i); }));
        expect(partsOf(B).flatMap((p) => p.rounds.flatMap((r) => r.games))).toEqual(B.games.map((_, i) => i));
        // region 1 meets region 4 in one semifinal, 2 meets 3 in the other
        expect([B.games[64], B.games[65]]).toEqual([[{ game: 18 }, { game: 63 }], [{ game: 33 }, { game: 48 }]]);
    });
    test("the ratings are the day's, and every neutral game's margin and chance are the producer's own", () => {
        for (const [day, e] of Object.entries<any>(FIX.expected)) for (const [id, r] of Object.entries<number>(e.ratings)) expect(ratingOn(PRIORS, Number(id), day), `${day} ${id}`).toBeCloseTo(r, 10);
        expect(ratingOn(PRIORS, -1, DAY)).toBeNull();
        const neutral = PRIORS.filter((r) => r.neutral_site);
        expect(neutral).toHaveLength(345);
        for (const r of neutral) {
            const two = { ...B, teams: [{ ...B.teams[0], rating: r.home_rating! }, { ...B.teams[1], rating: r.away_rating! }] };
            expect(margin(two, M, 0, 1)).toBeCloseTo(r.exp_home_margin!, 4);
            expect(winChance(two, M, 0, 1)).toBeCloseTo(r.rated_home_prob!, 5);
        }
    });
    test("sending a team to any round: the chance is the answer key's, for every team and round", () => {
        const reach = FIX.expected[DAY].reach;
        let checked = 0;
        for (let g = 4; g < GAMES; g++) for (const [i, t] of B.teams.entries()) {
            const picks = choose(B, none(B), g, i);
            if (picks[g] !== i) continue; // not a game this team can reach
            expect(picksChance(B, M, picks), `${t.name} game ${g}`).toBeCloseTo(reach[ROUND(g)!][String(t.id)], 5);
            checked++;
        }
        expect(checked).toBe(68 * 6);
    });
    test('simulated brackets land on those chances, and every one is complete and possible', () => {
        const random = draws(527), n = 20_000, titles = new Map<number, number>();
        for (let k = 0; k < n; k++) {
            const w = play(B, M, none(B), random);
            if (k < 200) expect(settle(B, w)).toEqual(w);
            titles.set(w[66]!, (titles.get(w[66]!) ?? 0) + 1);
        }
        for (const [i, t] of B.teams.entries()) {
            const p = FIX.expected[DAY].reach.title[String(t.id)];
            expect(Math.abs((titles.get(i) ?? 0) / n - p), t.name).toBeLessThan(4 * Math.sqrt((p * (1 - p)) / n) + 1 / n);
        }
    });
});

describe('a 76-team field (2027)', () => {
    const wide = load('bracketology-mbb-2027').bracket;
    const W = simBracket(projectedField(wide as any[])!, (r, seed) => ({ id: r.team_id, name: r.team, abbr: r.team, seed, rating: r.resume_score * 10 }));
    test('75 games: twelve in the Opening Round, then the same 63, and the parts cover every game', () => {
        expect([W.games.length, W.opening, new Set(W.teams.map((t) => t.id)).size]).toEqual([75, 12, 76]);
        const slots = W.games.flat();
        expect(slots.flatMap((s) => ('game' in s ? [s.game] : [])).sort((a, b) => a - b)).toEqual(Array.from({ length: 74 }, (_, i) => i));
        W.games.forEach((g, i) => g.forEach((s) => { if ('game' in s) expect(s.game).toBeLessThan(i); }));
        expect(partsOf(W).flatMap((p) => p.rounds.flatMap((r) => r.games))).toEqual(W.games.map((_, i) => i));
        expect(partsOf(W)[0]).toMatchObject({ label: 'Opening Round', rounds: [{ games: Array.from({ length: 12 }, (_, i) => i) }] });
        expect([W.games[72], W.games[73], W.games[74]]).toEqual([[{ game: 26 }, { game: 71 }], [{ game: 41 }, { game: 56 }], [{ game: 72 }, { game: 73 }]]);
    });
    test('the title chances add to one, an opening team needs seven wins, and the link comes back', () => {
        const chances = W.teams.map((_, i) => picksChance(W, M, choose(W, none(W), 74, i))!);
        expect(chances.reduce((n, p) => n + p, 0)).toBeCloseTo(1, 10);
        const p = choose(W, none(W), 74, 0);
        expect(p.filter((x) => x === 0)).toHaveLength(7);
        const shown = play(W, M, p, draws(27)), text = encode(W, p, shown);
        expect(text).toMatch(/^[01xy]{75}$/);
        expect(decode(W, text).picks).toEqual(p);
        expect(decode(W, '0'.repeat(67)).picks).toEqual(none(W)); // a 68-team field's link
    });
});

describe('saved picks on the projected men’s and women’s fields', () => {
    type Team = FieldRow & { team: string };
    const women: Record<number, Team[]> = JSON.parse(readFileSync(new URL('./fixtures/bracketology-wbb-fields.json', import.meta.url), 'utf8'));
    test('a field with eight missing seeds cannot silently fall back to 68 teams', () => {
        // The capture includes the 68 bids and eight unseeded bubble teams.
        const rows: Team[] = PAGE.bracket;
        expect(rows.filter((r) => !r.bid && r.projected_seed === null)).toHaveLength(8);
        expect(projectedField(rows.map((r) => ({ ...r, bid: true })))).toBeNull();
    });
    for (const year of [2026, 2027]) {
        const men: Team[] = load(`bracketology-mbb-${year}`).bracket;
        for (const [league, rows] of [['MBB', men], ['WBB', women[year]]] as const) {
            const field = projectedField(rows)!;
            const bracket = simBracket(field, (r, seed) => ({ id: r.team_id, name: r.team, abbr: r.team, seed, rating: r.resume_score }));
            test(`${league} ${year}: every team has exactly one path to the title, preserved in its link`, () => {
                const ids = field.opening.flat().map((r) => r.team_id);
                expect(ids).toHaveLength(year === 2026 ? 8 : 24);
                expect(new Set(bracket.teams.map((t) => t.id)).size).toBe(year === 2026 ? 68 : 76);
                expect(bracket.games).toHaveLength(bracket.teams.length - 1);
                for (const [i, team] of bracket.teams.entries()) {
                    const path = choose(bracket, none(bracket), bracket.games.length - 1, i);
                    expect(path.filter((winner) => winner === i)).toHaveLength(ids.includes(team.id) ? 7 : 6);
                    expect(decode(bracket, encode(bracket, path, path)).picks).toEqual(path);
                }
            });
            test(`${league} ${year}: reject duplicate teams and opening games with contradictory seeds`, () => {
                const [[a, b]] = field.opening;
                expect(projectedField(rows.map((r) => r === b ? { ...b, team_id: a.team_id } : r))).toBeNull();
                expect(projectedField(rows.map((r) => r === b ? { ...b, projected_seed: 1 } : r))).toBeNull();
            });
        }
    }
});

describe('the picks', () => {
    const duke = at('Duke'), final = GAMES - 1;
    test('a team sent to the title wins its way there; taking an early game back clears what rested on it', () => {
        const p = choose(B, none(B), final, duke);
        expect(p.filter((x) => x === duke)).toHaveLength(6); // no First Four game
        const first = p.findIndex((x) => x === duke);
        const [x, y] = sidesOf(B, p, first);
        expect(choose(B, p, first, duke)).toEqual(none(B));
        const rival = x === duke ? y : x;
        if (rival !== null) expect(choose(B, p, first, rival).filter((w) => w !== null)).toEqual([rival]);
        expect(picksChance(B, M, none(B))).toBeNull();
    });
    test('the favorites: the better rating in every game, and the picks already made stand', () => {
        const all = play(B, M, none(B));
        all.forEach((w, g) => { const [x, y] = sidesOf(B, all, g) as [number, number]; expect(B.teams[w!].rating).toBe(Math.max(B.teams[x].rating, B.teams[y].rating)); });
        const long = B.teams.findIndex((t) => t.seed === 16);
        const p = choose(B, none(B), final, long);
        const filled = play(B, M, p);
        expect(filled[final]).toBe(long);
        expect(filled.every((w) => w !== null)).toBe(true);
        // every game picked: the product of the games' chances
        expect(picksChance(B, M, filled)!).toBeCloseTo(filled.reduce<number>((c, w, g) => { const [x, y] = sidesOf(B, filled, g) as [number, number]; return c * winChance(B, M, w!, w === x ? y : x); }, 1), 12);
    });
    test('a simulation leaves the picks alone, and a pick against it opens only the games it changes', () => {
        const p = choose(B, none(B), final, duke);
        const sim = play(B, M, p, draws(1));
        expect(p.every((w, g) => w === null || sim[g] === w)).toBe(true);
        const g = 4, [x, y] = sidesOf(B, sim, g) as [number, number], loser = sim[g] === x ? y : x;
        const next = choose(B, p, g, loser), shown = merge(B, next, sim);
        expect(shown[g]).toBe(loser);
        shown.forEach((w, i) => { if (w === null) expect([p[i], sim[i]]).toContain(sim[g]); else if (i !== g) expect(w).toBe(sim[i]); });
    });
    test('the link brings back both the picks and the simulated rest, and a bad one is an empty bracket', () => {
        const p = choose(B, none(B), final, duke), sim = play(B, M, p, draws(2)), shown = merge(B, p, sim);
        const text = encode(B, p, shown);
        expect(text).toMatch(/^[01xy]{67}$/);
        const back = decode(B, text);
        expect(back.picks).toEqual(p);
        expect(merge(B, back.picks, back.sim)).toEqual(shown);
        expect(decode(B, encode(B, p, p)).picks).toEqual(p);
        for (const bad of [null, '', '0'.repeat(66), '?'.repeat(67)]) expect(decode(B, bad)).toEqual({ picks: none(B), sim: none(B) });
        // a later pick with nothing before it can't stand
        expect(decode(B, `${'-'.repeat(66)}0`).picks as Winners).toEqual(none(B));
    });
});

describe("the pages, 'bball-bracket-picker'", () => {
    let container: AstroContainer;
    const feed = { down: '', day: '2026-04-07', drop: 0, field: FIELD as any[] };
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        Object.assign(feed, { down: '', drop: 0, field: FIELD });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.rows.mockReset().mockImplementation(async (_l: string, table: string, q: Record<string, string>) => {
            if (feed.down === table) throw new Error('down');
            if (table === 'season_sims') return q.season && q.season !== '2026' ? [] : [PAGE.snapshot];
            if (table === 'bracketology') { expect(q.bid).toBe('true'); return q.as_of_date === feed.day ? feed.field : []; }
            throw new Error(`unexpected read: ${table}`);
        });
        sdv.from.mockReset().mockImplementation(async (_s: unknown, table: string, q: Record<string, string>) => {
            if (feed.down === table) throw new Error('down');
            expect(table).toBe('rated_priors');
            return PRIORS.filter((r) => r.game_date >= q.game_date__gte && r.game_date <= q.game_date__lte && Number(r.home_team_id) !== feed.drop && Number(r.away_team_id) !== feed.drop);
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const ON = { preview: true, flagOverrides: bballOnly('bball-bracketology', 'bball-bracket-picker') };
    const get = async (query = '', locals: Record<string, unknown> = ON, league: 'mbb' | 'wbb' = 'mbb') => {
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/${league}/bracketology/pick.astro`);
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/bracketology/pick${query}`), locals: locals as unknown as App.Locals });
        return { status: res.status, html: await res.text() };
    };
    const astro = (query = '', locals: Record<string, unknown> = ON): any => ({ locals: { ...locals }, url: new URL(`https://gameonpaper.com/mbb/bracketology/pick${query}`), response: { headers: new Headers() }, cache: { set: vi.fn() } });

    test('off, or with bracketology off: the 404 with no read', async () => {
        for (const f of [['bball-bracketology'], ['bball-bracket-picker']]) expect(await prepareBracketPicker(astro('', { preview: true, flagOverrides: bballOnly(...f as any) }), 'mbb')).toEqual({ notFound: true });
        expect(sdv.rows).not.toHaveBeenCalled();
    });
    test('the newest field: its day, no address in it but its own, and the ratings around the day', async () => {
        const { html, status } = await get();
        expect(status).toBe(200);
        expect(html).toContain("Men's College Basketball Bracket Simulator".replace("'", '&#39;'));
        expect(html).toContain('The projected field as of April 7, 2026.');
        expect(html).not.toContain('Start from the latest field');
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/mbb/bracketology/pick"');
        const q = sdv.from.mock.calls[0][2];
        expect([q.season, q.game_date__gte, q.game_date__lte]).toEqual(['2026', '2026-02-26', '2026-04-28']);
        expect((await get('', ON, 'wbb')).html).toContain('id="bracket-sim"');
    });
    test("a link's day: that field alone, a way to the newest, and the 404 for a day with none", async () => {
        const r = await get(`?date=${DAY}`);
        expect(r.html).toContain('<a href="/mbb/bracketology/pick">Start from the latest field</a>');
        expect(sdv.rows.mock.calls.map((c) => c[1])).toEqual(['bracketology']);
        for (const bad of ['2026-04-06', '2026-02-30', 'soon', '1990-03-01']) {
            const a = astro(`?date=${bad}`);
            expect(await prepareBracketPicker(a, 'mbb'), bad).toEqual({ notFound: true });
            expect(a.cache.set, bad).toHaveBeenLastCalledWith(false);
        }
    });
    test('a field short of 68, or a team with no rating, is said and never kept; a failed read is the 503', async () => {
        const kept = astro();
        await prepareBracketPicker(kept, 'mbb');
        expect(kept.cache.set).toHaveBeenLastCalledWith(expect.objectContaining({ maxAge: 6 * 60 * 60 }));
        for (const broken of [{ field: FIELD.slice(1) }, { drop: FIELD[0].team_id }]) {
            Object.assign(feed, { field: FIELD, drop: 0 }, broken);
            const a = astro();
            expect(await prepareBracketPicker(a, 'mbb')).toMatchObject({ board: null });
            expect(a.cache.set).toHaveBeenLastCalledWith(false);
            expect((await get()).html).toContain('The April 7, 2026 projection does not have a full, rated field.');
        }
        Object.assign(feed, { field: FIELD, drop: 0 });
        for (const table of ['season_sims', 'bracketology', 'rated_priors']) { feed.down = table; expect((await get()).status, table).toBe(503); }
    });
    test('the bracketology page links it only with the flag, on the day the page shows', async () => {
        const { default: Route } = await import('../src/components/routes/BracketologyRoute.astro');
        const html = (on: boolean) => container.renderToString(Route, {
            props: { data: { league: 'mbb', seasons: [2025, 2026], current: 2026, pick: { snapshot: PAGE.snapshot, season: 2026, fallback: false }, data: PAGE, view: 'bracket', conference: null } },
            locals: { league: 'mbb', preview: true, flagOverrides: on ? ON.flagOverrides : bballOnly('bball-bracketology') } as any,
        });
        expect(await html(false)).not.toContain('bracketology/pick');
        expect(await html(true)).toContain('href="/mbb/bracketology/pick?date=2026-04-07"');
    });
});
