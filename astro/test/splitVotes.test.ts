import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ kv: undefined as unknown }));
vi.mock('cloudflare:workers', () => ({ env: { get GOP_ADMIN() { return store.kv; } } }));
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));

import { blank, COACH_IS_TEAM, draftOf, keptCharts, looseEnds, makeFit, merge, pastWanted, prune, wanted } from '../src/admin/splitState';
import { CHART_PRESETS } from '../src/utils/chartPresets';
import { GET, POST } from '../src/pages/admin/api/split-vote';
import { isFlagName } from '../src/utils/features';
import { splitSteps } from '../src/utils/splitSteps';
import { answerGaps, CHART_COSTS, FREE_CHARTS, familyLists, STAT_SCOPES, STAT_STARTS, STATS, TEAM_STATS } from '../src/utils/splitStats';
import { applyChanges, CHANGES_MAX, cleanAnswers, GENERAL_MAX, NOTE_MAX, NOTES_PER_SAVE, pastToday, SPLIT_LIMIT, SPLITS, splitKey, splitRateKey, type SplitChange, type SplitRecord } from '../src/utils/splitVotes';

const items = SPLITS.groups.flatMap((g) => g.items);
const asked = SPLITS.questions.flatMap((s) => s.items);
let data: Map<string, string>;
let failPut = false;
const kv = {
    get: async (k: string, o?: unknown) => { const v = data.get(k) ?? null; return v !== null && o ? JSON.parse(v) : v; },
    put: async (k: string, v: string) => { if (failPut && k.startsWith('splitvote:')) throw new Error('429'); data.set(k, v); },
    list: async ({ prefix, cursor }: { prefix: string; cursor?: string }) => {
        // one key a page, so a reader that ignores the cursor loses voters
        const keys = [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
        const at = Number(cursor ?? 0);
        const done = at + 1 >= keys.length;
        return { keys: keys.slice(at, at + 1).map((name) => ({ name })), list_complete: done, cursor: done ? undefined : String(at + 1) };
    },
};
beforeEach(() => { data = new Map(); failPut = false; store.kv = kv; vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => vi.restoreAllMocks());

const jack = { user: 'jack', name: 'Jack', role: 'reviewer', source: 'secret' };
const post = async (body: unknown, { user = jack as unknown, authed = true, headers = {} as Record<string, string>, raw = false } = {}) => {
    const request = new Request('https://gop.test/admin/api/split-vote', {
        method: 'POST', body: raw ? body as string : JSON.stringify(body), headers: { 'content-type': 'application/json', origin: 'https://gop.test', ...headers },
    });
    const r = await POST({ request, locals: { adminAuthed: authed, adminUser: user } } as never);
    return { status: r.status, body: await r.json() as Record<string, any>, headers: r.headers };
};
const get = async (authed = true) => {
    const r = await GET({ locals: { adminAuthed: authed } } as never);
    return { status: r.status, body: await r.json() as Record<string, any> };
};

describe('the list on /admin/splits', () => {
    it('is whole: ids are unique, suggestions exist, questions linked from items exist', () => {
        const ids = [...items.map((i) => i.id), ...SPLITS.groups.map((g) => g.id), ...asked.map((q) => q.id)];
        expect(new Set(ids).size).toBe(ids.length);
        for (const q of asked) expect(q.options.map((o) => o.id), q.id).toContain(q.rec);
        const qs = new Set(asked.map((q) => q.id));
        for (const i of items) {
            if (i.question && i.question !== 'stats') expect(qs, i.id).toContain(i.question);
            expect(i.path, i.id).toMatch(/^$|^\/(?!preview)/);
            expect(['f', 's', 'p', 'r', '-'], i.id).toContain(i.level);
        }
    });
    it('asks whether to go public for 88 previews, each by the name of its own flag', () => {
        const ready = items.filter((i) => i.open !== undefined);
        expect(ready).toHaveLength(88);
        expect(ready.filter((i) => !isFlagName(i.id)).map((i) => i.id)).toEqual([]);
        // the rest say what they wait for
        expect(ready.filter((i) => i.open)).toHaveLength(12);
    });
    it('shows a picture, or why not, and the way to every page', () => {
        const dir = join(import.meta.dirname, '../public/assets/img/splits');
        const files = new Set(readdirSync(dir));
        const used = new Set<string>();
        for (const i of items) {
            expect(!!i.pic, i.id).toBe(!i.nopic);
            if (i.pic) used.add(`${i.pic}.webp`);
            expect(splitSteps(i.go, i.path).length, i.id).toBeGreaterThan(1);
        }
        for (const p of [...asked.flatMap((q) => q.pics), ...SPLITS.statPics]) {
            used.add(`${p.pic}.webp`);
            const item = items.find((i) => i.id === p.id);
            expect(p.name && p.go ? true : !!item, p.pic).toBe(true);
        }
        for (const q of asked) expect(q.pics.length, q.id).toBeGreaterThan(0);
        expect([...used].filter((f) => !files.has(f))).toEqual([]);
        expect([...files].filter((f) => !used.has(f))).toEqual([]);
        expect(splitSteps('', '/year/2025/players/passing')).toEqual(['College football', 'Players', 'Player stats', 'Passing']);
    });
});

describe('the stats, one by one', () => {
    const rows = STAT_SCOPES.flatMap((s) => s.families.flatMap((f) => f.rows));
    const names = Object.fromEntries(rows.map((r) => [r.cells.length === 1 && !r.cells[0].side ? r.cells[0].k : r.id, r.name]));
    const today = (k: string) => { const t = STATS.find((s) => s.k === k)!.today; return t === 'm' ? null : t; };
    const ends = (free: Iterable<string>, charts = FREE_CHARTS) => { const f = new Set(free); const own = new Set(TEAM_STATS.map((s) => s.k)); return looseEnds(STATS, (k) => (own.has(k) ? (f.has(k) ? 'f' : 'p') : null), names, [...charts]).map((e) => e.why); };

    it('has every team stat of the chart builder and Team Leaders in one family, once', () => {
        expect(TEAM_STATS).toHaveLength(187);
        expect(STATS.map((s) => s.k).filter((k) => !k.includes(':')).sort()).toEqual(TEAM_STATS.map((s) => s.k).sort());
        expect(new Set(STATS.map((s) => s.k)).size).toBe(STATS.length);
        expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
        for (const r of rows) expect(r.cells.length, r.id).toBeGreaterThan(0);
        for (const [c, t] of Object.entries(COACH_IS_TEAM)) { expect(names[`coach:${c}`], c).toBeTruthy(); expect(TEAM_STATS.some((s) => s.k === t), t).toBe(true); }
        expect(Object.groupBy(TEAM_STATS, (s) => s.today)).toMatchObject({ f: { length: 12 }, m: { length: 150 }, p: { length: 25 } });
    });
    it('fills whole answers with the numbers it names', () => {
        expect(Object.fromEntries(STAT_STARTS.map((s) => [s.id, s.free.length]))).toEqual({ main: 12, some: 26, fits: 39, charts: 19, more: 135, now: 162 });
        expect(Object.fromEntries(STAT_STARTS.map((s) => [s.id, answerGaps(new Set(s.free)).length]))).toEqual({ main: 1, some: 4, fits: 0, charts: 12, more: 4, now: 1 }); // more: no ready-made chart reads the red zone
        // it takes nothing Plus holds today
        expect(STAT_STARTS.find((s) => s.id === 'fits')!.free.filter((k) => today(k) === 'p')).toEqual([]);
    });
    it('needs fewer free stats once a chart is dropped', () => {
        expect(Object.fromEntries(CHART_COSTS.filter((c) => c.back > 4).map((c) => [c.label, c.back]))).toEqual({ 'Pace and efficiency': 14, 'Moving the ball and finishing': 5 });
        expect(CHART_COSTS.filter((c) => c.plus).map((c) => c.label)).toEqual(['Pace and efficiency', 'Moving the ball and finishing']);
        const main = STAT_STARTS.find((s) => s.id === 'main')!.free;
        const a = blank();
        const fit = () => makeFit(main, STATS, names, keptCharts(a, [...CHART_PRESETS]));
        // the two Plus charts start out of it, a vote for free brings them back, and a vote for Plus says what stands
        expect(fit().size).toBe(39);
        for (const c of CHART_COSTS) if (c.plus) a.charts[c.key] = 'f';
        expect(fit().size).toBe(67);
        for (const c of CHART_COSTS) if (c.plus) a.charts[c.key] = 'p';
        expect(fit().size).toBe(39);
        for (const c of CHART_COSTS) a.charts[c.key] = 'x';
        expect([...fit()].sort()).toEqual([...main].sort());
    });
    it('says in words what an answer keeps', () => {
        const of = (id: string) => { const f = new Set(STAT_STARTS.find((s) => s.id === id)!.free); return familyLists((s) => f.has(s.k)); };
        expect(of('main')).toEqual([{ title: 'Main numbers', rows: ['Adjusted EPA per play', 'EPA per play', 'Success rate', 'Yards per play'].map((name) => ({ name, parts: 'net, offense and defense' })) }]);
        expect(of('some')[0].rows[1]).toEqual({ name: 'EPA per play', parts: 'net, offense and defense on all plays; offense and defense on passes and runs' });
        // the counts the two last answers quote
        const opened = (id: string) => STAT_STARTS.find((s) => s.id === id)!.free.filter((k) => today(k) === null).length;
        expect([opened('more'), opened('now'), opened('some')]).toEqual([123, 150, 14]);
    });
    it('points out a Plus number that follows from free ones, uneven sides and shut charts', () => {
        const start = (id: string) => STAT_STARTS.find((s) => s.id === id)!.free;
        expect(ends(start('main'), [])).toEqual([]);
        expect(ends(start('now'), [])).toEqual([expect.stringContaining('Share of available yards gained is Plus, but follows from')]);
        const more = ends(start('more'), []);
        expect(more).toContainEqual(expect.stringMatching(/^EPA per game is Plus, but follows from Total EPA, which is free \(9 places\)/));
        expect(more).toContainEqual(expect.stringMatching(/^EPA per drive is Plus, but follows from Total EPA and Total drives/));
        expect(more).toContainEqual(expect.stringContaining('Starting field position: net is Plus, but offense and defense are free'));
        expect(ends(['red_zone_success_off'], [])).toContainEqual('Success in the red zone: offense and defense differ.');
        expect(ends(['success_off_pass', 'success_def_pass'], [])).toContainEqual(expect.stringContaining('Success rate: the pass or run split is free while the number for all plays is Plus'));
        expect(ends(start('charts'))).not.toContainEqual(expect.stringContaining('ready-made'));
        expect(ends(start('main'))).toContainEqual(expect.stringContaining('ready-made charts kept free would need Plus'));
        // an undecided stat never counts, and today's player boards have one gap of their own
        const now = looseEnds(STATS, today, names).map((e) => e.why);
        expect(now).toContainEqual('Passers: Total EPA is Plus, but follows from EPA per dropback and Dropbacks, which are free.');
        expect(now.filter((w) => !/^(Passers|Rushers|Receivers): /.test(w))).toEqual(['3 coach columns repeat team stats at another level: Success Rate, Yards/Play and Success Allowed.']);
    });
});

describe('split votes', () => {
    const [q, q2] = asked;
    const f0 = items[0].id;
    const mine = { votes: { [q.id]: q.rec }, notes: { general: 'ok', [`f_${f0}`]: 'keep' }, levels: { [f0]: 'p' }, groups: { [SPLITS.groups[0].id]: 'as' }, stats: { EPAplay_off: 'f', 'passing:TEPA': 'p' }, past: { 'g_g-teams': 'p', 'f_board-team-stats': 't', 's_EPAplay': 'l', 'a_t-main': 'f' }, charts: { [CHART_COSTS[0].key]: 'x' }, open: { 'cfb-stadiums': 'y', 'legal-pages': 'n' } };
    const changes: SplitChange[] = Object.entries(mine).flatMap(([part, o]) => Object.entries(o).map(([k, v]) => ({ f: `${part}/${k}`, v })));
    const body = { me: 'jack', changes };
    const saved = () => JSON.parse(data.get(splitKey('jack'))!) as SplitRecord;

    it('saves a named person’s answers and shows everyone’s', async () => {
        const a = await post(body);
        expect(a.status).toBe(200);
        expect(a.headers.get('cache-control')).toContain('no-store');
        expect(a.body.row).toMatchObject({ user: 'jack', ...mine });
        await post({ me: 'akshay', changes }, { user: { user: 'akshay', name: 'Akshay', role: 'reviewer' } });
        const { body: b } = await get();
        expect(b.rows.map((r: any) => r.name)).toEqual(['Akshay', 'Jack']);
        expect(b.rows[1]).toEqual(a.body.row);
    });

    it('is closed without a sign-in, and to sign-ins with no name', async () => {
        expect((await get(false)).status).toBe(401);
        expect((await post(body, { authed: false })).status).toBe(401);
        expect((await post(body, { user: null })).status).toBe(403);
        expect((await post({ me: 'bot', changes }, { user: { user: 'bot', name: 'bot', role: 'service' } })).status).toBe(403);
        expect(data.size).toBe(0);
    });

    it('never saves one person’s page under the account signed in since', async () => {
        const r = await post(body, { user: { user: 'akshay', name: 'Akshay', role: 'reviewer' } });
        expect(r.status).toBe(409);
        expect(data.size).toBe(0);
    });

    it('refuses other sites, other types and other shapes', async () => {
        expect((await post(body, { headers: { origin: 'https://evil.test' } })).status).toBe(403);
        expect((await post(body, { headers: { 'content-type': 'text/plain' } })).status).toBe(415);
        expect((await post('{', { raw: true })).status).toBe(400);
        const list = [{}, null, 'x', [null], [{ f: 1, v: 'a' }], [{ f: 'votes/x' }], [{ f: 'votes/x', v: 'a', at: -1 }], Array(CHANGES_MAX + 1).fill(changes[0]), Array(NOTES_PER_SAVE + 1).fill({ f: 'notes/general', v: 'x' })];
        for (const b of [[], null, { changes }, { me: 'jack' }, ...list.map((c) => ({ me: 'jack', changes: c }))]) expect((await post(b)).status).toBe(400);
        expect((await post({ me: 'jack', changes: [{ f: 'notes/general', v: 'x'.repeat(300_000) }] })).status).toBe(413);
        expect([...data.keys()].filter((k) => k.startsWith('splitvote:'))).toEqual([]);
    });

    it('changes only the answers sent, and takes the longest comments the page allows', async () => {
        await post(body);
        await post({ me: 'jack', changes: [{ f: `votes/${q2.id}`, v: q2.rec }, { f: `levels/${f0}`, v: null }] });
        expect(saved()).toMatchObject({ ...mine, votes: { [q.id]: q.rec, [q2.id]: q2.rec }, levels: {} });
        for (let n = 0; n < items.length; n += NOTES_PER_SAVE) {
            const r = await post({ me: 'jack', changes: items.slice(n, n + NOTES_PER_SAVE).map((i) => ({ f: `notes/f_${i.id}`, v: '’'.repeat(NOTE_MAX) })) });
            expect(r.status).toBe(200);
        }
        expect(Object.keys(saved().notes)).toHaveLength(items.length + 1);
    });

    it('says try again when the store refuses the write, and stops at the limit', async () => {
        failPut = true;
        expect((await post(body)).status).toBe(503);
        failPut = false;
        data.set(splitRateKey('jack', Math.floor(Date.now() / 1000)), String(SPLIT_LIMIT.perWindow));
        expect((await post(body)).status).toBe(429);
        store.kv = undefined;
        expect((await post(body)).status).toBe(503);
        expect((await get()).status).toBe(503);
    });

    it('keeps only answers to what the page asks, and reads past a broken record', async () => {
        const c = cleanAnswers({
            votes: { [q.id]: 'nope', gone: 'a', constructor: 'a' }, levels: { [f0]: 'toString', [items[1].id]: 'f' }, groups: { nope: 'as' }, stats: { EPAplay_off: 'r', nope: 'f', constructor: 'f' }, past: { 's_nope': 'p', 'f_cfb-stadiums': 'p', 'f_board-team-stats': 'x' }, charts: { nope: 'x', [CHART_COSTS[0].key]: 'f2' }, open: { 'cfb-stadiums': 'yes', 'bball-hub': 'y', nope: 'y' },
            notes: { general: 'y'.repeat(5000), f_nope: 'x', [q.id]: '  ', [q2.id]: 3 }, extra: 1,
        })!;
        expect(c).toEqual({ votes: {}, levels: { [items[1].id]: 'f' }, groups: {}, stats: {}, past: {}, charts: {}, open: {}, notes: { general: 'y'.repeat(GENERAL_MAX) } });
        await post({ me: 'jack', changes: [{ f: 'votes/gone', v: 'a' }, { f: 'constructor', v: 'a' }, { f: '__proto__/x', v: 'a' }, { f: `votes/${q.id}`, v: 'nope' }] });
        expect(saved()).toMatchObject({ ...blank(), at: {} });
        data.set('splitvote:broken', '{"user":"broken"}');
        expect((await get()).body.rows.map((r: any) => r.user)).toEqual(['jack']);
    });

    it('two devices that overwrote each other end with both answers, the newer one where they differ', () => {
        const rec = (a: ReturnType<typeof applyChanges>) => ({ user: 'jack', name: 'Jack', role: 'reviewer', ts: 1, ...a }) as SplitRecord;
        const [A, B] = [`votes/${q.id}`, `votes/${q2.id}`];
        const phone = rec(applyChanges(null, [{ f: A, v: q.rec }, { f: 'notes/general', v: 'phone' }], 100));
        // the laptop's save read the store before the phone's arrived, so the phone's answers are gone from it
        const laptop = rec(applyChanges(null, [{ f: B, v: q2.rec }, { f: 'notes/general', v: 'laptop' }], 200));
        const m = merge({ answers: phone, at: phone.at }, { answers: laptop, at: laptop.at }, new Set());
        expect(m.lost).toEqual([A]);
        expect(m.answers.notes.general).toBe('laptop');
        const healed = applyChanges(laptop, [{ f: A, v: q.rec, at: m.at[A] }], 300);
        expect(healed).toMatchObject({ votes: { [q.id]: q.rec, [q2.id]: q2.rec }, notes: { general: 'laptop' }, at: { [A]: 100 } });
        // sent again late, it never wins over a newer answer, a clearing included
        const cleared = rec(applyChanges(rec(healed), [{ f: A, v: null }], 400));
        expect(applyChanges(cleared, [{ f: A, v: q.rec, at: 100 }], 500).votes[q.id]).toBeUndefined();
        expect(merge({ answers: phone, at: phone.at }, { answers: cleared, at: cleared.at }, new Set()).answers.votes[q.id]).toBeUndefined();
    });
});

describe('past seasons', () => {
    it('follow the page, then its group, then the rule, and otherwise stay as today', () => {
        const a = blank();
        expect(pastWanted(a, 'f_x', 'g_y')).toEqual({ v: null, from: 'today' });
        a.votes.past = 'leave';
        expect(pastWanted(a, 'f_x', 'g_y').v).toBe(null);
        a.votes.past = 'plus';
        expect(pastWanted(a, 'f_x', 'g_y')).toEqual({ v: 'p', from: 'rule' });
        a.past.g_y = 't';
        expect(pastWanted(a, 'f_x', 'g_y')).toEqual({ v: 't', from: 'parent' });
        a.past.f_x = 'f';
        expect(pastWanted(a, 'f_x', 'g_y')).toEqual({ v: 'f', from: 'own' });
    });
    it('say what each page does today', () => {
        const now = (id: string) => pastToday(items.find((i) => i.id === id)!);
        expect(['board-team-stats', 'board-player-stats', 'board-coaches', 'nfl-coordinators', 'team-leaders', 'nfl-player-war'].map(now)).toEqual(['t', 't', 'p', 'p', 'p', 'p']);
        const rule = asked.find((q) => q.id === 'past')!.options.map((o) => o.id);
        expect(rule).toEqual(expect.arrayContaining(['plus', 'seasons', 'free', 'leave']));
    });
});

describe('two tabs of one person', () => {
    it('takes newer answers but keeps the ones not saved yet', () => {
        const here = { answers: { ...blank(), votes: { a: '2', b: '1' } }, at: { 'votes/a': 1, 'votes/b': 1 } };
        const there = { answers: { ...blank(), votes: { a: '9', b: '3' }, notes: { a: 'n' } }, at: { 'votes/a': 5, 'votes/b': 5, 'notes/a': 5 } };
        const m = merge(here, there, new Set(['votes/a']));
        expect(m).toEqual({ answers: { ...blank(), votes: { a: '2', b: '3' }, notes: { a: 'n' } }, at: { 'votes/a': 1, 'votes/b': 5, 'notes/a': 5 }, lost: [] });
    });
    it('ends on the newer answer when it arrives while an older save is still under way', () => {
        const said = (v: string, t: number) => ({ answers: { ...blank(), votes: { a: v } }, at: { 'votes/a': t } });
        // saved here at 200, not answered yet; the list already has another device's from 300
        const during = merge({ answers: said('mine', 0).answers, at: {} }, said('remote', 300), new Set(['votes/a']));
        expect(during.answers.votes.a).toBe('mine');
        const answered = merge(during, said('mine', 200), new Set());
        expect(merge(answered, said('remote', 300), new Set())).toEqual({ ...said('remote', 300), lost: [] });
    });
    it('forgets a stored answer to what the page no longer asks', () => {
        const d = { answers: { ...blank(), votes: { a: '1', gone: '2' } }, at: { 'votes/a': 1, 'votes/gone': 2 }, touched: ['votes/gone', 'votes/a'] };
        expect(prune(d, (f) => f === 'votes/a')).toEqual({ answers: { ...blank(), votes: { a: '1' } }, at: { 'votes/a': 1 }, touched: ['votes/a'] });
    });
    it('stores its draft beside the other tab’s, and drops what has been saved', () => {
        const one = draftOf({ answers: { ...blank(), levels: { x: 'p' } }, at: {} }, new Set(['levels/x']), null, new Set());
        const two = draftOf({ answers: { ...blank(), votes: { a: '1' } }, at: {} }, new Set(['votes/a']), one, new Set());
        expect(two).toEqual({ answers: { ...blank(), votes: { a: '1' }, levels: { x: 'p' } }, at: {}, touched: ['votes/a', 'levels/x'] });
        const after = draftOf({ answers: { ...blank(), levels: { x: 'p' } }, at: { 'levels/x': 7 } }, new Set(), two, new Set(['levels/x']));
        expect(after).toEqual({ answers: { ...blank(), votes: { a: '1' }, levels: { x: 'p' } }, at: { 'levels/x': 7 }, touched: ['votes/a'] });
    });
    it('counts an item’s own vote before the group’s', () => {
        const i = { id: 'x', level: 's', group: 'g' };
        expect(wanted(blank(), i)).toBe(null);
        expect(wanted({ ...blank(), groups: { g: 'as' } }, i)).toBe('s');
        expect(wanted({ ...blank(), groups: { g: 'p' } }, i)).toBe('p');
        expect(wanted({ ...blank(), groups: { g: 'p' }, levels: { x: 'f' } }, i)).toBe('f');
    });
});

it('votes stay opinions: only the page and its route read them', () => {
    const src = join(import.meta.dirname, '../src');
    const users = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.(ts|astro|svelte|js|mjs)$/.test(f))
        .filter((f) => /splitVotes|splitItems|\/splitStats'|splitvote:/.test(readFileSync(join(src, f), 'utf8'))).map((f) => f.replaceAll('\\', '/')).sort();
    expect(users).toEqual(['admin/splitState.ts', 'components/admin/SplitAnswer.astro', 'components/admin/SplitPast.astro', 'pages/admin/api/split-vote.ts', 'pages/admin/splits.astro', 'utils/splitStats.ts', 'utils/splitVotes.ts']);
});
