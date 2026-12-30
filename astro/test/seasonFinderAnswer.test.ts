import { beforeEach, describe, expect, test, vi } from 'vitest';
import { monthlyBudget } from '../src/resources/seasonMonthlyBudget';
import { reserveRead, throttled } from '../src/resources/seasonReadReservation';
import { PRO_BUCKET } from './helpers/memKV';
import { ongoingSeason, saidStat, writeAnswer, type AnswerContext } from '../src/features/seasonFinder/answer';
import { readFileSync } from 'node:fs';
import { askSeasonFinder, numbersIn } from '../src/features/seasonFinder/ask';
import { runSeasonFinder, type FinderResult, type FinderRow } from '../src/features/seasonFinder/data';
import { finderStats, parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague } from '../src/features/seasonFinder/filters';
import { LEFT_OUT, READ_SCHEMA, readFilter } from '../src/features/seasonFinder/read';
import { isSignedRead } from '../src/features/seasonFinder/readLink';
import { finderSetup } from '../src/features/seasonFinder/route';

// The season finders' written answer ('season-finder-answers') on real recorded rows (fixtures/season-finder.json), and the AI
// reading of a question ('season-finder-ai-read'), whose model is a stand-in here: what it can and cannot do to a page is what is tested.
const h = vi.hoisted(() => ({ kv: new Map<string, string>(), env: {} as Record<string, unknown>, key: 'k' as string | undefined, counter: undefined as string | undefined, secret: 's' as string | undefined, said: [] as unknown[], sent: [] as any[], APIError: class extends Error { status?: number; } }));
vi.mock('cloudflare:workers', async (orig) => { const real = await orig<any>(); return { ...real, env: new Proxy(real.env, { get: (t, k) => (k in h.env ? h.env[k as string] : t[k]) }) }; });
vi.mock('astro:env/server', async (orig) => ({ ...(await orig<object>()), getSecret: (n: string) => (n === 'ANTHROPIC_API_KEY' ? h.key : n === 'SEASON_READER_COUNTER' ? h.counter : n === 'PRO_COOKIE_SECRET' ? h.secret : undefined) }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<object>()), requestSDVGraphQL: (await import('./helpers/seasonFinderAnswers')).answer }));
vi.mock('@anthropic-ai/sdk', () => ({ default: class { static APIError = h.APIError; messages = { create: async (body: unknown) => { h.sent.push(body); const s = h.said.shift(); if (s instanceof Error) throw s; return s; } }; } }));
const kv = () => ({
    get: async (k: string, type?: string) => { const v = h.kv.get(k); return v === undefined ? null : type === 'json' ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { h.kv.set(k, v); },
});
beforeEach(() => { h.kv.clear(); h.key = 'k'; h.counter = undefined; h.secret = 's'; h.said = []; h.sent = []; PRO_BUCKET.m.clear(); h.env = { GOP_ADMIN: kv(), SDV_API_CACHE: kv(), PRO_BUCKET }; });

const context = async (query: string, kind: FinderKind = 'player', league: FinderLeague = 'cfb'): Promise<AnswerContext> => {
    const { options, current } = finderSetup(kind, league);
    const filter = parseSeasonFinder(new URLSearchParams(query), options);
    return { kind, league, filter, result: await runSeasonFinder(filter, { kind, league, current }), ongoing: null };
};
const text = (ctx: AnswerContext) => writeAnswer(ctx, () => null)?.map((p) => p.text).join('') ?? null;
/** The real rows with some of them changed or left out. */
const withRows = (ctx: AnswerContext, rows: FinderRow[], total: number | null = rows.length): AnswerContext => ({ ...ctx, result: { ...ctx.result, rows, total } as FinderResult });

describe('the written answer', () => {
    test('says who tops the list, by how much, and who was next', async () => {
        const passers = await context('stat1=pass_yards&val1=5400');
        expect(text(passers)).toMatch(/^Bailey Zappe had the most: 5,967 passing yards for WKU in 2021\.$/); // Case Keenum and Joe Burrow are level behind him
        expect(passers.result.rows.slice(1, 3).map((r) => r.values.pass_yards)).toEqual([5671, 5671]);
        expect(text(await context('from=2024&to=2024&conference=nfc-north', 'team', 'nfl'))).toBe('The Detroit Lions had the highest: a 0.261 net adjusted EPA per play in 2024. Next were the Green Bay Packers with a 0.186 net adjusted EPA per play in 2024.');
        expect(text(await context('stat1=rec_yards&val1=1350&from=2018&to=2020&pos=TE', 'player', 'nfl'))).toBe('Travis Kelce had the most: 1,416 receiving yards for KC in 2020. Next was George Kittle with 1,377 receiving yards for SF in 2018.');
        const teams = text(await context('from=2019&to=2019&stat1=off_success&val1=50&stat2=def_epa_play&op2=max&val2=0', 'team'));
        expect(teams).toMatch(/^.+ had the highest: a 5\d\.\d% success rate and a -?0\.\d{3} EPA per play allowed in 2019\./);
        expect(writeAnswer(passers, (r) => `/players/${r.playerId}?season=${r.season}`)![0]).toEqual({ text: 'Bailey Zappe', href: expect.stringMatching(/^\/players\/\d+\?season=2021$/) });
    });

    test('ties, one match, the low end, repeats and no order', async () => {
        const ctx = await context('stat1=pass_yards&val1=5400');
        const [a, b, c] = ctx.result.rows;
        const same = (r: FinderRow, v: number): FinderRow => ({ ...r, values: { ...r.values, pass_yards: v } });
        expect(text(withRows(ctx, [a], 1))).toBe('Bailey Zappe is the only match: 5,967 passing yards for WKU in 2021.');
        expect(text(withRows(ctx, [same(a, 5500), same(b, 5500), same(c, 5400)]))).toMatch(new RegExp(`^${a.name} for WKU in 2021 and ${b.name} for \\w+ in \\d{4} share the most: 5,500 passing yards\\. Next was ${c.name} with 5,400 passing yards`));
        expect(text(withRows(ctx, [a, b, c].map((r) => same(r, 5500))))).toBe('3 seasons share the most: 5,500 passing yards.');
        expect(text(withRows(ctx, [a, b, c].map((r) => same(r, 5500)), 900))).toBe('At least 3 seasons share the most: 5,500 passing yards.');
        // two runners-up level: neither is "next"
        expect(text(withRows(ctx, [same(a, 5600), same(b, 5500), same(c, 5500)]))).toBe('Bailey Zappe had the most: 5,600 passing yards for WKU in 2021.');
        const low = { ...ctx, filter: { ...ctx.filter, conditions: [], dir: 'asc' as const } };
        expect(text(withRows(low, [c, a]))).toMatch(/ had the fewest: 5,\d{3} passing yards/);
        const ten = Array.from({ length: 10 }, (_, i) => same(i < 4 ? { ...a, season: 2010 + i } : { ...b, playerId: `x${i}`, name: `P${i}`, season: 2000 + i }, 6000 - i));
        expect(text(withRows(ctx, ten))).toMatch(/ Bailey Zappe has 4 of the top 10\.$/);
        // the worst ten of a stat are the first 10; the best ten of one where low is good are the top
        expect(text(withRows(low, [...ten].reverse()))).toMatch(/ Bailey Zappe has 4 of the first 10\.$/);
        expect(text(withRows(ctx, ten.map((x, i) => (i < 4 ? { ...x, name: 'Unknown' } : x)).reverse()))).not.toContain('of the');
        // a tie at tenth place leaves the top 10 open
        expect(text(withRows(ctx, [...ten, same({ ...c, playerId: 'y' }, 5991)]))).not.toContain('of the top 10');
        expect(text({ ...ctx, filter: { ...ctx.filter, sort: 'season' } })).toBeNull();
        expect(text(withRows(ctx, []))).toBeNull();
        expect(text(withRows(ctx, [same(a, null as unknown as number)]))).toBeNull();
    });

    test('ranks, one team, unknown players and a list cut short', async () => {
        const teams = await context('from=2019&to=2019&stat1=off_success&val1=50&stat2=def_epa_play&op2=max&val2=0', 'team');
        const [a, b] = teams.result.rows;
        const rank = (r: FinderRow, v: number): FinderRow => ({ ...r, values: { ...r.values, off_epa_rank: v } });
        const ranked = { ...teams, filter: { ...teams.filter, conditions: [{ stat: 'off_epa_rank', op: 'max' as const, value: 5 }], sort: 'off_epa_rank', dir: 'asc' as const } };
        expect(text(withRows(ranked, [rank(a, 1), rank({ ...b, season: 2018 }, 1), rank(b, 2)]))).toBe('2 seasons had the No. 1 offense by EPA per play.');
        expect(text(withRows(ranked, [rank(a, 1), rank(b, 2)]))).toBe(`${a.name} had the No. 1 offense by EPA per play in 2019.`);
        const one = { ...teams, filter: { ...teams.filter, conditions: [], team: a.teamId } };
        const year = (season: number, v: number): FinderRow => ({ ...a, season, values: { ...a.values, off_success: v } });
        expect(text(withRows(one, [year(2021, 0.52), year(2019, 0.5), ...Array.from({ length: 9 }, (_, i) => year(2005 + i, 0.4 - i / 100))]))).toBe(`${a.name}'s highest was in 2021: a 52.0% success rate. Next was 2019 with a 50.0% success rate.`);
        const passers = await context('stat1=pass_yards&val1=5400');
        const [x, y] = passers.result.rows, level = (r: FinderRow) => ({ ...r, values: { ...r.values, pass_yards: 5500 } });
        expect(text(withRows(passers, [{ ...x, name: 'Unknown', playerId: null }, y]))).toBeNull();
        expect(text(withRows(passers, [level(x), level(y)], null))).toBe('At least 2 seasons share the most: 5,500 passing yards.');
    });

    test('rows that stop short of the list settle no last place, and a season still being played is "so far"', async () => {
        const ctx = await context('stat1=pass_yards&val1=5400');
        const [a, b] = ctx.result.rows;
        const v = (r: FinderRow, pass_yards: number, more: object = {}): FinderRow => ({ ...r, ...more, values: { ...r.values, pass_yards } });
        const ten = Array.from({ length: 10 }, (_, i) => (i < 4 ? v(a, 6000 - i, { season: 2010 + i }) : v(b, 6000 - i, { playerId: `x${i}`, name: `P${i}`, season: 2000 + i })));
        // total null: ten rows were read and more may be level with the tenth
        for (const total of [null, 40]) expect(text(withRows(ctx, ten, total))).not.toContain('of the top 10');
        expect(text(withRows(ctx, [a], null))).toBeNull();
        expect(text(withRows(ctx, [a, b], null))).toBe('Bailey Zappe had the most: 5,967 passing yards for WKU in 2021.');
        expect(text(withRows(ctx, [a, b]))).toContain(' Next was ');
        expect(text({ ...withRows(ctx, [a, b]), ongoing: 2021 })).toMatch(/^Bailey Zappe had the most: 5,967 passing yards for WKU in 2021 so far\. Next was .+ in \d{4}\.$/);
        expect([ongoingSeason(2026, new Date('2027-02-14T12:00Z')), ongoingSeason(2026, new Date('2027-02-16T12:00Z'))]).toEqual([2026, null]);
    });

    test('no claim the search itself decided', async () => {
        // "between 5,400 and 5,700 yards": the 5,967 season is not on the list, so its top is not the most
        const passers = await context('stat1=pass_yards&val1=5400'), [a, b, c] = passers.result.rows;
        const ctx = withRows({ ...passers, filter: { ...passers.filter, conditions: [...passers.filter.conditions, { stat: 'pass_yards', op: 'max', value: 5700 }] } }, passers.result.rows.slice(1));
        expect(text(ctx)).toBeNull();
        const level = (r: FinderRow) => ({ ...r, values: { ...r.values, pass_yards: 5500 } });
        expect(text(withRows(ctx, [b], 1))).toMatch(/ is the only match: 5,671 passing yards/);
        // the fewest of the 5,400-yard seasons is not the fewest
        expect(text({ ...passers, filter: { ...passers.filter, dir: 'asc' } })).toBeNull();
        // someone unknown among the tied
        expect(text(withRows(passers, [level(a), { ...level(b), name: 'Unknown', playerId: null }, c]))).toBeNull();
        // one team's best season among those another stat let through is not its best season
        const teams = await context('from=2019&to=2019&stat1=off_success&val1=50&stat2=def_epa_play&op2=max&val2=0', 'team');
        const row = teams.result.rows[0], year = (season: number, v: number): FinderRow => ({ ...row, season, values: { ...row.values, off_success: v } });
        const said = text(withRows({ ...teams, filter: { ...teams.filter, team: row.teamId } }, [year(2021, 0.52), year(2019, 0.5)]));
        expect(said).toMatch(/ had the highest: a 52\.0% success rate and /);
        expect(said).not.toContain("highest was in");
    });

    test('every stat reads as words', () => {
        for (const [kind, league] of [['player', 'nfl'], ['team', 'cfb']] as const) for (const [key, s] of Object.entries(finderStats(kind, league))) {
            const said = saidStat(key, s, s.int ? 12 : s.pct ? 0.342 : 3);
            expect(said, key).not.toMatch(/undefined|NaN|, |offense, |^a \d+ [a-z]+s$/);
            expect(said, key).toMatch(/\d/);
        }
        expect(saidStat('pass_int', finderStats('player', 'nfl').pass_int, 1)).toBe('1 interception');
        expect(saidStat('off_success', finderStats('team', 'nfl').off_success, 0.812)).toBe('an 81.2% success rate');
        expect(saidStat('off_epa_rank', finderStats('team', 'nfl').off_epa_rank, 3)).toBe('the No. 3 offense by EPA per play');
    });
});

const READ = { can_search: true, form: 'player_seasons', league: 'cfb', conditions: [{ stat: 'pass_yards', at: 'least', value: 4000 }], first_season: 2015, last_season: null, team: 'Ohio State', conference: null, position: 'QB', sort: null, order: null, not_covered: ['lefty'] };

describe('what a model\'s reading can become', () => {
    test('the finder\'s own link, or nothing', () => {
        const q = 'lefty Ohio State quarterbacks with 4,000 yards since 2015';
        expect(readFilter(READ, q, finderSetup)).toMatchObject({ kind: 'player', league: 'cfb', link: '?stat1=pass_yards&val1=4000&from=2015&team=194&pos=QB', unused: ['lefty'] });
        expect(readFilter({ ...READ, league: 'nfl', team: 'Chiefs' }, q, finderSetup)?.link).toContain('team=12');
        expect(readFilter({ ...READ, first_season: 1990 }, q, finderSetup)).toMatchObject({ link: expect.not.stringContaining('from='), unused: ['2015', LEFT_OUT, 'lefty'] });
        expect(readFilter({ ...READ, team: 'OSU' }, q, finderSetup)).toBeNull();
        expect(readFilter({ ...READ, league: 'nfl', team: 'Pittsburgh', conference: 'AFC North' }, q, finderSetup)?.link).toBe('?stat1=pass_yards&val1=4000&from=2015&team=23&conference=afc-north&pos=QB');
        expect(readFilter({ ...READ, team: 'UConn', conference: 'AAC' }, 'lefty AAC quarterbacks at UConn with 4,000 yards since 2015', finderSetup)?.link).toContain('team=41&conference=american-athletic');
        // a search without what it could not use would answer another question
        for (const bad of [{ can_search: false }, { conditions: [{ stat: 'pff_grade', at: 'least', value: 90 }] }, { conditions: [{ stat: '__proto__', at: 'least', value: 1 }] }, { conditions: [{ stat: 'pass_yards', at: 'least', value: null }] },
            { conditions: [{ stat: 'targets', at: 'least', value: 100 }] }, { conditions: Array(7).fill(READ.conditions[0]) }, { team: 'Hogwarts' }, { conference: 'Ivy League' }, { sort: 'constructor' }, { first_season: 2020, last_season: 2010 }, { first_season: 2050 },
            { conditions: [], first_season: null, team: null, position: null },
            // a value the question does not have, the same condition twice, a position on a team search
            { conditions: [{ stat: 'pass_yards', at: 'least', value: 400 }] }, { conditions: [READ.conditions[0], { stat: 'pass_yards', at: 'least', value: 2015 }] }, { form: 'team_seasons', conditions: [] }]) expect(readFilter({ ...READ, ...bad }, q, finderSetup), JSON.stringify(bad)).toBeNull();
        expect(readFilter({ ...READ, conditions: [{ stat: 'pass_yards', at: 'most', value: 4000 }, null] }, q, finderSetup)).toBeNull();
        for (const junk of [null, 5, 'x', [], {}]) expect(readFilter(junk, q, finderSetup)).toBeNull();
        // it can only show the reader their own words back, but never drops the notice
        expect(readFilter({ ...READ, not_covered: ['visit evil.example', 'being left-handed', 'since 2015'] }, q, finderSetup)?.unused).toEqual([LEFT_OUT, 'since 2015', 'lefty']);
        for (const c of [{ at: 'least', value: 3999 }, { at: 'most', value: 4001 }]) expect(readFilter({ ...READ, conditions: [{ stat: 'pass_yards', ...c }] }, q, finderSetup), c.at).toBeNull();
        // "over 4,000" is at least 4,001
        expect(readFilter({ ...READ, conditions: [{ stat: 'pass_yards', at: 'least', value: 4001 }] }, q, finderSetup)?.link).toContain('val1=4001');
    });

    test('every number a question writes, and no other', () => {
        for (const [q, n] of [['4,000 yards', [4000]], ['4k yards', [4000]], ['4000yds and 30tds', [4000, 30]], ['1000yd rushers', [1000]], ['a thousand yards', [1000]], ['one hundred catches', [100]],
            ['three thousand five hundred yards', [3000, 500, 3500]], ['twelve picks', [12]], ['a 48% success rate', [48]], ['thirty-five touchdowns', [35]], ['thirty five hundred yards', [35 * 100]], ['thirty touchdowns and five interceptions', [30, 5]], ['30-5', [30, 5]], ['seventeen games', [17]], ['single digit picks and double-digit wins', [9, 10]], ['no numbers', []]] as const) expect(numbersIn(q), q).toEqual(n);
    });

    test('a season is not a value, and none has to be asked for', () => {
        const stat = (stat: string, at: string, value: number) => ({ conditions: [{ stat, at, value }], team: null, position: null, not_covered: [] });
        const read = (more: object, q: string) => readFilter({ ...READ, ...more }, q, finderSetup);
        // the 2015 of "since 2015" was spent on the seasons
        expect(read({ ...stat('pass_yards', 'least', 2015) }, 'passers since 2015')).toBeNull();
        expect(read({ ...stat('pass_yards', 'least', 2015) }, 'passers with 2015 yards since 2015')?.link).toContain('val1=2015');
        expect(read({ ...stat('pass_yards', 'least', 2015), first_season: 2018 }, 'passers with 2015 yards since 2015')).toBeNull();
        // "at least 0" is only for a question that says so; "at most 0" is "no interceptions"
        expect(read(stat('pass_yards', 'least', 0), 'passers since 2015')).toBeNull();
        expect(read(stat('pass_int', 'most', 0), 'passers without a pick since 2015')?.link).toContain('stat1=pass_int&op1=max&val1=0');
        // nobody asked for zero interceptions here
        expect(read({ conditions: [READ.conditions[0], { stat: 'pass_int', at: 'most', value: 0 }] }, 'lefty Ohio State QBs with 4,000 yards since 2015')).toBeNull();
        expect(read({ conditions: [READ.conditions[0], { stat: 'pass_int', at: 'most', value: 0 }], team: null }, 'QBs with 1 touchdown and 4,000 passing yards since 2015')).toBeNull();
        // "under 1,000" and "under a thousand" are not under one
        for (const q of ['under 1,000 passing yards', 'under a thousand passing yards', 'under 1.5 yards']) expect(read(stat('pass_int', 'most', 0), `passers with ${q} since 2015`), q).toBeNull();
        expect(read(stat('pass_int', 'most', 0), 'passers with fewer than 1 pick since 2015')?.link).toContain('val1=0');
        expect(read(stat('pass_int', 'most', 0), 'passers under one interception since 2015')?.link).toContain('val1=0');
        expect(read({ ...stat('def_epa_play', 'most', 0), form: 'team_seasons' }, 'defenses with negative EPA allowed since 2015')?.link).toContain('val1=0');
        // the seasons are the question's too
        const seasons = (first_season: number | null, last_season: number | null, q: string) => read({ first_season, last_season, not_covered: [], team: null }, `passers with 4,000 yards ${q}`);
        for (const [a, b, q] of [[2018, null, 'since 2015'], [2014, null, 'since 2015'], [2016, null, 'since 2015'], [2016, null, 'since 2015 after transferring'], [2010, 2014, 'from 2010 to 2015 before turning pro'], [null, 2014, 'through 2015'], [2018, null, 'in their best seasons'], [2015, 2018, 'since 2015'], [2018, null, '']] as const) expect(seasons(a, b, q), q).toBeNull();
        for (const [a, b, q] of [[2016, null, 'after 2015'], [2015, 2018, 'from 2015 to 2018'], [2010, 2019, 'in the 2010s'], [2020, null, 'in the last five years'], [2015, null, "since '15"], [2015, null, 'since 15'], [2015, 2015, 'in 2015'], [null, 2014, 'before 2015'], [null, 2014, 'before the 2015 season'], [2020, null, 'after the 2010s']] as const) expect(seasons(a, b, q), q).not.toBeNull();
        expect(seasons(null, null, 'since 2015')?.unused).toEqual(['2015']);
        // a season after the last one is cut back and said
        expect(read({ last_season: 2050 }, 'Ohio State QBs with 4,000 yards from 2015 to 2050')).toMatchObject({ link: expect.not.stringContaining('to='), unused: ['2050', LEFT_OUT] });
        // an order without a stat
        expect(read({ order: 'lowest_first' }, 'Ohio State QBs with 4,000 yards since 2015, fewest first')?.link).toContain('dir=asc');
    });

    test('the answer to every written question gets through the checks', () => {
        const refused: string[] = [];
        let n = 0;
        for (const line of readFileSync(new URL('./fixtures/season-ask-questions.tsv', import.meta.url), 'utf8').split(/\r?\n/)) {
            if (!line || line.startsWith('#')) continue;
            const [, , , question, answer, query = ''] = line.split('\t');
            if (answer === 'none') continue;
            const [kind, league] = answer.split('/') as [FinderKind, FinderLeague], { options, teams } = finderSetup(kind, league);
            const f = parseSeasonFinder(new URLSearchParams(query), options), u = new URLSearchParams(query);
            const got = readFilter({ can_search: true, form: `${kind}_seasons`, league, conditions: f.conditions.map((c) => ({ stat: c.stat, at: c.op === 'max' ? 'most' : 'least', value: c.value })),
                first_season: u.has('from') ? f.from : null, last_season: u.has('to') ? f.to : null, team: teams.find((t) => t.id === f.team)?.name ?? null, conference: u.get('conference')?.replaceAll('-', ' ') ?? null, position: f.position,
                sort: u.get('sort'), order: u.get('dir') === 'asc' ? 'lowest_first' : u.get('dir') === 'desc' ? 'highest_first' : null, not_covered: [] }, question, finderSetup);
            n++;
            if (got?.link !== seasonFinderSearch(f, options)) refused.push(`${question} | ${query} | ${got?.link}`);
        }
        expect(n).toBeGreaterThan(300);
        expect(refused).toEqual([]);
    });

    test('the fixed rules beside it: nothing they found in plain words is lost, and nothing is put in its place', () => {
        const none = { can_search: true, form: 'player_seasons', league: 'cfb', conditions: [], first_season: null, last_season: null, team: null, conference: null, position: null, sort: null, order: null, not_covered: [] };
        const read = (q: string, more: object, page: [FinderKind, FinderLeague] = ['player', 'cfb']) => readFilter({ ...none, form: `${page[0]}_seasons`, league: page[1], ...more }, q, finderSetup, { kind: page[0], league: page[1] });
        const least = (stat: string, value: number) => ({ stat, at: 'least', value }), most = (stat: string, value: number) => ({ stat, at: 'most', value });
        // a team, conference or position it dropped; not one it mentioned, nor one the question is against
        const yards = { conditions: [least('pass_yards', 4000)] };
        expect(read('lefty Alabama QBs with 4,000 yards', { ...yards, not_covered: ['lefty'], position: 'QB' })?.link).toBe('?stat1=pass_yards&val1=4000&team=333&pos=QB');
        expect(read('lefty SEC QBs with 4,000 yards', yards)).toMatchObject({ link: '?stat1=pass_yards&val1=4000&conference=sec&pos=QB', unused: ['lefty'] });
        expect(read('QBs with 4,000 yards at Alabama or so', { ...yards, not_covered: ['at Alabama or so'], position: 'QB' })?.link).toBe('?stat1=pass_yards&val1=4000&pos=QB');
        expect(read('QBs with 4,000 yards against Alabama', { ...yards, not_covered: ['against Alabama'], position: 'QB' })?.link).toBe('?stat1=pass_yards&val1=4000&pos=QB');
        expect(read('lefty QBs with 4,000 yards', { ...yards, not_covered: ['lefty'] })?.link).toBe('?stat1=pass_yards&val1=4000&pos=QB');
        // another one than the question names, or one where it names none; a nickname the rules don't know is the model's to read
        expect(read('quarterbacks with 4,000 yards', { ...yards, team: 'Alabama', position: 'QB' })).toBeNull();
        expect(read('quarterbacks with 4,000 yards', { ...yards, conference: 'SEC', position: 'QB' })).toBeNull();
        expect(read('Buckeyes QBs with 4,000 yards', { ...yards, team: 'Ohio State', position: 'QB' })?.link).toContain('team=194');
        expect(read('Alabama QBs with 4,000 yards', { ...yards, team: 'Georgia', position: 'QB' })).toBeNull();
        expect(read('SEC QBs with 4,000 yards', { ...yards, conference: 'Big Ten', position: 'QB' })).toBeNull();
        expect(read('SEC QBs with 4,000 yards', { ...yards, conference: 'SEC', position: 'WR' })).toBeNull();
        // a position nobody named
        expect(read('lefty receivers with 1,000 yards', { conditions: [least('rec_yards', 1000)], position: 'WR', not_covered: ['lefty'] })?.link).toBe('?stat1=rec_yards&val1=1000');
        expect(read('gunslingers with 4,000 passing yards', { ...yards, position: 'QB' })?.link).toBe('?stat1=pass_yards&val1=4000&pos=QB');
        // the league the words name, and a place that is no one team
        expect(read('NFL receivers with 1,500 yards', { conditions: [least('rec_yards', 1500)], not_covered: ['NFL'] })).toMatchObject({ league: 'nfl', link: '?stat1=rec_yards&val1=1500' });
        for (const wrong of [{ league: 'nfl', team: 'Carolina Panthers' }, { team: 'South Carolina' }]) expect(read('Carolina QBs with 4,000 yards', { ...yards, ...wrong, position: 'QB' }), wrong.team).toMatchObject({ league: 'cfb', link: '?stat1=pass_yards&val1=4000&pos=QB', unused: ['Carolina'] });
        expect(read('New York offenses since 2015', { team: 'New York Jets', first_season: 2015, sort: 'off_epa_play' }, ['team', 'nfl'])).toMatchObject({ link: '?from=2015&sort=off_epa_play', unused: ['New York'] });
        expect(read('New York Jets offenses since 2015', { team: 'New York Jets', first_season: 2015, sort: 'off_epa_play' }, ['team', 'nfl'])?.link).toContain('team=20');
        // right readings the rules beside them must leave alone
        const tds = { conditions: [least('pass_td', 40)], position: 'QB' };
        expect(read('Carolina Tar Heels QBs with 40 touchdowns', { ...tds, team: 'North Carolina' })?.link).toContain('team=153');
        expect(read('USC QBs in LA with 40 touchdowns', { ...tds, league: 'cfb', team: 'USC', not_covered: ['in LA'] }, ['player', 'nfl'])).toMatchObject({ league: 'cfb', link: '?stat1=pass_td&val1=40&team=30&pos=QB' });
        expect(read('future NFL quarterbacks with 40 touchdowns', { ...tds, not_covered: ['future NFL'] })).toMatchObject({ league: 'cfb', unused: ['future NFL'] });
        expect(read('Most Passing Yards By A Left Handed Quarterback', { sort: 'pass_yards', order: 'highest_first', position: 'QB', not_covered: ['Left Handed'] })).toMatchObject({ link: '?pos=QB&sort=pass_yards', unused: ['Left Handed'] });
        expect(read('RBs and WRs with 1500 scrimmage yards', { conditions: [least('scrimmage_yards', 1500)] })?.link).toBe('?stat1=scrimmage_yards&val1=1500');
        expect(read('which 3 teams had the worst defense', { sort: 'def_epa_play', order: 'highest_first' }, ['team', 'cfb'])?.link).toBe('?sort=def_epa_play&dir=desc');
        expect(read('average drive start leaders 2022', { sort: 'off_start_position', first_season: 2022, last_season: 2022 }, ['team', 'cfb'])?.link).toBe('?from=2022&to=2022&sort=off_start_position');
        expect(read('precisely 1000 rushing yards', { conditions: [least('rush_yards', 1000), most('rush_yards', 1000)] })?.link).toContain('op2=max');
        // limits said with a nudge, twice, or of nothing
        const team = (q: string, ...conditions: object[]) => read(q, { conditions }, ['team', 'cfb'])?.link;
        expect(team('under 1 giveaway per game', most('off_turnovers', 0.99))).toBe('?stat1=off_turnovers&op1=max&val1=1');
        expect(team('stuffed on less than 12% of runs', most('off_stuffed', 11))).toBe('?stat1=off_stuffed&op1=max&val1=12');
        expect(team('more than 10 deserved wins', least('deserved_wins', 11))).toBe('?stat1=deserved_wins&val1=10');
        expect(team('defenses under 0.2 EPA per play', most('def_epa_play', 0.15))).toBeUndefined();
        expect(team('a 50% success rate', least('off_success', 50), most('off_success', 50))).toBe('?stat1=off_success&val1=50');
        for (const q of ['QBs with more than 9 and fewer than 11 interceptions', 'QBs with at least 10 and at most 10 interceptions']) expect(read(q, { conditions: [least('pass_int', 10), most('pass_int', 10)], position: 'QB' })?.link).toBe('?stat1=pass_int&val1=10&stat2=pass_int&op2=max&val2=10&pos=QB');
        expect(team('exactly 12 games', least('games', 12), most('games', 12))).toBe('?stat1=games&val1=12&stat2=games&op2=max&val2=12');
        expect(team('30 takeaways', least('def_turnovers', 30))).toBeUndefined();
        expect(team('at most 6 takeaways per game', most('def_turnovers', 6))).toBe('?stat1=def_turnovers&op1=max&val1=6');
        // an order by the nearest stat is no answer; a search with a real limit is, and says what it left out
        expect(read('defenses with a top 10 success rate', { sort: 'def_success', not_covered: ['top 10'] }, ['team', 'cfb'])).toBeNull();
        expect(read('200 rushing yards in a game', { conditions: [least('rush_yards', 200)] })).toBeNull();
        expect(read('Jerry Rice Receiving Yards Since 2015', { sort: 'rec_yards', first_season: 2015 })?.unused.join()).toContain('Jerry Rice');
        expect(read('dual threat QBs with 4,000 passing yards', { ...yards, position: 'QB' })?.unused).toEqual(['dual threat']);
        expect(read('QBs with 4,000 yards and 9 yards per attempt', { ...yards, position: 'QB' })?.unused.length).toBeGreaterThan(0);
    });

    test('the paid test\'s own answers to the known questions, read again', () => {
        // Sonnet's and Haiku's answers of 2026-12-23 to sets 1 to 5 (344 questions each), as they came back. Set 6's are not here: it was
        // the measure then. The checks before 2026-12-26 read 338 and 305 of them right (3 and 23 wrong with nothing said).
        const known = new Map(readFileSync(new URL('./fixtures/season-ask-questions.tsv', import.meta.url), 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => { const [, , page, question, answer, query = ''] = l.split('\t'); return [`${page} ${question}`, { answer, query }]; }));
        const same = (page: string, search: string) => { const f = parseSeasonFinder(new URLSearchParams(search), finderSetup(...page.split('/') as [FinderKind, FinderLeague]).options); return `${page} ${JSON.stringify({ ...f, conditions: f.conditions.map((c) => JSON.stringify(c)).sort() })}`; };
        const score: Record<string, { asked: number; right: number; silent: number }> = {};
        for (const line of readFileSync(new URL('./fixtures/season-read-answers.jsonl', import.meta.url), 'utf8').split('\n').filter(Boolean)) {
            const [model, page, question, raw] = JSON.parse(line) as [string, string, string, unknown];
            const { answer, query } = known.get(`${page} ${question}`)!, [kind, league] = page.split('/') as [FinderKind, FinderLeague];
            const read = readFilter(raw, question, finderSetup, { kind, league });
            const right = (read ? same(`${read.kind}/${read.league}`, read.link) : 'none') === (answer === 'none' ? 'none' : same(answer, query));
            const s = score[model] ??= { asked: 0, right: 0, silent: 0 };
            s.asked++;
            if (right) s.right++; else if (read && !read.unused.length) s.silent++;
        }
        expect(score).toEqual({ 'claude-sonnet-5-6': { asked: 344, right: 343, silent: 1 }, 'claude-haiku-5-5': { asked: 344, right: 330, silent: 7 } });
    });

    test('the schema asks for what readFilter reads', () => {
        expect(Object.keys(READ).sort()).toEqual([...READ_SCHEMA.required].sort());
        expect(Object.keys(READ_SCHEMA.properties).sort()).toEqual([...READ_SCHEMA.required].sort());
    });
});

const message = (json: unknown, stop_reason = 'end_turn') => ({ stop_reason, usage: { input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 3000, output_tokens: 400 }, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(json) }] });
// Resolve the route once so the sequential reservation stress test measures
// the handler, without a module-loader round trip on every request.
const { POST } = await import('../src/pages/api/season-read');
const post = async (body: object, locals: object = {}, headers: Record<string, string> = {}) => {
    const url = new URL('https://gameonpaper.com/api/season-read');
    const res = await POST({ request: new Request(url, { method: 'POST', headers, body: JSON.stringify(body) }), url, locals: { preview: true, adminAuthed: true, ...locals } } as any) as Response;
    return { status: res.status, headers: res.headers, body: await res.json() as any };
};
const QUESTION = { kind: 'player', league: 'cfb', ask: 'lefty Ohio State quarterbacks with 4,000 yards since 2015' };
const spend = () => JSON.parse([...h.kv].find(([k]) => k.startsWith('claude:spend:'))?.[1] ?? 'null');

