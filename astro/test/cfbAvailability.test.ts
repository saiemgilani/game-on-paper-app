// College football availability reports (/availability, 'cfb-availability') on the publishers' real answers with every player replaced
// (test/fixtures/README.md, cfb-availability.json.gz): the parser against the raw rows, the saved copy, the page.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import { memKV } from './helpers/memKV';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const raw = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-availability.json.gz', import.meta.url))).toString()) as {
    reports: Record<string, { archive: { data: Row[] }; posted: Record<string, Row> }>; schedule: { columns: string[]; rows: unknown[][] };
};
const SCHEDULE = raw.schedule.rows.map((r) => Object.fromEntries(raw.schedule.columns.map((c, i) => [c, r[i]]))) as Row[];

const { kv } = vi.hoisted(() => ({ kv: { now: null as any } }));
vi.mock('cloudflare:workers', () => ({ env: { get SDV_API_CACHE() { return kv.now; } } }));
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
const api = { down: false };
const roster = { rows: [] as Row[] };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, table: string) => { if (api.down) throw new Error('down'); return table === 'schedule' ? SCHEDULE : table === 'rosters' ? roster.rows : []; },
    sdvIngestStamp: async () => '2026-12-30T12:00:00Z',
}));
const { REPORTERS, REPORT_STAGES, UPCOMING, archiveRows, availabilityBoard, filterGames, postedGames, teamMarks, zonedInstant } = await import('../src/utils/availability');
const { retrieveAvailability } = await import('../src/resources/availability');
const { prepareAvailability } = await import('../src/routes/availability');
const { prepareTeamDepth } = await import('../src/routes/teamTools');
const { default: TeamDepth } = await import('../src/components/teamtools/TeamDepth.astro');
const { default: Page } = await import('../src/components/teamtools/Availability.astro');

const NOW = Date.parse('2026-12-30T22:20:00Z'), MINUTE = 60_000, HOUR = 60 * MINUTE;
type Answer = (code: string, route: string, body: unknown, nth: number) => unknown;
let calls: { url: string; init: RequestInit }[], answer: Answer, at: number, container: AstroContainer;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => {
    calls = []; answer = (_c, _r, body) => body; at = NOW; api.down = false; kv.now = memKV();
    vi.spyOn(Date, 'now').mockImplementation(() => at);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        const { conference } = JSON.parse(String(init.body)), route = url.split('/').at(-1)!, r = raw.reports[conference];
        const said = await answer(conference, route, route === 'get-archive-public' ? r.archive : r.posted, calls.filter((c) => c.url === url && c.init.body === init.body).length);
        if (said instanceof Error) throw said;
        return said instanceof Response ? said : json(said);
    });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const reporters = () => REPORTERS.map(({ code }) => {
    const rows = archiveRows(raw.reports[code].archive, 2026);
    return { code, readAt: NOW, rows, posted: postedGames(raw.reports[code].posted, rows) };
});
const board = (now = NOW) => availabilityBoard(reporters(), SCHEDULE as any, now)!;
const gamesOf = (b: ReturnType<typeof board>) => b.weeks.filter((w) => !w.upcoming).flatMap((w) => w.games);
const rowsOf = (games: ReturnType<typeof gamesOf>) => games.flatMap((g) => [g.away, g.home].flatMap((t) => (t.players ?? []).map((p) => ({ g, t, p }))));
function request(path: string) {
    const cache: unknown[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const show = async (path: string) => {
    const { astro, cache } = request(path), props = await prepareAvailability(astro);
    const html = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request(`https://gameonpaper.com${path}`), locals: { league: 'cfb' } as any }));
    const from = html.indexOf('data-flag="cfb-availability"'), main = html.slice(from, html.indexOf('id="back-to-top"', from)).replaceAll('&amp;', '&').replaceAll('&#38;', '&');
    const text = main.replace(/<(script|style|select)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replaceAll('&#39;', "'").replace(/\s+/g, ' ');
    return { props, astro, cache, html: main, text };
};

