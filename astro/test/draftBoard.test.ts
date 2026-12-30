// The draft page and the reader's board ('bball-draft-board', ACC-2026-0465) on five real drafts, with the college player behind each pick
// worked out apart from the site (fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/draft-board.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { BOARD_SIZE, boardStore, boardText, draftClass, draftHeld, draftPool, moveTo, nameWords, packPlayers, RATED_MINUTES, readBoard, seasonsByPlayer, typedPlayer, unpackPlayers, writeBoard, type BoardPlayer, type DraftLeague, type DraftRow, type ValueRow } from '../src/utils/draftBoard';
import { FLAGS } from '../src/utils/features';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

const zip = (columns: string[], rows: unknown[][]) => rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]])));
const DRAFT = Object.fromEntries((['mbb', 'wbb'] as const).map((l) => [l, zip(FIX.draftColumns, FIX[l].draft)])) as unknown as Record<DraftLeague, DraftRow[]>;
const VALUES = Object.fromEntries((['mbb', 'wbb'] as const).map((l) => [l, zip(FIX.valueColumns, FIX[l].values)])) as unknown as Record<DraftLeague, ValueRow[]>;
const FLAGG = '5041939';
/** Picks neither the listed id nor the name finds; the college player each one is, looked up by hand. */
const BY_HAND: Record<string, [string, number]> = { 'mbb 2008 30': ['15187', 2008], 'mbb 2008 47': ['34658', 2008], 'wbb 2019 3': ['3913903', 2019], 'wbb 2019 4': ['3917453', 2019] };

describe('the class', () => {
    for (const league of ['mbb', 'wbb'] as const) for (const [year, key] of Object.entries<Record<string, [string, number] | null>>(FIX[league].expected)) {
        test(`${league} ${year}: every pick is the college player the answer key has, on that season`, () => {
            const picks = draftClass(league, Number(year), DRAFT[league], VALUES[league]);
            expect(picks.map((p) => p.pick)).toEqual(Object.keys(key).map(Number).sort((a, b) => a - b));
            const checked: string[] = [];
            for (const p of picks) {
                const name = `${league} ${year} ${p.pick}`, want = key[p.pick] ?? BY_HAND[name] ?? null;
                if (!key[p.pick] && p.id) checked.push(name);
                expect(p.id && [p.id, p.last!.season], `${name} ${p.name}`).toEqual(want);
            }
            expect(checked).toEqual(Object.keys(BY_HAND).filter((k) => k.startsWith(`${league} ${year} `)));
        });
    }
    test('names compare without accents, punctuation or a suffix', () => {
        expect(nameWords('D.J. Wagner Jr.')).toEqual(['dj', 'wagner']);
        expect(nameWords('Angela Dugalić')).toEqual(['angela', 'dugalic']);
    });
    test('an id in the draft list that belongs to someone else is not used', () => {
        const flagg = DRAFT.mbb.find((r) => r.season === 2025 && r.overall_pick === 1)!;
        const other = VALUES.mbb.find((v) => v.season === 2025 && !v.player.endsWith('Flagg'))!;
        const picks = (r: DraftRow) => draftClass('mbb', 2025, [r], VALUES.mbb);
        expect(picks({ ...flagg, athlete_uid: `s:40~l:46~a:${other.player_id}` })[0].id).toBe(FLAGG);
        expect(picks({ ...flagg, athlete_uid: `s:40~l:46~a:${other.player_id}`, college_id: null })[0]).toMatchObject({ id: null, last: null });
    });
    test('a name that fits two teammates is nobody', () => {
        // Cody Martin went 36th in 2019; his twin Caleb was at Nevada with him
        const cody = { ...DRAFT.mbb.find((r) => r.season === 2019 && r.athlete_full_name === 'Cody Martin')!, athlete_uid: null };
        const id = (name: string) => draftClass('mbb', 2019, [{ ...cody, athlete_full_name: name }], VALUES.mbb)[0].id;
        expect([id('Cody Martin'), id('Caleb Martin'), id('C. Martin')]).toEqual(['3138161', '3138160', null]);
    });
    test('a less ambiguous older season cannot settle a tie between teammates', () => {
        const pick = DRAFT.mbb.find((r) => r.season === 2019 && r.athlete_full_name === 'Cody Martin')!;
        const twins = VALUES.mbb.filter((v) => /^(Cody|Caleb) Martin$/.test(v.player) && (v.season === 2019 || v.player === 'Cody Martin'));
        expect(new Set(twins.map((v) => v.season)).size).toBeGreaterThan(1);
        expect(draftClass('mbb', 2019, [{ ...pick, athlete_uid: null, athlete_full_name: 'C. Martin' }], twins)[0].id).toBeNull();
    });
    test('a draft is held once every listed pick through the last round is named', () => {
        // 2026's own class, and the one of 2019 standing in for 2027's
        const year = (season: number, keep = (_: DraftRow) => true, from = season === 2026 ? 2026 : 2019) => DRAFT.wbb.filter((r) => r.season === from && keep(r)).map((r) => ({ ...r, season }));
        expect(draftHeld([...year(2026), ...year(2027)], 2027)).toBe(true);
        expect(draftHeld([...year(2026), ...year(2027, (r) => r.round < 3)], 2027)).toBe(false);
        expect(draftHeld([...year(2026), ...year(2027).map((r) => ({ ...r, athlete_full_name: null }))], 2027)).toBe(false);
        const partial = year(2027);
        partial[partial.length - 1] = { ...partial.at(-1)!, athlete_full_name: null };
        expect(draftHeld([...year(2026), ...partial], 2027)).toBe(false);
        expect(draftHeld(year(2026), 2027)).toBe(false);
        // asked for a draft still to come, ESPN sends the last one again
        expect(draftHeld([...year(2026), ...year(2027, () => true, 2026)], 2027)).toBe(false);
    });
    test('a season listed twice keeps the row with more minutes', () => {
        const row = VALUES.mbb.find((v) => String(v.player_id) === FLAGG)!;
        expect(seasonsByPlayer([{ ...row, min: 60, box_bpm: -5 }, row, { ...row, min: 70 }]).get(FLAGG)).toEqual([row]);
    });
});

