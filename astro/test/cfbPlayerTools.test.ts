// ACC-2026-0554 to 0557, 0562 and 0564: player scores, position rooms, starters above the line, player lists and weekly movers, on
// real rows of the published college tables (test/fixtures/README.md, cfb-player-tools.json.gz). The scores are held to a second
// calculation of the same rule, written in Python over the published files (`oracle`).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { checkFreeColumns } from './helpers/plusLock';
import { JSDOM } from 'jsdom';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
type Packed = { columns: string[]; rows: unknown[][] };
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-player-tools.json.gz', import.meta.url))).toString()) as Record<string, any>;
const { oracle } = raw as { oracle: Record<string, { count: number; line: number; spread: number; average: number; players: [string, number, number][] }> };
const unpack = (p: Packed): Row[] => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));
const DATA: Record<string, Record<string, Row[]>> = Object.fromEntries(['2024', '2025', '2026'].map((y) => [y, Object.fromEntries(Object.entries(raw[y]).map(([t, p]) => [t, unpack(p as Packed)]))]));

const feed = { fail: [] as string[], empty: false, calls: [] as { table: string; query: Row }[] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string, query: Row) => {
        feed.calls.push({ table, query });
        if (feed.fail.includes(table) || feed.fail.includes(`${table}:${query.season}`)) throw new Error('down');
        if (feed.empty) return [];
        const rows = DATA[query.season]?.[table] ?? [];
        return rows.filter((r) => ['position_group', 'position_abbreviation', 'window_unit'].every((k) => !(k in query) || !(k in r) || String(r[k]) === query[k]));
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));

const { positionScores, teamLines, SCORE_POSITIONS } = await import('../src/utils/playerScores');
const { ROOMS, positionRooms } = await import('../src/utils/positionRooms');
const { MOVERS_SHOWN, moverWeeks, openingWeek, teamMoves } = await import('../src/utils/movers');
const { retrievePlayerScore } = await import('../src/resources/playerScores');
const { prepareMovers, preparePlayerList, preparePositionRooms } = await import('../src/routes/playerTools');
const { playerList } = await import('../src/utils/playerLists');
const { default: Rooms } = await import('../src/components/teamtools/PositionRooms.astro');
const { default: List } = await import('../src/components/teamtools/PlayerList.astro');
const { default: Movers } = await import('../src/components/teamtools/Movers.astro');
const { default: Score } = await import('../src/components/player/CfbPlayerScore.astro');

const of = (y: string) => ({ passing: DATA[y].passing, usage: DATA[y].usage_players, punting: DATA[y].usage_st_punters, teams: DATA[y].team_summaries, kicks: DATA[y].usage_st_kickers }) as any;
const PLUS = { 'gop-plus': true };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.fail = []; feed.empty = false; feed.calls = []; });