describe('the board', () => {
    test('every archive row is on it once, in its own game, with its first and newest status', () => {
        const have = new Map(rowsOf(gamesOf(board())).map(({ g, t, p }) => [[g.code, g.date, t.name.replace(/[^a-z]/gi, '').toLowerCase(), p.number, p.player].join('|'), p]));
        let n = 0;
        for (const { code } of REPORTERS) {
            const rows = raw.reports[code].archive.data;
            for (const r of rows) {
                n++;
                const date = new Date(r.Week).toISOString().slice(0, 10), team = r.TeamDisplay === 'Miami' && r.Team.endsWith('(OH)') ? 'Miami (OH)' : r.TeamDisplay;
                const p = have.get([code, date, team.replace(/[^a-z]/gi, '').toLowerCase(), (r.Number ?? '').replace('#', ''), r.Player].join('|'));
                expect(p, `${code} ${date} ${team}`).toBeDefined();
                // the newest report on the game is the last stage with a status for either team
                const opponent = r.OpponentDisplay.replace(/^(at|vs\.) /, ''), both = rows.filter((x) => x.Week === r.Week && (x.Team === r.Team || x.TeamDisplay === opponent));
                const last = REPORT_STAGES.filter((s) => both.some((x) => x[s] && x[s] !== '-')).at(-1)!, blank = (v: unknown) => (v && v !== '-' ? v : null);
                expect([p!.first, p!.latest]).toEqual([REPORT_STAGES.map((s) => blank(r[s])).find((v) => v) ?? null, blank(r[last])]);
            }
        }
        expect(n).toBe(1307);
        expect(have.size).toBe(n);
    });
    test('every game is on the schedule, and the two Miamis are told apart', () => {
        const games = gamesOf(board());
        expect(games.filter((g) => g.gameId === null || g.kickoff === null)).toEqual([]);
        const miami = new Map(games.flatMap((g) => [g.away, g.home].filter((t) => /^Miami/.test(t.name)).map((t) => [g.code, t.id])));
        expect(Object.fromEntries(miami)).toEqual({ CFP: 2390, ACC: 2390, MAC: 193 });
    });
    test('opens on the games to come, with positions, posted times and a report that is only due', () => {
        const b = board(), next = b.weeks[0].games;
        expect([b.opening, b.weeks[0].label]).toEqual([UPCOMING, 'Coming up']);
        expect(next.map((g) => [g.code, g.stage])).toEqual([['CFP', 'Update 2'], ['CFP', 'Initial report'], ['CFP', 'Initial report'], ['CFP', 'Initial report'], ['MAC', null]]);
        expect(rowsOf(next).every(({ p }) => p.position)).toBe(true);
        expect(next.slice(0, 4).every((g) => g.postedAt && !g.due)).toBe(true);
        expect(next[4]).toMatchObject({ due: '2027-01-02T20:30:00.000Z', postedAt: null });
        // four hours after the last kickoff there is nothing to come, and the newest week opens
        expect(board(Date.parse('2027-01-10T00:00:00Z'))).toMatchObject({ opening: 'bowl-games', weeks: expect.not.arrayContaining([expect.objectContaining({ upcoming: true })]) });
        expect(b.fbs).toBe(138);
        expect(availabilityBoard(reporters().map((r) => ({ ...r, rows: [], posted: [] })), SCHEDULE as any, NOW)).toBeNull();
    });
    test('filters: a publisher, a team, a latest status', () => {
        const all = gamesOf(board()), sec = filterGames(all, { code: 'SEC', team: null, status: null });
        expect(sec.length).toBeGreaterThan(5);
        expect(new Set(sec.map((g) => g.code))).toEqual(new Set(['SEC']));
        expect(filterGames(all, { code: null, team: 333, status: null }).every((g) => g.home.id === 333 || g.away.id === 333)).toBe(true);
        const out = rowsOf(filterGames(all, { code: null, team: null, status: 'Out' }));
        expect(out).toHaveLength(rowsOf(all).filter(({ p }) => p.latest === 'Out').length);
        expect(new Set(out.map(({ p }) => p.latest))).toEqual(new Set(['Out']));
    });
    test("a report's clock is its own zone's, on both sides of the clock change", () => {
        expect(zonedInstant('2026-12-30', '19:10:00', 'CT')).toBe('2026-12-31T01:10:00.000Z');
        expect(zonedInstant('2026-09-05', '12:00:00', 'ET')).toBe('2026-09-05T16:00:00.000Z');
        expect(zonedInstant('2026-11-01', '12:00:00', 'PT')).toBe('2026-11-01T20:00:00.000Z');
        expect(zonedInstant('2026-12-30', '19:10:00', 'XX')).toBeNull();
    });
    test('an answer of another shape is refused, never guessed at', () => {
        const [row] = raw.reports.SEC.archive.data;
        for (const bad of [{ 'Game Day': 'Ruled out' }, { Player: '' }, { OpponentDisplay: 'Georgia' }, { Week: 'soon' }]) expect(() => archiveRows({ data: [{ ...row, ...bad }] }, 2026)).toThrow();
        expect(() => archiveRows({}, 2026)).toThrow();
        expect(() => postedGames([], [])).toThrow();
        // another season's games are not this one's
        expect(archiveRows({ data: [row] }, 2025)).toEqual([]);
    });
});