describe("the reader's board", () => {
    const players: BoardPlayer[] = draftClass('mbb', 2025, DRAFT.mbb, VALUES.mbb).map((p) => ({ key: p.id ?? `p${p.pick}`, name: p.name, team: '', bpm: p.last?.box_bpm ?? null, pick: p.pick }));
    const keys = (b: BoardPlayer[]) => b.map((p) => p.key);
    test('the packed list comes back whole, box plus-minus to the tenth shown', () => {
        expect(unpackPlayers(packPlayers(players))).toEqual(players.map((p) => ({ ...p, bpm: p.bpm === null ? null : Number(p.bpm.toFixed(1)) })));
        expect(unpackPlayers('')).toEqual([]);
        expect(unpackPlayers(packPlayers([{ ...players[0], name: 'A|B' }]))[0]).toMatchObject({ name: 'A B', pick: 1 });
    });
    test('a kept order comes back; anything broken is the draft order', () => {
        const mine = moveTo(players, 9, 0);
        expect(readBoard(writeBoard(mine), players, false)).toEqual(mine);
        for (const bad of [null, '', '{', '{}', '3', 'null', '[1,[],["",""],["nobody","Nobody",""]]']) expect(readBoard(bad, players, false), String(bad)).toEqual(players);
    });
    test('a past class stays whole: a short or repeated record is filled in draft order', () => {
        const short = writeBoard([players[4], players[4], players[2]]);
        expect(keys(readBoard(short, players, false))).toEqual([players[4], players[2], ...players.filter((_, i) => i !== 4 && i !== 2)].map((p) => p.key));
    });
    test("a typed name that is a listed player's is that player, not a second one", () => {
        expect(typedPlayer(' cooper  FLAGG ', players)).toBe(players[0]);
        const jr = players.find((p) => / Jr\.$/.test(p.name))!;
        expect(typedPlayer(jr.name.replace(' Jr.', ''), players)).toBe(jr);
        expect(typedPlayer('Someone  Abroad', players)).toEqual({ key: 'x:someone abroad', name: 'Someone Abroad', team: '', bpm: null, pick: null });
        expect(typedPlayer('李月汝', players)).toMatchObject({ key: 'x:李月汝', name: '李月汝' });
    });
    test('a typed player who later joins the list keeps one saved rank through the draft', () => {
        const typed = typedPlayer(players[2].name, []);
        const saved = writeBoard([players[1], typed, players[2]]);
        expect(readBoard(saved, players, true)).toEqual([players[1], players[2]]);
        expect(readBoard(saved, players, false).slice(0, 3)).toEqual([players[1], players[2], players[0]]);
    });
    test('an upcoming board holds what the reader added, and keeps a player who left the search', () => {
        const typed = { key: 'x:someone abroad', name: 'Someone Abroad', team: '', bpm: null, pick: null };
        expect(readBoard(null, players, true)).toEqual([]);
        expect(readBoard(writeBoard([typed, players[1]]), players, true)).toEqual([typed, players[1]]);
        expect(readBoard(writeBoard([players[1]]), [], true)).toEqual([{ ...players[1], bpm: null, pick: null }]);
        const many = Array.from({ length: BOARD_SIZE + 5 }, (_, i) => ({ ...typed, key: `x:${i}` }));
        expect(readBoard(writeBoard(many), [], true)).toHaveLength(BOARD_SIZE);
        expect(boardStore('mbb', 2027, true)).not.toBe(boardStore('mbb', 2027, false));
    });
    test('a move lands where asked and never outside the list', () => {
        expect(moveTo(['a', 'b', 'c', 'd'], 0, 2)).toEqual(['b', 'c', 'a', 'd']);
        expect(moveTo(['a', 'b', 'c', 'd'], 3, -9)).toEqual(['d', 'a', 'b', 'c']);
        expect(moveTo(['a', 'b', 'c', 'd'], 1, 99)).toEqual(['a', 'c', 'd', 'b']);
        expect(moveTo(['a', 'b'], 5, 0)).toEqual(['a', 'b']);
    });
    test('the copied text', () => {
        expect(boardText('My board', [{ ...players[0], team: 'DUKE' }, { key: 'x:a', name: 'A B', team: '', bpm: null, pick: null }], 'https://x')).toBe('My board\n1. Cooper Flagg, DUKE (went 1)\n2. A B\nhttps://x');
    });
    test('the search on an upcoming class: rated players by box plus-minus, then the rest by minutes', () => {
        const pool = draftPool(VALUES.mbb, 2027), rated = pool.filter((v) => v.min >= RATED_MINUTES);
        expect(pool.length).toBeGreaterThan(300);
        expect(rated.length).toBeGreaterThan(0);
        expect(pool.slice(0, rated.length)).toEqual([...rated].sort((a, b) => b.box_bpm! - a.box_bpm!));
        expect(pool.slice(rated.length).map((v) => v.min)).toEqual(pool.slice(rated.length).map((v) => v.min).sort((a, b) => b - a));
        expect(new Set(pool.map((v) => v.player_id)).size).toBe(pool.length);
    });
});