describe('POST /api/season-read', () => {
    test('a failed cache read cannot buy a second answer', async () => {
        h.env.SDV_API_CACHE = { ...kv(), get: async () => { throw new Error('unavailable'); } };
        const response = await post(QUESTION);
        expect(response.status).toBe(503);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.body).toEqual({ href: null, reason: 'unavailable' });
        expect(h.sent).toEqual([]);
    });

    test('only an admin can read the cache and malformed entries cannot leak or trigger another purchase', async () => {
        const get = vi.fn();
        h.env.SDV_API_CACHE = { ...kv(), get };
        expect((await post(QUESTION, { adminAuthed: false })).status).toBe(404);
        expect(get).not.toHaveBeenCalled();
        for (const entry of [false, '', {}, { failed: QUESTION.ask }, { failed: 'failed', json: READ }]) {
            get.mockResolvedValueOnce(entry);
            const response = await post(QUESTION);
            expect(response.status).toBe(503);
            expect(response.body).toEqual({ href: null, reason: 'unavailable' });
            expect(response.headers.get('cache-control')).toBe('no-store');
        }
        expect(h.sent).toEqual([]);
        expect(PRO_BUCKET.m.size).toBe(0);
        expect(spend()).toBeNull();
    });

    test('a provider stop reason cannot put the question into application logs', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            h.said.push(message(READ, QUESTION.ask));
            expect((await post(QUESTION)).body).toEqual({ href: null, reason: 'failed' });
            expect(log).toHaveBeenCalled();
            expect(JSON.stringify(log.mock.calls)).not.toContain(QUESTION.ask);
        } finally {
            log.mockRestore();
        }
    });

    test('a stalled cache read times out before any provider call', async () => {
        const started = Promise.withResolvers<void>();
        h.env.SDV_API_CACHE = { ...kv(), get: () => {
            started.resolve();
            return new Promise(() => {});
        } };
        vi.useFakeTimers();
        try {
            const res = post(QUESTION);
            await started.promise;
            await vi.advanceTimersByTimeAsync(2000);
            expect((await res).status).toBe(503);
            expect(h.sent).toHaveLength(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
    });

    test('a missing, failing, malformed or stalled reservation fails closed before spending', async () => {
        for (const bucket of [undefined, { get: async () => { throw new Error(); } },
            { get: async () => ({ json: async () => [] }) }, { get: async () => null, put: async () => null }]) {
            h.env.PRO_BUCKET = bucket;
            expect((await post(QUESTION)).status).toBe(503);
        }
        vi.useFakeTimers();
        try {
            const start = Promise.withResolvers<void>();
            h.env.PRO_BUCKET = { get: () => { start.resolve(); return new Promise(() => {}); } };
            const pending = post(QUESTION);
            await start.promise;
            await vi.advanceTimersByTimeAsync(2001);
            expect((await pending).status).toBe(503);
        } finally { vi.useRealTimers(); }
        expect(h.sent).toHaveLength(0);
    });

    test('acknowledgement loss keeps the claim, a successful KV hit needs no bucket', async () => {
        h.env.PRO_BUCKET = { ...PRO_BUCKET, put: async (...args: Parameters<typeof PRO_BUCKET.put>) => {
            await PRO_BUCKET.put(...args);
            throw new Error('lost acknowledgement');
        } };
        expect((await post(QUESTION)).status).toBe(503);
        h.env.PRO_BUCKET = PRO_BUCKET;
        expect((await post(QUESTION)).status).toBe(503);
        expect(h.sent).toHaveLength(0);
        const other = { ...QUESTION, ask: 'a different question' };
        h.said = [message(READ)];
        expect((await post(other)).status).toBe(200);
        h.env.PRO_BUCKET = undefined;
        expect((await post(other)).body.usd).toBe(0);
        expect(h.sent).toHaveLength(1);
    });

    test('a mismatched shard or unacknowledged version cannot authorize a paid read', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            for (const bad of [{ etag: '' }, { etag: '*' }, { etag: ' v ' }, { key: 'different' }, { size: undefined }, { size: 1 }]) {
                const put = vi.fn(async (key: string, body: string) => ({ key, etag: 'v', size: body.length, ...bad }));
                h.env.PRO_BUCKET = { get: async () => null, put };
                expect((await post(QUESTION)).status).toBe(503);
                expect(put).toHaveBeenCalledTimes(1);
            }
            const id = 'ab'.repeat(32);
            const stale = vi.fn(async (key: string, body: string) => ({ key, etag: 'v', size: body.length }));
            const prior = async (key: string) => ({ key, etag: 'v', size: 2, json: async () => ({}) });
            expect(await reserveRead({ get: prior, put: stale } as unknown as R2Bucket, id, 660)).toBeNull();
            expect(stale).toHaveBeenCalledTimes(1);
            const put = vi.fn();
            const get = async (key: string) => ({ key, etag: 'v', size: 73, json: async () => ({ ['cd'.repeat(32)]: 1000 }) });
            expect(await reserveRead({ get, put } as unknown as R2Bucket, id, 660)).toBeNull();
            expect(put).not.toHaveBeenCalled();
            expect(h.sent).toHaveLength(0);
            expect(JSON.stringify(log.mock.calls)).not.toContain(id);
        } finally { log.mockRestore(); }
    });

    test('only a throttle response warrants a retry, even when timing data mentions 429', () => {
        for (const reason of ['transport error after 429 ms', 'elapsed: 429 ms', 'attempt 429 failed'])
            expect(throttled(new Error(reason))).toBe(false);
        for (const reason of ['put: 429', 'HTTP 429', 'status 429', 'Too many requests', 'put: throttled (10058)'])
            expect(throttled(new Error(reason))).toBe(true);
        expect(throttled(Object.assign(new Error('HTTP 429'), { status: 503 }))).toBe(false);
    });

    test('throttled claims and unbilled releases re-read after one second', async () => {
        vi.useFakeTimers();
        try {
            const id = '13'.repeat(32);
            const put = vi.fn(PRO_BUCKET.put)
                .mockRejectedValueOnce(Object.assign(new Error(), { status: 429 }))
                .mockImplementationOnce(PRO_BUCKET.put)
                .mockRejectedValueOnce(new Error('put: throttled (10058)'));
            const get = vi.fn(PRO_BUCKET.get.bind(PRO_BUCKET));
            const pending = reserveRead({ get, put } as unknown as R2Bucket, id, 660);
            await vi.advanceTimersByTimeAsync(995);
            expect(put).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(100);
            const release = await pending;
            expect(release).toBeTypeOf('function');
            const done = release!();
            await vi.advanceTimersByTimeAsync(1100);
            await done;
            expect(get).toHaveBeenCalledTimes(4);
            expect(put).toHaveBeenCalledTimes(4);
            expect(PRO_BUCKET.m.get('quota/season-read/13.json')!.v).toBe('{}');
        } finally { vi.useRealTimers(); }
    });

    test.each(['get', 'put'] as const)('a KV %s that crosses UTC midnight at month end cannot authorize next month', async op => {
        vi.useFakeTimers({ toFake: ['Date'] });
        try {
            vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
            const real = kv();
            h.env.GOP_ADMIN = {
                ...real,
                [op]: async (key: string, value: string) => {
                    if (key === 'claude:spend:2026-12') vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
                    return op === 'put' ? real.put(key, value) : real.get(key, value);
                },
            };
            expect((await post(QUESTION)).status).toBe(503);
            expect(h.sent).toHaveLength(0);
            expect(h.kv.has('claude:spend:2027-01')).toBe(false);
            // A debit already acknowledged for December stays charged, with no provider call.
            expect(h.kv.has('claude:spend:2026-12')).toBe(op === 'put');
        } finally { vi.useRealTimers(); }
    });

    test.each(['get', 'put'] as const)('a delayed spend %s cannot start a late provider call', async (op) => {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
        const real = kv();
        h.env.GOP_ADMIN = {
            ...real,
            [op]: async (key: string, value: string) => {
                if (key.startsWith('claude:spend:')) clock.mockReturnValue(31_001);
                return op === 'put' ? real.put(key, value) : real.get(key, value);
            },
        };
        try {
            expect((await post(QUESTION)).status).toBe(503);
            expect(h.sent).toHaveLength(0);
            expect([...PRO_BUCKET.m.values()].map(entry => entry.v)).toEqual(['{}']);
        } finally { clock.mockRestore(); }
    });

    test('an unbilled provider status releases R2 even if the failure marker is lost', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        h.env.SDV_API_CACHE = { ...kv(), put: async () => { throw new Error('unavailable'); } };
        h.said = [Object.assign(new h.APIError(), { status: 400 }), message(READ)];
        expect((await post(QUESTION)).body.reason).toBe('failed');
        expect((await post(QUESTION)).body.href).not.toBeNull();
        expect(h.sent).toHaveLength(2);
    });

    test('storage failures report only the action, while duplicates stay quiet', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const id = 'af'.repeat(32);
        const bucket = { ...PRO_BUCKET } as unknown as R2Bucket;
        const release = await reserveRead(bucket, id, 660);
        expect(await reserveRead(bucket, id, 660)).toBeNull();
        expect(log).not.toHaveBeenCalled();
        bucket.put = async () => { throw new Error('secret ' + id); };
        await release!();
        bucket.get = async () => { throw new Error('secret ' + id); };
        expect(await reserveRead(bucket, id, 660)).toBeNull();
        expect(log.mock.calls).toEqual([
            ['season reservation: release storage failure'],
            ['season reservation: claim storage failure'],
        ]);
        log.mockRestore();
    });

    test('conditional writes preserve neighbors and a late release cannot free a replacement', async () => {
        const bucket = PRO_BUCKET as unknown as R2Bucket;
        const a = 'ab'.repeat(32), b = 'ab' + 'cd'.repeat(31);
        const now = vi.spyOn(Date, 'now').mockReturnValue(1000);
        try {
            const [one, two] = await Promise.all([reserveRead(bucket, a, 1), reserveRead(bucket, b, 10)]);
            expect(one).toBeTypeOf('function');
            expect(two).toBeTypeOf('function');
            expect(PRO_BUCKET.m.size).toBe(1);
            const state = () => JSON.parse(PRO_BUCKET.m.get('quota/season-read/ab.json')!.v);
            expect(state()).toEqual({ [a]: 2000, [b]: 11000 });
            now.mockReturnValue(2001);
            const replacement = await reserveRead(bucket, a, 5);
            await one!();
            expect(state()).toEqual({ [a]: 7001, [b]: 11000 });
            expect(await reserveRead(bucket, a, 5)).toBeNull();
            await replacement!();
            expect(state()).toEqual({ [b]: 11000 });
        } finally { now.mockRestore(); }
    });

    test('concurrent misses and retries after a lost write buy one read', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        h.env.SDV_API_CACHE = { ...kv(), put: async () => { throw new Error('unavailable'); } };
        h.said = [message(READ)];
        const pair = await Promise.all([post(QUESTION), post(QUESTION)]);
        h.env.SDV_API_CACHE = kv();
        expect(pair.map(r => r.status).sort()).toEqual([200, 503]);
        expect((await post(QUESTION)).status).toBe(503);
        expect(h.sent).toHaveLength(1);
        expect(spend().calls).toBe(1);
    });

    test('completed reads do not exhaust the concurrent reservation limit', async () => {
        h.said = Array.from({ length: 257 }, () => message(READ));
        for (let i = 0; i < 257; i++) {
            const answer = await post({ ...QUESTION, ask: 'question ' + i });
            expect(answer.status).toBe(200);
        }
        expect(h.sent).toHaveLength(257);
    });

    test('different workers racing the last monthly reservation cannot both spend', async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-24T17:00:00Z'));
        onTestFinished(() => { vi.useRealTimers(); });
        const now = new Date();
        const month = now.toISOString().slice(0, 7);
        const path = 'quota/season-budget/current.json';
        await PRO_BUCKET.put(path, JSON.stringify({ month, calls: 8, microUsd: 49_990_000 }));
        const read = () => monthlyBudget(PRO_BUCKET as unknown as R2Bucket, now);
        const [a, b] = await Promise.all([read(), read()]);
        expect(await a.reserve(0.0100001, 50, Date.now() + 5000)).toBe(false);
        const held = await Promise.all([a.reserve(0.01, 50, Date.now() + 5000), b.reserve(0.01, 50, Date.now() + 5000)]);
        expect(held.filter(Boolean)).toHaveLength(1);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v)).toEqual({ month, calls: 9, microUsd: 50_000_000 });
        expect(await (await read()).reserve(0.000001, 50, Date.now() + 5000)).toBe(false);
    });

    test('a late monthly acknowledgement keeps one debit and loses authority to spend', async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        onTestFinished(() => { vi.useRealTimers(); });
        const path = 'quota/season-budget/current.json';
        for (const start of ['2026-12-24T17:00:00Z', '2026-12-31T23:59:59Z']) {
            vi.setSystemTime(new Date(start));
            await PRO_BUCKET.put(path, JSON.stringify({ month: '2026-12', calls: 2, microUsd: 0 }));
            const put = vi.fn(async (...args: Parameters<typeof PRO_BUCKET.put>) => {
                const receipt = await PRO_BUCKET.put(...args);
                vi.setSystemTime(Date.now() + 1000);
                return receipt;
            });
            const budget = await monthlyBudget({ ...PRO_BUCKET, put } as unknown as R2Bucket, new Date());
            expect(await budget.reserve(0.01, 50, Date.now() + (start.includes('31T') ? 5000 : 1000))).toBe(false);
            expect(put).toHaveBeenCalledOnce();
            expect(JSON.parse(PRO_BUCKET.m.get(path)!.v)).toEqual({ month: '2026-12', calls: 3, microUsd: 10_000 });
        }
    });

    test('a stale snapshot can reserve the remaining balance only after a fresh read', async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-24T17:00:00Z'));
        onTestFinished(() => { vi.useRealTimers(); });
        const path = 'quota/season-budget/current.json';
        await PRO_BUCKET.put(path, JSON.stringify({ month: '2026-12', calls: 2, microUsd: 0 }));
        const budget = await monthlyBudget(PRO_BUCKET as unknown as R2Bucket, new Date());
        await PRO_BUCKET.put(path, JSON.stringify({ month: '2026-12', calls: 3, microUsd: 10 }));
        expect(await budget.reserve(0.01, 50, Date.now() + 5000)).toBe(true);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v)).toEqual({ month: '2026-12', calls: 4, microUsd: 10_010 });
        expect(await budget.reserve(0.01, 50, Date.now())).toBe(false);
        vi.setSystemTime(new Date('2027-01-01T00:00:00Z'));
        expect(await budget.reserve(0.01, 50, Date.now() + 5000)).toBe(false);
        const read = () => monthlyBudget(PRO_BUCKET as unknown as R2Bucket, new Date());
        const next = await Promise.all([read(), read()]);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v).calls).toBe(4);
        const results = await Promise.all(next.map(b => b.reserve(0.01, 50, Date.now() + 5000)));
        expect(results).toEqual([true, true]);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v)).toEqual({ month: '2027-01', calls: 2, microUsd: 20_000 });
        vi.setSystemTime(new Date('2026-12-31T23:59:59Z'));
        await expect(read()).rejects.toThrow('invalid monthly budget');
    });

    test('an explicitly partial reservation or monthly read is rejected before any write', async () => {
        const now = new Date(), month = now.toISOString().slice(0, 7);
        const put = vi.fn();
        const get = async (key: string) => ({
            key, etag: 'v', size: 500, range: { offset: 0, length: 2 },
            json: async () => key.includes('budget') ? { month, calls: 1, microUsd: 1000 } : {},
        });
        const bucket = { get, put } as unknown as R2Bucket;
        expect(await reserveRead(bucket, 'ab'.repeat(32), 660)).toBeNull();
        expect(put).not.toHaveBeenCalled();
        await expect(monthlyBudget(bucket, now)).rejects.toThrow('missing monthly budget');
    });

    test('a transport failure mentioning 429 cannot repeat a committed monthly debit', async () => {
        const now = new Date();
        const month = now.toISOString().slice(0, 7);
        const path = 'quota/season-budget/current.json';
        await PRO_BUCKET.put(path, JSON.stringify({ month, calls: 1, microUsd: 1000 }));
        const failure = Object.assign(new Error('transport error after 429 ms'), { status: 500 });
        const put = vi.fn(async (...args: Parameters<typeof PRO_BUCKET.put>) => {
            await PRO_BUCKET.put(...args);
            throw failure;
        });
        const budget = await monthlyBudget({ ...PRO_BUCKET, put } as unknown as R2Bucket, now);
        await expect(budget.reserve(0.01, 50, Date.now() + 5000)).rejects.toBe(failure);
        expect(put).toHaveBeenCalledTimes(1);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v)).toEqual({ month, calls: 2, microUsd: 11_000 });
    });

    test('a mismatched monthly receipt cannot authorize a provider call or retry the debit', async () => {
        const now = new Date();
        const month = now.toISOString().slice(0, 7);
        const original = await PRO_BUCKET.put('quota/season-budget/current.json', JSON.stringify({ month, calls: 1, microUsd: 1000 }));
        for (const receipt of [{ etag: original!.etag }, { key: 'another counter' }, { size: undefined }, { size: 1 }]) {
            const put = vi.fn(async (key: string, body: string) => ({ key, etag: 'v', size: body.length, ...receipt }));
            const budget = await monthlyBudget({ ...PRO_BUCKET, put } as unknown as R2Bucket, now);
            expect(await budget.reserve(0.01, 50, Date.now() + 5000)).toBe(false);
            expect(put).toHaveBeenCalledTimes(1);
        }
    });

    test('an incomplete monthly acknowledgement keeps the debit and never starts a provider request', async () => {
        h.counter = 'r2-v1';
        h.said = [message(READ)];
        const path = 'quota/season-budget/current.json';
        const month = new Date().toISOString().slice(0, 7);
        await PRO_BUCKET.put(path, JSON.stringify({ month, calls: 2, microUsd: 100 }));
        const put = vi.fn(async (...args: Parameters<typeof PRO_BUCKET.put>) => {
            const receipt = await PRO_BUCKET.put(...args);
            return args[0] === path && receipt ? { ...receipt, size: receipt.size - 1 } : receipt;
        });
        h.env.PRO_BUCKET = { ...PRO_BUCKET, put };
        expect((await post(QUESTION)).body).toEqual({ href: null, reason: 'ceiling' });
        expect(h.sent).toHaveLength(0);
        expect(put.mock.calls.filter(([key]) => key === path)).toHaveLength(1);
        expect(JSON.parse(PRO_BUCKET.m.get(path)!.v).calls).toBe(3);
    });

    test('shared mode requires a seeded counter, keeps the estimate and never falls back to KV', async ({ onTestFinished }) => {
        vi.useFakeTimers({ toFake: ['Date'] });
        vi.setSystemTime(new Date('2026-12-24T17:00:00Z'));
        onTestFinished(() => { vi.useRealTimers(); });
        const { claudeSpend } = await import('../src/resources/claude');
        const month = new Date().toISOString().slice(0, 7);
        const path = 'quota/season-budget/current.json';
        h.counter = 'r2-v1';
        h.said = [message(READ)];
        for (const value of [null, '{}', JSON.stringify({ month: 'old', calls: 0, microUsd: 0 })]) {
            if (value) await PRO_BUCKET.put(path, value);
            expect(await claudeSpend()).toBeNull();
            await post(QUESTION);
            expect(h.sent).toHaveLength(0);
        }
        await PRO_BUCKET.put(path, JSON.stringify({ month, calls: 0, microUsd: 0 }));
        for (const mode of ['', 'typo']) {
            h.counter = mode;
            expect(await claudeSpend()).toBeNull();
            await post(QUESTION);
            expect(h.sent).toHaveLength(0);
        }
        h.counter = 'r2-v1';
        const result = await post(QUESTION);
        expect(result.status).toBe(200);
        expect(h.sent).toHaveLength(1);
        expect((await claudeSpend())?.usd).toBeGreaterThan(result.body.usd);
        expect([...h.kv.keys()].some(k => k.startsWith('claude:spend:'))).toBe(false);
    });

    test('a question is read once, then kept', async () => {
        h.said = [message(READ)];
        const r = await post(QUESTION);
        expect([r.status, r.headers.get('cache-control')]).toEqual([200, 'no-store']);
        const to = new URL(r.body.href, 'https://gameonpaper.com');
        expect(to.pathname).toBe('/search/seasons');
        expect(Object.fromEntries(to.searchParams)).toEqual({ stat1: 'pass_yards', val1: '4000', from: '2015', team: '194', pos: 'QB', ask: QUESTION.ask, by: 'ai', unused: 'lefty', sig: expect.stringMatching(/^[0-9a-f]{64}$/) });
        // the page takes it as it is, and not with another number in it
        const { options } = finderSetup('player', 'cfb'), signed = (p: URLSearchParams) => isSignedRead(p, 's', options, parseSeasonFinder(p, options), p.get('ask')!);
        expect(await signed(to.searchParams)).toBe(true);
        to.searchParams.set('val1', '3000');
        expect(await signed(to.searchParams)).toBe(false);
        expect(r.body.usd).toBeCloseTo((100 * 2 + 3000 * 0.1 + 400 * 10) / 1e6, 10);
        expect(h.sent[0]).toMatchObject({ model: 'claude-sonnet-5-6', output_config: { format: { type: 'json_schema' } } });
        // the question, the page and the season are all that is sent about this request
        expect(Object.keys(JSON.parse(h.sent[0].messages[0].content))).toEqual(['question', 'asked_on', 'current_season']);
        expect((await post(QUESTION, { preview: false })).body).toMatchObject({ href: r.body.href, usd: 0 });
        expect(h.sent).toHaveLength(1);
        expect(spend()).toEqual({ usd: r.body.usd, calls: 1 });
    });

    test('no secret to sign the link with: nothing is bought', async () => {
        h.secret = undefined;
        expect((await post(QUESTION)).body).toEqual({ href: null, reason: 'unset' });
        expect(h.sent).toEqual([]);
    });

    test('nobody else, no other origin, no flag, no bad request: nothing is called', async () => {
        expect((await post(QUESTION, { adminAuthed: false })).status).toBe(404);
        expect((await post(QUESTION, { adminAuthed: undefined, plus: { email: 'a@example.com' } })).status).toBe(404);
        for (const flag of ['season-finder-ai-read', 'season-finder-ask']) expect((await post(QUESTION, { flagOverrides: { [flag]: false } })).status).toBe(404);
        expect((await post(QUESTION, {}, { origin: 'https://evil.example' })).status).toBe(403);
        for (const bad of [{}, { ...QUESTION, kind: 'x' }, { ...QUESTION, league: 'nba' }, { ...QUESTION, ask: 5 }, { ...QUESTION, ask: ' ' }, { ...QUESTION, model: 'claude-fable-5-2' }, { ...QUESTION, model: '__proto__' }]) expect((await post(bad)).status, JSON.stringify(bad)).toBe(400);
        h.key = undefined;
        expect((await post(QUESTION)).body).toEqual({ href: null, reason: 'unset' });
        expect(h.sent).toHaveLength(0);
    });

    test.each(['get', 'put'] as const)('a stalled spend %s releases local contention without sending a request', async op => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const started = Promise.withResolvers<void>();
        h.env.GOP_ADMIN = { ...kv(), [op]: () => {
            started.resolve();
            return new Promise(() => {});
        } };
        const { askClaude } = await import('../src/resources/claude');
        const request = () => askClaude({ model: 'claude-sonnet-5-6', system: 'Read a question',
            user: QUESTION.ask, schema: READ_SCHEMA, startBy: Date.now() + 30_000 });
        vi.useFakeTimers();
        try {
            const first = request();
            await started.promise;
            await vi.advanceTimersByTimeAsync(2000);
            expect(await first).toMatchObject({ ok: false, reason: 'ceiling' });
            expect(h.sent).toHaveLength(0);
            expect(vi.getTimerCount()).toBe(0);
        } finally { vi.useRealTimers(); }
        h.env.GOP_ADMIN = kv();
        h.said = [message(READ)];
        expect((await request()).ok).toBe(true);
    });
    test('invalid Worker deadlines never read or write the spend counter', async () => {
        const { askClaude } = await import('../src/resources/claude');
        const get = vi.fn(), put = vi.fn();
        h.env.GOP_ADMIN = { ...kv(), get, put };
        for (const startBy of [NaN, Infinity, -1, Date.now()]) {
            const answer = await askClaude({ model: 'claude-sonnet-5-6', system: 'Read a question', user: QUESTION.ask, schema: READ_SCHEMA, startBy });
            expect(answer).toMatchObject({ ok: false, reason: 'unavailable', usd: 0 });
        }
        expect(get).not.toHaveBeenCalled();
        expect(put).not.toHaveBeenCalled();
        expect(h.sent).toHaveLength(0);
    });

    test('answer and failure cache errors omit storage details and prompt digests', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        h.env.SDV_API_CACHE = { ...kv(), put: (key: string) => { throw new Error('sensitive ' + key); } };
        h.said = [message(READ), new Error('timeout')];
        expect((await post(QUESTION)).body.href).toBeTruthy();
        expect((await post({ ...QUESTION, ask: 'A different question' })).body.reason).toBe('failed');
        expect(errors.mock.calls.filter(([line]) => line === 'season read: cache write failed')).toHaveLength(2);
        expect(JSON.stringify(errors.mock.calls)).not.toMatch(/sensitive|season-read:|[a-f0-9]{64}/);
    });
    test('a saturated counter remains readable but cannot overflow', async () => {
        const { claudeSpend } = await import('../src/resources/claude');
        const month = 'claude:spend:' + new Date().toISOString().slice(0, 7);
        h.kv.set(month, JSON.stringify({ usd: 0, calls: Number.MAX_SAFE_INTEGER - 1 }));
        h.said = [message(READ)];
        expect((await post(QUESTION)).body.href).toBeTruthy();
        expect((await claudeSpend())?.calls).toBe(Number.MAX_SAFE_INTEGER);
        expect((await post({ ...QUESTION, ask: 'New request' })).body.reason).toBe('ceiling');
        expect(h.sent).toHaveLength(1);
    });
    test('another digest cannot debit a stale total while the first answer is pending in this isolate', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const provider = Promise.withResolvers<ReturnType<typeof message>>();
        h.said = [provider.promise, message(READ)];
        const first = post(QUESTION);
        const second = { ...QUESTION, ask: 'Which other players met the criteria?' };
        try {
            await vi.waitFor(() => expect(h.sent).toHaveLength(1));
            const blocked = await post(second);
            expect(blocked.status).toBe(503);
            expect(blocked.body).toEqual({ href: null, reason: 'unavailable' });
            expect(h.sent).toHaveLength(1);
            expect(JSON.stringify(log.mock.calls)).not.toContain(second.ask);
        } finally {
            provider.resolve(message(READ));
            await first;
        }
        expect((await post(second)).status).toBe(200);
        expect(h.sent).toHaveLength(2);
        expect(spend().calls).toBe(2);
    });
    test('refuses an unaffordable provisional debit and invalid monthly records before calling the provider', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const month = 'claude:spend:' + new Date().toISOString().slice(0, 7);
        const cases = [{ usd: 49.99999, calls: 9 }, { usd: -1, calls: 0 }, { usd: 0, calls: -1 }, { usd: 3, calls: 0.5 }];
        for (const [index, value] of cases.entries()) {
            h.kv.set(month, JSON.stringify(value));
            const answer = await post({ ...QUESTION, ask: QUESTION.ask + ' ' + index });
            expect(answer.body).toEqual({ href: null, reason: 'ceiling' });
            expect(spend()).toEqual(value);
        }
        expect(h.sent).toHaveLength(0);
    });
    test('at the month\'s ceiling, or when the spend can\'t be read, nothing is called', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const month = `claude:spend:${new Date().toISOString().slice(0, 7)}`;
        for (const v of ['{"usd":50,"calls":9}', '{"usd":"x"}', 'not json', 'null']) {
            h.kv.set(month, v);
            expect((await post(QUESTION)).body, v).toEqual({ href: null, reason: 'ceiling' });
        }
        expect(h.sent).toHaveLength(0);
        h.kv.set(month, '{"usd":49.9,"calls":9}');
        h.said = [message(READ)];
        expect((await post(QUESTION)).body.href).not.toBeNull();
        expect(spend().calls).toBe(10);
    });

    test('malformed provider usage retains the provisional debit and does not buy a retry', async () => {
        const answer = message(READ);
        let previous = 0;
        const cases = [null, {}, { ...answer.usage, output_tokens: -1 }, { ...answer.usage, input_tokens: 0.5 },
            { ...answer.usage, cache_read_input_tokens: '100' }];
        for (const [i, usage] of cases.entries()) {
            h.said = [{ ...answer, usage }];
            const question = { ...QUESTION, ask: QUESTION.ask + ' ' + i };
            expect((await post(question)).body).toEqual({ href: null, reason: 'failed' });
            expect(spend().usd).toBeGreaterThan(previous);
            previous = spend().usd;
            expect((await post(question)).body).toEqual({ href: null, reason: 'failed' });
            expect(spend()).toEqual({ calls: i + 1, usd: previous });
        }
        expect(h.sent).toHaveLength(cases.length);
    });

    test('bad content after valid usage fails safely and keeps the recorded call', async () => {
        const answer = message(READ);
        const cases = [null, [...answer.content, null], [...answer.content, { type: 'text' }], [...answer.content, { type: 'text', text: 2 }]];
        for (const [i, content] of cases.entries()) {
            h.said = [{ ...answer, content }];
            const question = { ...QUESTION, ask: QUESTION.ask + ' ' + i };
            for (let j = 0; j < 2; j++) expect((await post(question)).body).toEqual({ href: null, reason: 'failed' });
        }
        expect(h.sent).toHaveLength(cases.length);
        expect(spend().calls).toBe(cases.length);
        expect(spend().usd).toBeGreaterThan(0);
    });

    test('a failed call is counted when it may have been billed, and not bought again right away', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const refused = Object.assign(new h.APIError('rate limited'), { status: 429 });
        let usd = 0;
        const cases: [unknown, boolean][] = [[new Error('timed out'), true], [refused, false], [message(READ, 'refusal'), true], [message(READ, 'max_tokens'), true], [message(READ, 'schema_enforcement_failed'), true]];
        for (const [i, [said, billed]] of cases.entries()) {
            h.said = [said];
            const q = { ...QUESTION, ask: `${QUESTION.ask} ${i}` };
            expect((await post(q)).body).toEqual({ href: null, reason: 'failed' });
            const before = usd;
            usd = spend().usd;
            if (billed) expect(usd).toBeGreaterThan(before); else expect(usd).toBe(before);
            expect((await post(q)).body).toEqual({ href: null, reason: 'failed' });
        }
        expect(h.sent).toHaveLength(cases.length);
    });

    test('a spend that can\'t be written down stops the call; one that can\'t be corrected stays at its most', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const real = kv();
        h.env.GOP_ADMIN = { ...real, put: async () => { throw new Error('KV down'); } };
        expect((await post(QUESTION)).body).toEqual({ href: null, reason: 'ceiling' });
        expect(h.sent).toHaveLength(0);
        let n = 0;
        h.env.GOP_ADMIN = { ...real, put: async (k: string, v: string) => { if (n++) throw new Error('KV down'); return real.put(k, v); } };
        h.said = [message(READ)];
        const r = await post(QUESTION);
        expect(r.body.href).not.toBeNull();
        expect(spend().usd).toBeGreaterThan(r.body.usd);
    });

    test('a question with no search in it says so, and opens nothing', async () => {
        h.said = [message({ ...READ, can_search: false })];
        expect((await post({ ...QUESTION, ask: 'who won the Heisman' })).body).toMatchObject({ href: null, reason: 'nothing to search for' });
    });
});

test('the rules still read what they read alone', () => {
    // the two share the finder's parser: a link by the rules and one by a model are the same link
    const rules = askSeasonFinder('Ohio State quarterbacks with 4,000 yards since 2015', { kind: 'player', league: 'cfb' }, finderSetup);
    expect(rules.filter).toEqual(readFilter({ ...READ, not_covered: [] }, QUESTION.ask, finderSetup)!.filter);
});