describe('the saved copy', () => {
    test('asks only the public routes, once, and serves the copy while it is fresh', async () => {
        const read = await retrieveAvailability(2026);
        expect(read).toMatchObject({ behind: [], readAt: NOW });
        expect(calls).toHaveLength(14);
        expect(new Set(calls.map((c) => c.url))).toEqual(new Set(['https://app.hdintelligence.com/api/get-archive-public', 'https://app.hdintelligence.com/api/get-publish-public']));
        at += 14 * MINUTE;
        expect((await retrieveAvailability(2026)).readAt).toBe(NOW);
        expect(calls).toHaveLength(14);
        // a game is near, so a copy older than 15 minutes is read again
        at += 2 * MINUTE;
        expect((await retrieveAvailability(2026)).readAt).toBe(at);
        expect(calls).toHaveLength(28);
    });
    test('an hour is fresh enough with no game near', async () => {
        at = Date.parse('2027-03-01T00:00:00Z');
        await retrieveAvailability(2026);
        at += 50 * MINUTE;
        await retrieveAvailability(2026);
        expect(calls).toHaveLength(14);
        at += 11 * MINUTE;
        await retrieveAvailability(2026);
        expect(calls).toHaveLength(28);
    });
    test('two views at once: one reads, the other gets the saved copy', async () => {
        await retrieveAvailability(2026);
        at += 20 * MINUTE;
        let open!: () => void;
        const gate = new Promise<void>((r) => { open = r; });
        answer = async (_c, _r, body) => { await gate; return body; };
        const first = retrieveAvailability(2026);
        await new Promise((r) => setTimeout(r));
        expect((await retrieveAvailability(2026)).readAt).toBe(NOW);
        open();
        expect((await first).readAt).toBe(at);
        expect(calls).toHaveLength(28);
    });
    test("the vendor's error answer gets a second try", async () => {
        answer = (c, r, body, nth) => (c === 'SEC' && r === 'get-archive-public' && nth === 1 ? [{ error: 'busy' }, 400] : body);
        expect((await retrieveAvailability(2026)).behind).toEqual([]);
        expect(calls).toHaveLength(15);
    });
    test.each([
        ['an outage', () => new Error('reset')], ['a 500', () => json({}, 500)], ['an error answer twice', () => [{ error: 'busy' }, 400]],
        ['a page instead of JSON', () => new Response('<html>')], ['an archive that lost its season', () => ({ data: [] })],
    ])('%s at one publisher: its last copy serves on and the page is told, for three days', async (_what, broken) => {
        await retrieveAvailability(2026);
        answer = (c, r, body) => (c === 'SEC' && r === 'get-archive-public' ? broken() : body);
        at += HOUR;
        const read = await retrieveAvailability(2026), sec = () => read.reporters.find((r) => r.code === 'SEC');
        expect(read).toMatchObject({ behind: ['SEC'], readAt: at });
        expect(sec()).toMatchObject({ readAt: NOW });
        for (let i = 0; i < 4; i++) { at += 20 * HOUR; Object.assign(read, await retrieveAvailability(2026)); }
        expect(read.behind).toEqual(['SEC']);
        expect(sec()).toBeUndefined();
        expect(read.reporters).toHaveLength(6);
    });
    test('the log never carries an answer: it names players', async () => {
        const player = raw.reports.SEC.archive.data[0].Player;
        answer = (c, r, body) => (c === 'SEC' && r === 'get-archive-public' ? new Response(`${player} is out`) : body);
        await retrieveAvailability(2026);
        const logged = vi.mocked(console.error).mock.calls.flat().join(' ');
        expect(logged).toContain('SEC');
        expect(logged).not.toContain(player.split(' ')[0]);
    });
    test('nothing saved and nothing read: an error, and no second try for a minute', async () => {
        answer = () => new Error('reset');
        await expect(retrieveAvailability(2026)).rejects.toThrow();
        const asked = calls.length;
        at += 30_000;
        await expect(retrieveAvailability(2026)).rejects.toThrow();
        expect(calls).toHaveLength(asked);
        answer = (_c, _r, body) => body;
        at += 31_000;
        expect((await retrieveAvailability(2026)).reporters).toHaveLength(7);
    });
});