describe("the page, 'bball-draft-board'", () => {
    let container: Awaited<ReturnType<typeof AstroContainer.create>>;
    let down = '', held: number[] = [], through = 9, repeated = false; // the newest class's last round listed; whether it is the one before again
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        [down, held, through, repeated] = ['', [], 9, false];
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.from.mockReset();
        sdv.from.mockImplementation(async ({ schema }: { schema: string }, table: string, p: Record<string, string>) => {
            if (table === down) throw new Error(`${table} is down`);
            if (table === 'draft') {
                const league = schema === 'wnba' ? 'wbb' : 'mbb';
                // the classes held are real ones moved to the asked years, the newest to the newest
                const real = [...new Set(DRAFT[league].map((r) => r.season))].sort((a, b) => b - a), newest = Math.max(...held);
                return [...DRAFT[league], ...held.flatMap((y) => DRAFT[league].filter((r) => r.season === real[repeated ? 0 : newest - y] && (y !== newest || r.round <= through)).map((r) => ({ ...r, season: y })))].filter((r) => r.season >= Number(p.season__gte) && r.season <= Number(p.season__lte));
            }
            if (table === 'player_value') return VALUES[schema as DraftLeague].filter((v) => v.season === Number(p.season) && v.min >= Number(p.min__gte));
            return [];
        });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const flags = (...f: string[]) => ({ preview: true, flagOverrides: bballOnly(...f) });
    const ON = flags('bball-draft-board');
    const get = async (path: string, locals: Record<string, unknown> = ON) => {
        const [, league, file] = /^\/(\w+)\/(\w+)/.exec(path)!;
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/${league}/${file}.astro`);
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: { ...locals } as unknown as App.Locals });
        return { status: res.status, html: await res.text() };
    };
    const text = (html: string) => html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]*>/g, ' ').replaceAll('&#39;', "'").replaceAll('&quot;', '"').replace(/\s+/g, ' ').trim();
    const row = (html: string, id: string) => text(html.split(`data-player="${id}">`)[1].split('</tr>')[0]);
    const last = (league: DraftLeague, id: string) => VALUES[league].filter((v) => String(v.player_id) === id).sort((a, b) => b.season - a.season)[0];
    const plus = (v: number) => (v > 0 ? '+' : '') + v.toFixed(1);

    test('off: the site 404 with no read', async () => {
        for (const path of ['/mbb/draft?season=2025', '/wbb/draft']) await expect(get(path, flags())).rejects.toThrow('/404'); // the page rewrites; the container can't serve the target
        expect(sdv.from).not.toHaveBeenCalled();
    });
    test("the class: pick order, each player's own numbers and link", async () => {
        const { html, status } = await get('/mbb/draft?season=2025');
        expect(status).toBe(200);
        expect([...html.matchAll(/data-pick="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(Array.from({ length: 59 }, (_, i) => i + 1));
        const v = last('mbb', FLAGG);
        expect(row(html, FLAGG)).toMatch(new RegExp(`^1 Cooper Flagg DUKE .*${[plus(v.box_bpm!), plus(v.box_obpm!), plus(v.box_dbpm!), v.min.toLocaleString('en-US')].join(' ').replaceAll('+', '\\+')} DAL F 6'8"$`));
        expect(html).toContain(`href="/mbb/players/${FLAGG}`);
        expect(text(html.split('data-pick="16"')[1].split('</tr>')[0])).toContain('Yang Hansen — — — — — MEM');
        expect(withoutRoot(html)).not.toMatch(/\bNaN\b|\bundefined\b|>null</);
    });
    test("the women's page reads the WNBA draft", async () => {
        const { html } = await get('/wbb/draft?season=2026');
        expect(html).toContain('2026 WNBA draft');
        expect(text(html)).toContain('1 Azzi Fudd');
        expect(withoutRoot(html)).not.toMatch(/\bNaN\b|\bundefined\b|>null</);
    });
    test('the College seasons tab: a page Plus will sell, so a visitor has no tab for it until Plus launches', async () => {
        const tabs = (html: string) => [...html.matchAll(/<a [^>]*href="[^"]*\/draft[^"]*"[^>]*>(Class|My board|College seasons[^<]*)</g)].map((m) => m[1]);
        expect(tabs((await get('/mbb/draft?season=2025')).html)).toEqual(['Class', 'My board', 'College seasons']);
        const was = [FLAGS.mbb, FLAGS['bball-draft-board']];
        FLAGS.mbb = FLAGS['bball-draft-board'] = 'on';
        try {
            expect(tabs((await get('/mbb/draft?season=2025', { flagOverrides: bballOnly('bball-draft-board') })).html)).toEqual(['Class', 'My board']);
            expect(tabs((await get('/mbb/draft?season=2025', { flagOverrides: { ...bballOnly('bball-draft-board'), 'gop-plus': true } })).html)).toEqual(['Class', 'My board', 'College seasons (Plus)']);
        } finally { [FLAGS.mbb, FLAGS['bball-draft-board']] = was; }
    });
    test('college seasons: every rated season of a pick, newest first, and the change', async () => {
        const { html } = await get('/mbb/draft?view=seasons&season=2019');
        const heads = [...html.split('id="draft-seasons"')[1].split('</thead>')[0].matchAll(/>(\d{4}-\d{2})</g)].map((m) => Number(m[1].slice(0, 4)) + 1);
        expect(heads[0]).toBe(2019);
        expect(heads).toEqual([...heads].sort((a, b) => b - a));
        const by = seasonsByPlayer(VALUES.mbb.filter((v) => v.season <= 2019 && v.season >= 2014));
        const linked = Object.values<[string, number] | null>(FIX.mbb.expected['2019']).flatMap((e) => (e ? [e[0]] : []));
        const grown = linked.filter((id) => by.get(id)!.filter((v) => v.min >= RATED_MINUTES).length > 1);
        expect(grown.length).toBeGreaterThan(20);
        for (const id of grown) {
            const mine = by.get(id)!, rated = mine.filter((v) => v.min >= RATED_MINUTES), cells = row(html, id).split(' ').slice(-heads.length - 1);
            const want = [...heads.map((s) => mine.find((x) => x.season === s)?.box_bpm ?? null), rated[0].box_bpm! - rated.at(-1)!.box_bpm!];
            want.forEach((v, i) => (v === null ? expect(cells[i], `${id} ${i}`).toBe('—') : expect(Math.abs(Number(cells[i]) - v), `${id} ${i} ${cells[i]} ${v}`).toBeLessThan(0.0506)));
        }
    });
    test('the board: a past class in draft order, and the next one empty with a search', async () => {
        const { listedSeasons } = await import('../src/basketball/config');
        const current = listedSeasons('mbb').at(-1)!;
        held = [current - 1];
        const past = await get('/mbb/draft?view=board&season=2025');
        expect(past.html.split('id="draft-board"')[1]).toMatch(/Cooper Flagg[\s\S]*Dylan Harper[\s\S]*VJ Edgecombe/);
        if (current !== 2027) return;
        const { html } = await get('/mbb/draft?view=board');
        expect(html).toContain('My 2027 NBA draft board');
        expect(html).toContain('id="draft-add"');
        expect(html).not.toContain('<tr data-key');
        // after the first round the board is still the reader's own; with the last one, a bare board is that class
        [held, through] = [[current - 1, current], 1];
        expect((await get('/mbb/draft?view=board')).html).toContain('id="draft-add"');
        // a copy of the last class under the next year is not that draft
        [through, repeated] = [9, true];
        const copy = await get('/mbb/draft?view=board');
        expect(copy.html).toContain('id="draft-add"');
        expect(copy.html).not.toContain('<tr data-key');
        expect((await get('/mbb/draft')).html).toContain('2026 NBA draft');
        repeated = false;
        held = [current - 1, current];
        const drafted = await get('/mbb/draft?view=board');
        expect(drafted.html).toContain('<tr data-key');
        expect(drafted.html).not.toContain('id="draft-add"');
    });
    test('the class of a draft still to come is the last one held', async () => {
        const { listedSeasons } = await import('../src/basketball/config');
        const current = listedSeasons('mbb').at(-1)!;
        held = [current - 1];
        for (const q of ['', `?season=${current}`, '?season=1999', '?season=abc']) expect((await get(`/mbb/draft${q}`)).html, q).toContain(`${current - 1} NBA draft`);
    });
    test('either read failing is the 503', async () => {
        for (const table of ['draft', 'player_value']) { down = table; expect((await get('/mbb/draft?season=2025')).status, table).toBe(503); }
    });
    test('a class with no ratings loaded is shown but not kept', async () => {
        const { prepareDraft } = await import('../src/routes/basketball/draftBoard');
        const kept = async (season: number) => {
            const set = vi.fn(), r = await prepareDraft({ locals: { ...ON }, url: new URL(`https://gameonpaper.com/mbb/draft?season=${season}`), response: { headers: new Headers() }, cache: { set } } as any, 'mbb');
            return { year: 'year' in r && r.year, picks: 'picks' in r && r.picks.length, last: set.mock.lastCall![0] };
        };
        expect(await kept(2025)).toMatchObject({ year: 2025, picks: 59, last: { tags: ['mbb'] } });
        const rows = sdv.from.getMockImplementation()!;
        sdv.from.mockImplementation(async (s: unknown, table: string, p: { season: string }) => (table === 'player_value' && Number(p.season) === 2025 ? [] : rows(s, table, p)));
        expect(await kept(2025)).toEqual({ year: 2025, picks: 59, last: false });
        expect((await get('/mbb/draft?season=2025')).html).toContain('College ratings are unavailable for 2025');
        sdv.from.mockImplementation(async (s: unknown, table: string, p: unknown) => (table === 'player_value' ? [] : rows(s, table, p)));
        expect(await kept(2025)).toEqual({ year: 2025, picks: 59, last: false });
    });
    test("an admin's overrides stay on the page's links", async () => {
        const { html } = await get('/mbb/draft?season=2025&flags=bball-draft-board:on');
        const hrefs = [...html.split('id="draft"')[1].split('</table>')[0].matchAll(/(?:href|option value)="(\/mbb\/(?:draft|players)[^"]*)"/g)].map((m) => m[1]);
        expect(hrefs.length).toBeGreaterThan(50);
        expect(hrefs.filter((h) => !h.includes('flags=bball-draft-board%3Aon'))).toEqual([]);
    });
});