function request(path: string, params: Row = {}, locals: Row = {}) {
    const cache: Row[] = [];
    return { astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals, cache: { set: (v: Row) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const html = async (Page: any, props: unknown, path = '/', locals: Row = {}) =>
    withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb', ...locals } as any }));
const shown = (h: string) => h.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const clean = (h: string) => expect(shown(h)).not.toMatch(/\bNaN\b|undefined|Infinity|\bnull\b/);
const table = (h: string, id: string) => h.split(`id="${id}"`)[1]?.split('</table>')[0] ?? '';
const bodyRows = (h: string, id: string) => (table(h, id).split('<tbody')[1]?.match(/<tr/g) ?? []).length;

describe('scores', () => {
    test.each(SCORE_POSITIONS)('%s: the line, the spread and each score agree with the second calculation', (position) => {
        const s = positionScores(of('2025'), position, 2025)!, o = oracle[position];
        expect(s.players).toHaveLength(o.count);
        expect(s.line).toBeCloseTo(o.line, 3);
        expect(s.spread).toBeCloseTo(o.spread, 3);
        expect(s.average).toBeCloseTo(o.average, 3);
        const mine = new Map(s.players.map((p) => [p.id, p]));
        for (const [id, score, band] of o.players) {
            expect(mine.get(id)!.score).toBeCloseTo(score, 1);
            expect(mine.get(id)!.band).toBeCloseTo(band, 1);
        }
        expect(s.players.every((p) => p.score >= 0 && p.score <= 100 && p.band > 0)).toBe(true);
    });
    test('receivers have no score in a season whose plays leave the target out, and early weeks draw no line', () => {
        expect(positionScores(of('2024'), 'WR', 2024)).toBeNull();
        expect(positionScores(of('2024'), 'QB', 2024)).not.toBeNull();
        expect(positionScores({ ...of('2025'), usage: DATA['2025'].usage_players.slice(0, 200) }, 'RB', 2025)).toBeNull();
        expect(positionScores(of('2025'), 'QB', 2013)).toBeNull();
    });
    test('the line splits the power conference starters it is drawn from in half', () => {
        const rows = of('2025'), s = positionScores(rows, 'QB', 2025)!;
        const lines = teamLines({ QB: s }, rows.teams.map((t: Row) => Number(t.team_id)));
        const power = new Set(s.players.filter((p) => p.power).map((p) => p.teamId));
        const starters = lines.filter((l) => power.has(l.teamId) && l.counts.QB.scored);
        const above = starters.filter((l) => l.counts.QB.above).length;
        expect(Math.abs(above - starters.length / 2)).toBeLessThanOrEqual(1);
        expect(lines.every((l) => l.above <= l.scored && l.counts.QB.scored <= 1)).toBe(true);
    });
    test('one player: his place, the panel, and what stays behind Plus', async () => {
        const top = oracle.QB.players[0][0], score = (await retrievePlayerScore('QB', top, 2025))!;
        expect(score.rank).toBe(1);
        expect(score.count).toBe(oracle.QB.count);
        expect(feed.calls.map((c) => c.table).sort()).toEqual(['passing', 'team_summaries', 'usage_players']);
        const props = { season: 2025, name: score.player.name, score, unavailable: '' };
        const open = await html(Score, props), locked = await html(Score, props, '/', { flagOverrides: PLUS });
        for (const h of [open, locked]) { clean(h); expect(h).toContain('id="player-score-value"'); expect(shown(h)).toContain(`1 of ${oracle.QB.count}`); }
        expect(open).toContain('id="player-score-parts"');
        expect(locked).not.toContain('id="player-score-parts"');
        // the last row is the median starter's value above average (score.line), not his EPA
        const parts = [...new JSDOM(open).window.document.querySelectorAll('#player-score-parts tr')].map((r) => [...r.children].map((c) => c.textContent));
        expect(parts.map(([label]) => label)).toEqual(['Dropbacks and runs', 'Total EPA', 'EPA/play', 'Average QB EPA/play', 'EPA/game vs. average', "Typical starter's EPA/game vs. average"]);
        expect(parts.slice(4).map(([, v]) => Number(v))).toEqual([score.player.value, oracle.QB.line].map((v) => Number(v.toFixed(2))));
        expect(open).toContain('id="player-score-games"');
        expect(locked).toContain('id="player-score-plus"');
        expect(await html(Score, { ...props, score: null, unavailable: 'Not enough plays yet.' })).toContain('Not enough plays yet.');
        expect(await retrievePlayerScore('QB', '1', 2025)).toBeNull();
    });
    test('one empty table beside full ones is an outage, not a player without a score', async () => {
        const kept = DATA['2025'].passing;
        DATA['2025'].passing = [];
        await expect(retrievePlayerScore('QB', '1', 2025)).rejects.toThrow('without rows');
        DATA['2025'].passing = kept;
    });
});

describe('position rooms', () => {
    test('every rank is a standard ranking of its own value, and a missing room is missing', () => {
        const teams = positionRooms(of('2025'), 2025);
        expect(teams.length).toBeGreaterThan(120);
        for (const { key } of ROOMS) {
            const list = teams.flatMap((t) => (t.rooms[key] ? [t.rooms[key]!] : []));
            expect(list.length).toBeGreaterThan(100);
            for (const r of list) expect(r.rank).toBe(1 + list.filter((x) => x.value > r.value).length);
        }
    });
    test('the board, one room with its change since last season, and the starters', async () => {
        const all = request('/rooms?season=2025'), board = await preparePositionRooms(all.astro);
        const h = await html(Rooms, board, '/rooms?season=2025');
        clean(h);
        expect(bodyRows(h, 'rooms-table')).toBe(board.teams!.length);
        expect(all.cache.at(-1)).toMatchObject({ tags: ['season'] });
        const one = await preparePositionRooms(request('/rooms?season=2025&room=qb').astro);
        expect(one.before).not.toBeNull();
        const open = await html(Rooms, one, '/rooms?season=2025&room=qb');
        // a share of the plays is 0 to 1 in the data and 0 to 100 on the page
        const shares = [...open.matchAll(/(\d+)%/g)].map((m) => Number(m[1]));
        expect(shares.length).toBeGreaterThan(0);
        expect(Math.max(...shares)).toBeLessThanOrEqual(100);
        expect(shares).not.toContain(0);
        expect(open).toContain('&lt;1%');
        clean(open);
        expect(bodyRows(open, 'room-table')).toBe(one.teams!.length);
        const starter = one.teams!.find((t) => t.rooms.qb!.players.length)!.rooms.qb!.players[0];
        expect(open).toContain(`/players/${starter.id}`);
        const starters = await preparePositionRooms(request('/rooms?season=2025&view=starters').astro);
        expect(starters.scored).toEqual([...SCORE_POSITIONS]);
        const s = await html(Rooms, starters, '/rooms?season=2025&view=starters');
        clean(s);
        expect(bodyRows(s, 'starters-table')).toBe(starters.lines.length);
        expect((await preparePositionRooms(request('/rooms?season=2024&view=starters').astro)).scored).not.toContain('WR');
    });
    test('once Plus launched, a reader without it gets the first ten teams by average rank and the quarterbacks, whatever the address asks', async () => {
        const plus = { flagOverrides: PLUS }, free = await preparePositionRooms(request('/rooms?sort=k&dir=asc&room=wr', {}, plus).astro);
        expect([free.room, free.sort, free.ascending, free.locked]).toEqual([null, 'average', false, true]);
        // the capture's full season is 2025
        const past = await preparePositionRooms(request('/rooms?season=2025').astro);
        const cut = await html(Rooms, { ...past, locked: true }, '/rooms?season=2025', plus);
        checkFreeColumns(cut, await html(Rooms, past, '/rooms?season=2025'), 'rooms-plus', 'rooms-table', 10, ['Team', 'Avg. Rank', 'QB']);
    });
    test('a failed read is a 503 kept out of the cache; a failed season before only drops the change; no rows is a page that says so', async () => {
        feed.fail = ['usage_players'];
        const down = request('/rooms?season=2025'), props = await preparePositionRooms(down.astro);
        expect([props.teams, down.astro.response.status]).toEqual([null, 503]);
        expect(await html(Rooms, props)).toContain('id="rooms-unavailable"');
        feed.fail = ['usage_players:2024'];
        const half = request('/rooms?season=2025&room=qb'), part = await preparePositionRooms(half.astro);
        expect([part.before, half.astro.response.status]).toEqual([null, 200]);
        expect(half.cache.some((c) => c && c.tags)).toBe(false);
        clean(await html(Rooms, part));
        feed.fail = []; feed.empty = true;
        const none = await preparePositionRooms(request('/rooms?season=2025').astro);
        expect(none.teams).toEqual([]);
        expect(await html(Rooms, none)).toContain('id="rooms-empty"');
    });
    test('an empty room gives its own reason, and starters before anyone has a score is a line of text, not zeros', async () => {
        const wr = await html(Rooms, await preparePositionRooms(request('/rooms?season=2024&room=wr').astro));
        expect(wr).toContain('too few incompletions name their target');
        const starters = await preparePositionRooms(request('/rooms?season=2025&view=starters').astro);
        const early = await html(Rooms, { ...starters, scored: [] });
        expect(early).toContain('id="starters-empty"');
        expect(early).not.toContain('id="starters-table"');
        feed.empty = true;
        for (const room of ['qb', 'wr']) {
            const h = await html(Rooms, await preparePositionRooms(request(`/rooms?season=2025&room=${room}`).astro));
            expect(h).toContain('No position rooms for 2025 yet.');
            expect(h).not.toContain('incompletions');
        }
    });
    test('what the address asks for that does not exist is the plain board', async () => {
        const p = await preparePositionRooms(request('/rooms?season=1901&room=nope&sort=nope&view=nope').astro);
        expect([p.season, p.view, p.room, p.sort]).toEqual([2026, 'rooms', null, 'average']);
    });
});

describe('player lists', () => {
    test('quarterbacks by score, with the starter line, a class filter and pages', async () => {
        const p = (await preparePlayerList(request('/players/positions/qb?season=2025', { position: 'qb' }).astro))!;
        expect(p.rows![0].id).toBe(oracle.QB.players[0][0]);
        expect(p.rows).toHaveLength(100);
        const h = await html(List, p, '/players/positions/qb?season=2025');
        clean(h);
        expect(h).toMatch(/A score takes \d+ dropbacks/);
        // the score comes right after the team, where a phone shows it, and the runs it counts have their own columns
        expect(p.rows!.find((r) => r.stats.rushes)!.stats.rushEpa).toEqual(expect.any(Number));
        expect(h.indexOf('>Score<')).toBeLessThan(h.indexOf('>Class<'));
        expect(h).toContain('EPA/Rush');
        expect(h).toContain('id="list-next"');
        const last = (await preparePlayerList(request(`/players/positions/qb?season=2025&page=${p.pages}`, { position: 'qb' }).astro))!;
        expect(last.rows).toHaveLength(p.total - 100 * (p.pages - 1));
        const over = (await preparePlayerList(request('/players/positions/qb?season=2025&page=999', { position: 'qb' }).astro))!;
        expect(over.view.page).toBe(p.pages);
        const fr = (await preparePlayerList(request('/players/positions/qb?season=2025&class=FR', { position: 'qb' }).astro))!;
        expect(fr.matched).toBeGreaterThan(0);
        expect(fr.matched).toBeLessThan(p.matched);
        expect(fr.total).toBe(p.total);
    });
    test('a team, linebackers, and a position with no list', async () => {
        const uga = (await preparePlayerList(request('/players/positions/rb?season=2025&team=61', { position: 'rb' }).astro))!;
        expect(uga.rows!.length).toBeGreaterThan(2);
        expect(uga.rows!.every((r) => r.teamId === 61)).toBe(true);
        const lb = (await preparePlayerList(request('/players/positions/lb?season=2025', { position: 'lb' }).astro))!;
        expect(lb.scores).toBeNull();
        expect(lb.rows!.length).toBe(100);
        const h = await html(List, lb, '/players/positions/lb?season=2025');
        clean(h);
        expect(h).not.toContain('id="starter-line"');
        expect(await preparePlayerList(request('/players/positions/xx', { position: 'xx' }).astro)).toBeNull();
    });
    test('once Plus launched, a reader without it gets the first five and no way to page, sort or filter to the rest', async () => {
        const locals = { flagOverrides: PLUS }, asked = '/players/positions/qb?season=2025&team=61&class=FR&sort=epa&dir=asc&page=2';
        const full = (await preparePlayerList(request('/players/positions/qb?season=2025', { position: 'qb' }).astro))!;
        const p = (await preparePlayerList(request(asked, { position: 'qb' }, locals).astro))!;
        // whatever the URL asks for, the list's own first five of the season asked for
        expect(p.rows!.map((r) => r.id)).toEqual(full.rows!.slice(0, 5).map((r) => r.id));
        expect([p.season, p.matched, p.view]).toEqual([2025, full.total, full.view]);
        const h = await html(List, p, asked, locals), doc = new JSDOM(h).window.document;
        clean(h);
        expect(doc.querySelectorAll('#player-list tbody tr[data-player]')).toHaveLength(5);
        expect(doc.querySelector('#player-list-plus')!.textContent).toContain(`See all ${full.total} quarterbacks`);
        for (const id of ['list-conference', 'list-team', 'list-class']) {
            expect(doc.getElementById(id)!.hasAttribute('disabled'), id).toBe(true);
            expect(doc.querySelectorAll(`#${id} option`), id).toHaveLength(1);
        }
        for (const id of ['list-next', 'list-previous']) expect(doc.getElementById(id), id).toBeNull();
        expect(doc.querySelectorAll('#player-list thead a')).toHaveLength(0);
        for (const id of ['list-position', 'list-season']) expect(doc.getElementById(id)!.hasAttribute('disabled'), id).toBe(false);
        expect(h).not.toContain(full.rows![5].name);
        // the capture holds linebackers only: the same rows under the linemen's list, for the irregular plural
        const line = '/players/positions/lb?season=2025', lb = (await preparePlayerList(request(line, { position: 'lb' }, locals).astro))!;
        expect(shown(await html(List, { ...lb, list: { ...lb.list, noun: playerList('dl')!.noun } }, line, locals))).toMatch(/See all [\d,]+ defensive linemen, sorted and filtered your way, with Game on Paper Plus\./);
        // a Plus reader, and everyone before the launch, gets the whole page
        for (const open of [{ ...locals, plus: { email: 'x' } }, {}]) {
            const q = (await preparePlayerList(request('/players/positions/qb?season=2025', { position: 'qb' }, open).astro))!;
            expect(q.rows).toHaveLength(100);
            const whole = await html(List, q, '/players/positions/qb?season=2025', open);
            expect(whole).not.toContain('id="player-list-plus"');
            expect(new JSDOM(whole).window.document.querySelectorAll('#list-team:not([disabled]) option').length).toBeGreaterThan(100);
        }
        // the starters board links to one team's players
        const starters = await preparePositionRooms(request('/rooms?season=2025&view=starters').astro), rooms = '/rooms?season=2025&view=starters';
        expect(table(await html(Rooms, starters, rooms, { flagOverrides: { 'cfb-player-lists': true } }), 'starters-table')).toContain('/players/positions/');
        feed.fail = ['rosters'];
        const down = (await preparePlayerList(request(asked, { position: 'qb' }, locals).astro))!;
        expect(await html(List, down, asked, locals)).toContain('id="list-unavailable"');
    });
    test('failed and empty reads', async () => {
        feed.fail = ['rosters'];
        const down = request('/players/positions/qb?season=2025', { position: 'qb' }), p = (await preparePlayerList(down.astro))!;
        expect([p.rows, down.astro.response.status]).toEqual([null, 503]);
        expect(await html(List, p)).toContain('id="list-unavailable"');
        feed.fail = [];
        const te = (await preparePlayerList(request('/players/positions/qb?season=2025&team=1', { position: 'qb' }).astro))!;
        clean(await html(List, te));
    });
});

describe('movers', () => {
    const rows = DATA['2026'].ratings_weekly as any[], names = new Map(DATA['2026'].team_summaries.map((t) => [Number(t.team_id), t.pos_team]));
    test("each change is one week's rating less the week before's", () => {
        const week = openingWeek(rows, names)!, { up, down } = teamMoves(rows, names, week);
        expect(up).toHaveLength(MOVERS_SHOWN);
        const net = (id: number, w: number) => rows.find((r) => Number(r.team_id) === id && r.through_week === w).adj_net;
        for (const m of [...up, ...down]) expect(m.change).toBeCloseTo(net(m.teamId, week) - net(m.teamId, week - 1), 8);
        expect(up.every((m, i) => m.change > 0 && (!i || m.change <= up[i - 1].change))).toBe(true);
        expect(down.every((m) => m.change < 0)).toBe(true);
        expect(moverWeeks(rows)).not.toContain(1);
    });
    test('the newest week with players, an earlier one without, and the Plus card', async () => {
        const p = await prepareMovers(request('/movers').astro);
        // week 15 of 2026 was Army and Navy alone: 6 teams rose and 6 fell by 0.0005 or more
        expect([p.weeks[0], p.week, p.opening]).toEqual([15, 14, 14]);
        expect(p.players!.map((x) => x.unit)).toEqual(['dropback', 'carry', 'target']);
        const h = await html(Movers, p, '/movers');
        expect(h).toContain('Teams by the change in opponent-adjusted net EPA a play since the week before, not by the change in rank.');
        clean(h);
        expect(bodyRows(h, 'risers')).toBe(p.moves!.up.length);
        expect(h).toContain('id="player-movers"');
        // three decimals are three real ones, and every listed change shows one
        const first = p.moves!.up[0], printed = [...h.matchAll(/numeral[^>]*>\s*([+-]\d\.\d{3})\s*</g)].map((m) => m[1]);
        expect(printed).toContain(`+${first.change.toFixed(3)}`);
        expect(printed.some((v) => !v.endsWith('0'))).toBe(true);
        expect(printed).not.toContain('+0.000');
        expect(h).toMatch(/<option value="\/movers\?week=15"/);
        const past = await prepareMovers(request(`/movers?week=${p.weeks[2]}`).astro);
        expect([past.week, past.players]).toEqual([p.weeks[2], undefined]);
        clean(await html(Movers, past, `/movers?week=${p.weeks[2]}`));
        feed.calls = [];
        const locals = { flagOverrides: PLUS }, locked = await prepareMovers(request('/movers', {}, locals).astro);
        expect(feed.calls.some((c) => c.table === 'rolling_windows')).toBe(false);
        expect(await html(Movers, locked, '/movers', locals)).toContain('id="movers-plus"');
    });
    test('the opening week asks for its players before the teams have answered', async () => {
        feed.calls = [];
        const opening = prepareMovers(request('/movers').astro);
        expect(new Set(feed.calls.map((c) => c.table))).toEqual(new Set(['rolling_windows', 'ratings_weekly', 'team_summaries']));
        expect((await opening).players).toHaveLength(3);
    });
    test('a failed player read leaves the teams up and the page uncached; a failed rating read is a 503', async () => {
        feed.fail = ['rolling_windows'];
        const half = request('/movers'), p = await prepareMovers(half.astro);
        expect([p.players, half.astro.response.status]).toEqual([null, 200]);
        expect(half.cache.some((c) => c && c.tags)).toBe(false);
        clean(await html(Movers, p, '/movers'));
        feed.fail = ['ratings_weekly'];
        const down = request('/movers'), d = await prepareMovers(down.astro);
        expect([d.moves, down.astro.response.status]).toEqual([null, 503]);
        expect(await html(Movers, d, '/movers')).toContain('id="movers-unavailable"');
        feed.fail = []; feed.empty = true;
        expect(await html(Movers, await prepareMovers(request('/movers').astro), '/movers')).toContain('id="movers-empty"');
    });
});