describe('the page', () => {
    test('opens on the games to come: statuses, sources and no reason', async () => {
        const { props, html, text, cache, astro } = await show('/availability');
        expect(props.week).toBe(UPCOMING);
        expect([astro.locals.league, cache]).toEqual(['cfb', [{ maxAge: 300, swr: 300, tags: ['season'] }]]);
        for (const { p } of rowsOf(props.shown[0].games)) expect(text).toContain(`#${p.number} ${p.player} ${p.position}`);
        expect(html.match(/<tbody/g)).toHaveLength(5);
        expect(html).toContain('href="https://app.hdintelligence.com/?conf=CFP&sport=Football&type=report&source=CFP"');
        expect(text).toContain('No report yet: MAC report due Jan 2, 2027, 3:30 PM EST');
        // a status that changed says what it was
        const changed = rowsOf(props.shown[0].games).filter(({ p }) => p.first !== p.latest);
        expect(changed.length).toBeGreaterThan(0);
        expect(text.match(/ was (out|doubtful|questionable|probable|game time)/g)).toHaveLength(changed.length);
        expect(text).toContain('Playoff update 2 posted Dec 29, 2026, 8:10 PM EST');
        expect(text).toContain('give a status and never a reason');
        expect(text).not.toMatch(/undefined|null|NaN|\[object/);
        expect(html).not.toContain('id="availability-past"');
    });
    test('a team whose posted report is ahead of the archive shows the posted status, and its filter finds it', async () => {
        // the archive still holds only the first report, where this player is doubtful
        const change = (type: string, status: string) => (code: string, route: string, body: unknown) => {
            if (code !== 'CFP' || route !== 'get-publish-public') return body;
            const copy = structuredClone(body) as Record<string, any>;
            copy['10004072'].ReportType = type;
            copy['10004072'].games[0].rows.find((r: Row) => r.name === 'TE #34 Player 20').status = status;
            return copy;
        };
        answer = change('Update 1', 'Out');
        const { text, props } = await show('/availability');
        expect(text).toMatch(/Playoff update 1 posted Dec 29, 2026, \d+:\d\d PM EST/);
        expect(text).toContain('#34 Player 20 TE Out was doubtful');
        expect(rowsOf(props.shown[0].games).filter(({ p }) => p.player === 'Player 20').map(({ p }) => [p.first, p.latest])).toEqual([['Doubtful', 'Out']]);
        expect((await show('/availability?status=out')).text).toContain('#34 Player 20 TE Out');
        expect((await show('/availability?status=doubtful')).text).not.toContain('Player 20 ');
        // cleared to play since: listed as available, and as doubtful before
        kv.now = memKV(); answer = change('Game Day', 'Available');
        expect((await show('/availability')).text).toContain('#34 Player 20 TE Available was doubtful');
    });
    test('an archive already past the posted report names its own report, without the old posting time', async () => {
        answer = (code, route, body) => {
            if (code !== 'CFP' || route !== 'get-archive-public') return body;
            const copy = structuredClone(body) as { data: Row[] };
            for (const r of copy.data) if (r.Week === 'Fri, 01 Jan 2027 00:00:00 GMT' && ['BYU', 'Georgia'].includes(r.TeamDisplay)) r['Update 1'] = r.Player === 'Player 20' ? 'Out' : r.Initial;
            return copy;
        };
        const { text, props } = await show('/availability'), g = props.shown[0].games.find((x) => x.away.name === 'BYU' || x.home.name === 'BYU')!;
        expect([g.stage, g.postedAt]).toEqual(['Update 1', null]);
        expect(text).toContain('#34 Player 20 TE Out was doubtful');
    });
    test('a past week says it is past, and a team without a report is left out', async () => {
        const { props, html, text } = await show('/availability?week=week-10&conference=SEC');
        expect([props.week, props.code]).toEqual(['week-10', 'SEC']);
        expect(text).toContain('For a game already played, these are from before it, not today.');
        expect(text).not.toContain('Nobody listed');
        expect(html).toContain('type=archive');
        expect(html.match(/rowspan="(\d+)"/g)!.reduce((n, m) => n + Number(/\d+/.exec(m)![0]), 0)).toBe(rowsOf(props.shown[0].games).length);
    });
    test('a picked team opens on its whole season, newest first, and keeps its links', async () => {
        const { props, html } = await show('/availability?team=193');
        expect([props.week, props.shown.map((w) => w.label)]).toEqual(['all', ['Bowl Games', 'Week 10']]);
        expect(html).toContain('value="/availability?week=week-10&team=193"');
        expect(html).toMatch(/value="\/availability\?team=193&status=out-1st-half"/);
    });
    test('a status leaves only its players, and never turns a team with no match into "Nobody listed"', async () => {
        const { props, text } = await show('/availability?week=week-10&status=questionable');
        expect(props.status).toBe('Questionable');
        expect(new Set(rowsOf(props.shown[0].games).map(({ p }) => p.latest))).toEqual(new Set(['Questionable']));
        expect(text).not.toContain('Nobody listed');
    });
    test('an unknown value is ignored, and filters nothing matches say so', async () => {
        expect((await show('/availability?team=abc&week=99&status=hurt&conference=XFL')).props).toMatchObject({ week: UPCOMING, team: null, status: null, code: null });
        expect((await show('/availability?conference=SEC')).html).toContain('id="availability-none"');
    });
    test('names the publishers it could not read, and warns when the last check is old', async () => {
        await show('/availability');
        answer = (c, _r, body) => (c === 'MAC' || c === 'B10' ? new Error('reset') : body);
        at += HOUR;
        expect((await show('/availability')).text).toContain('The last check could not read these reports, so they may be missing or out of date: Big Ten and MAC.');
        answer = () => new Error('reset');
        at += 4 * HOUR;
        expect((await show('/availability')).text).toContain('more than three hours ago');
    });
    test('a failed read is a 503 that is never held', async () => {
        api.down = true;
        const { props, html, astro, cache } = await show('/availability');
        expect([props.board, astro.response.status, cache]).toEqual([null, 503, [false]]);
        expect(html).toContain('id="availability-unavailable"');
    });
    test('before the first report it says so', async () => {
        answer = (_c, r) => (r === 'get-archive-public' ? { data: [] } : {});
        const { html, astro, cache } = await show('/availability');
        expect([astro.response.status, cache]).toEqual([200, [false]]);
        expect(html).toContain('id="availability-empty"');
    });
});

describe('marks on the roster page', () => {
    const DAY = 24 * HOUR;
    /** The newest game with a report of each team, and its players who were not available. */
    const newest = (b = board()) => {
        const out = new Map<number, { g: ReturnType<typeof gamesOf>[number]; players: NonNullable<ReturnType<typeof gamesOf>[number]['home']['players']> }>();
        for (const g of gamesOf(b).sort((x, y) => Date.parse(x.kickoff ?? x.date) - Date.parse(y.kickoff ?? y.date))) for (const t of [g.home, g.away]) if (t.id !== null && t.players) out.set(t.id, { g, players: t.players.filter((p) => p.latest !== null && p.latest !== 'Available' && p.latest !== 'Exempt') });
        return out;
    };
    const people = (players: { player: string; number: string }[]) => players.map((p, i) => ({ id: String(9000 + i), name: p.player, jersey: p.number as string | null }));
    const recent = () => [...newest()].filter(([, { g }]) => NOW - Date.parse(g.kickoff ?? g.date) < 14 * DAY);

    test('every listed player of every team with a recent report is marked with his newest status, and older reports mark nobody', () => {
        const b = board();
        let n = 0, old = 0;
        for (const [id, { g, players }] of newest(b)) {
            const list = people(players), got = teamMarks(b, id, list, NOW);
            if (NOW - Date.parse(g.kickoff ?? `${g.date}T16:00:00Z`) > 14 * DAY) { expect(got).toBeNull(); old++; continue; }
            expect([...got!.marks]).toEqual(list.map((p, i) => [p.id, players[i].latest]));
            expect([got!.missing, got!.date, got!.stage]).toEqual([0, g.date, g.stage]);
            n += players.length;
        }
        expect(n).toBeGreaterThan(50);
        expect(old).toBeGreaterThan(20);
        expect(teamMarks(b, 1, [], NOW)).toBeNull();
        expect(teamMarks(null, 61, [], NOW)).toBeNull();
    });
    test('a changed number still matches one player by name; two of the same name are told apart by number or not at all', () => {
        const [id, { players }] = recent().find(([, r]) => r.players.length > 2)!, b = board(), [a] = players;
        const who = (rows: { id: string; name: string; jersey: string | null }[]) => teamMarks(b, id, rows, NOW)!;
        expect([...who([{ id: '1', name: a.player, jersey: '98x' }]).marks]).toEqual([['1', a.latest]]);
        expect([...who([{ id: '1', name: `${a.player} Jr.`, jersey: null }]).marks]).toEqual([['1', a.latest]]);
        const twins = [{ id: '1', name: a.player, jersey: '98x' }, { id: '2', name: a.player, jersey: a.number }];
        expect([...who(twins).marks]).toEqual([['2', a.latest]]);
        const neither = who([twins[0], { ...twins[1], jersey: '97x' }]);
        expect([neither.marks.size, neither.missing]).toEqual([0, players.length]);
        // the number alone is never enough
        expect(who([{ id: '1', name: 'Nobody Here', jersey: a.number }]).marks.size).toBe(0);
    });
    test('a namesake listed as available keeps the name from being enough', () => {
        const b = board(), [id, { g, players }] = newest(b).entries().next().value!, [a] = players, at = Date.parse(g.kickoff ?? g.date) + DAY;
        const side = g.home.id === id ? g.home : g.away;
        side.players = [{ ...a, player: 'Alex Quinn Sr.', number: '2', latest: 'Out' }, { ...a, player: 'Alex Quinn Jr.', number: '1', latest: 'Available' }];
        const got = teamMarks(b, id, [{ id: '1', name: 'Alex Quinn Jr.', jersey: '1' }], at)!;
        expect([got.marks.size, got.missing]).toEqual([0, 1]);
    });
    test('a posted report the archive does not hold yet gives the mark; one the archive is past does not', () => {
        /** One game of the archive whose newest stage is `stage`, with the same player on a posted report of `type`. */
        const mark = (stage: number, type: string, status: 'Available' | 'Questionable' | 'Out') => {
            const all = reporters(), r = all.find((x) => x.rows.some((y) => NOW - Date.parse(y.date) < 10 * DAY && y.s.includes('Out')))!;
            const row = r.rows.find((y) => NOW - Date.parse(y.date) < 10 * DAY && y.s.includes('Out'))!;
            const only = { ...row, s: REPORT_STAGES.map((_, i) => (i <= stage ? 'Out' as const : null)) };
            const posted = [{ date: row.date, kickoff: null, type, at: null, teams: [{ team: row.team, listed: [{ player: row.player, number: row.number, position: 'WR', status }] }, { team: row.opponent, listed: [] }] }];
            const b = availabilityBoard([{ ...r, rows: [only], posted }], SCHEDULE as any, NOW)!, g = gamesOf(b)[0];
            const side = [g.home, g.away].find((t) => t.players?.length)!;
            return [...teamMarks(b, side.id!, [{ id: '1', name: row.player, jersey: row.number }], NOW)!.marks.values()];
        };
        expect(mark(1, 'Game Day', 'Available')).toEqual([]);
        expect(mark(1, 'Game Day', 'Questionable')).toEqual(['Questionable']);
        expect(mark(3, 'Game Day', 'Out')).toEqual(['Out']);
        expect(mark(2, 'Initial', 'Available')).toEqual(['Out']);
    });
    const page = async (id: number, query = '') => {
        const { astro, cache } = request(`/team/${id}/roster${query}`);
        astro.params = { id: String(id) };
        const props = await prepareTeamDepth(astro);
        if ('notFound' in props) throw new Error('not found');
        const html = withoutRoot(await container.renderToString(TeamDepth as any, { props: props as any, request: new Request(astro.url), locals: { league: 'cfb' } as any })).replaceAll('&amp;', '&').replaceAll('&#38;', '&');
        return { props, cache, html, text: html.replace(/<(script|style|select)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
    };
    const rosterRows = (list: ReturnType<typeof people>) => list.map((p) => ({ athlete_id: Number(p.id), full_name: p.name, jersey: p.jersey, position_abbreviation: 'WR', experience_abbreviation: 'JR', height: null, weight: null, birth_place_city: null, birth_place_state: null, birth_place_country: null }));
    test('the page marks them, says which report and how old, and is held for minutes; a past season asks nobody', async () => {
        const [id, { players, g }] = recent().find(([, r]) => r.players.length > 2 && r.g.started)!, list = people(players);
        roster.rows = rosterRows([...list.slice(1), { id: '8999', name: 'Healthy Player', jersey: '1' }]);
        const { html, text, cache, props } = await page(id);
        expect(html.match(/class="depth-status/g)).toHaveLength(players.length - 1);
        expect(props.report!.missing).toBe(1);
        expect(text).toContain(`listed ${players.length} players as out or in doubt, marked below.`);
        expect(text).toContain('1 of them is not on this roster.');
        expect(text).toContain('It is from before that game, not today.');
        expect(text).toContain(new Date(`${g.date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }));
        expect(html).toContain(`/availability?team=${id}`);
        expect(text).not.toMatch(/injur|NaN|undefined|\bnull\b/i);
        expect(cache.at(-1)).toMatchObject({ maxAge: 600, tags: ['season', 'cfb'] });
        calls = [];
        const before = await page(id, '?season=2025');
        expect([calls.length, before.props.report, before.html.includes('depth-status')]).toEqual([0, null, false]);
        expect(before.cache.at(-1)).toMatchObject({ maxAge: 6 * 3600 });
    });
    test('the roster stands when no report can be read, held for minutes only', async () => {
        const [id, { players }] = recent().find(([, r]) => r.players.length > 2)!;
        roster.rows = rosterRows(people(players));
        answer = () => new Error('down');
        const { html, props, cache } = await page(id);
        expect([props.chart!.players, props.report]).toEqual([players.length, null]);
        expect(html).not.toMatch(/depth-status|depth-report/);
        expect(cache.at(-1)).toMatchObject({ maxAge: 600 });
    });
});
