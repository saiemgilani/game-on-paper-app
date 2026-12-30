// Early-season tournaments ('bball-early-events', ACC-2026-0526) on ESPN's real schedules: every noted game before January 10 of the
// men's 2025-26 and 2026-27 and the women's 2026-27 seasons, with an answer key worked out apart from the site (fixtures/README.md).
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/early-events.json.gz', import.meta.url))).toString());
const STRENGTH = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/conferences-mbb-2026.json.gz', import.meta.url))).toString()).team_strength;
const KEYS = ['mbb:2026', 'mbb:2027', 'wbb:2027'];
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { parseEventId } from '../src/routes/basketball/earlyEvents';
import { dayRange, earlyEvents, eventSlug, eventTeams, eventWinners, nextGames, type EarlyEvent, type EventScheduleRow } from '../src/utils/earlyEvents';
import { bballOnly } from './helpers/flags';

const rowsOf = (key: string): EventScheduleRow[] => FIX.schedule[key].map((r: unknown[]) => Object.fromEntries(FIX.columns.map((c: string, i: number) => [c, r[i]])));
const priorsOf = (key: string) => new Map<string, number>(FIX.projections[key].map(([id, m]: [number, number]) => [String(id), m]));
const EVENTS: Record<string, EarlyEvent[]> = Object.fromEntries(KEYS.map((k) => [k, earlyEvents(rowsOf(k), priorsOf(k))]));
const event = (key: string, slug: string) => EVENTS[key].find((e) => e.slug === slug)!;

/** The season as it stood before `day`: later games unplayed, and the Maui place games without their teams. */
const asOf = (key: string, day: string, open: RegExp = /$^/) => rowsOf(key).map((r) => (r.game_date! < day ? r : {
    ...r, status_type_completed: false, status_type_name: 'STATUS_SCHEDULED', home_score: 0, away_score: 0,
    ...(open.test(r.notes_headline!) ? { home_id: -1, home_display_name: 'TBD', away_id: -2, away_display_name: 'TBD' } : {}),
}));

describe('earlyEvents', () => {
    test("Maui 2025: the bracket as played, the final beside the semifinals that fed it, and USC the champion", () => {
        const [b, ...rest] = event('mbb:2026', 'southwest-maui-invitational').brackets;
        expect(rest).toEqual([]);
        expect(b.rounds.map((r) => r.map((g) => [g.away.abbreviation, g.away.score, g.home.score, g.home.abbreviation, g.round]))).toEqual([
            [['HALL', 85, 74, 'NCSU', null], ['USC', 70, 67, 'BOIS', null], ['WSU', 90, 85, 'CHAM', null], ['ASU', 87, 86, 'TEX', null]],
            [['HALL', 81, 83, 'USC', null], ['WSU', 94, 100, 'ASU', null], ['NCSU', 81, 70, 'BOIS', null], ['TEX', 119, 78, 'CHAM', null]],
            [['USC', 88, 75, 'ASU', 'Championship'], ['HALL', 75, 61, 'WSU', '3rd Place Game'], ['NCSU', 97, 102, 'TEX', '5th Place Game'], ['BOIS', 102, 76, 'CHAM', '7th Place Game']],
        ]);
        expect(b.standings[0]).toMatchObject({ id: b.champion, abbreviation: 'USC', wins: 3, losses: 0, margin: 6 });
    });
    test("three known champions: Vanderbilt in the Bahamas, Michigan at Players Era 2025, and Louisville over Creighton after two bracket finals in 2026", () => {
        for (const [key, slug, team] of [['mbb:2026', 'marriott-bonvoy-battle-4-atlantis', 'VAN'], ['mbb:2026', 'players-era-festival', 'MICH'], ['mbb:2027', 'players-era-16', 'LOU']]) {
            const e = event(key, slug);
            expect(eventWinners(e).map((t) => t.abbreviation), slug).toEqual([team]);
            expect(e.brackets[0].champion, slug).toBe(e.brackets[0].standings[0].id);
        }
        expect(event('mbb:2027', 'players-era-16').brackets[0].rounds.map((r) => r.length)).toEqual([8, 8, 8, 1]);
    });
    test('divisions are separate brackets by name, and campus games stay out of them', () => {
        const cancun = event('mbb:2027', 'cancun-challenge');
        expect(cancun.brackets.map((b) => [b.name, b.standings.length, b.rounds.length])).toEqual([['Mayan Division', 4, 2], ['Riviera Division', 4, 2]]);
        expect(cancun.others).toHaveLength(4);
        expect(cancun.to).toBe('2026-11-25'); // its last campus game is December 18
        expect(event('wbb:2027', 'paradise-jam').brackets.map((b) => b.name).sort()).toEqual(['Harbor Division', 'Island Division', 'Reef Division']);
        // two brackets with no title game: each unbeaten team is listed, and no champion is claimed
        const atlantis = event('mbb:2027', 'battle-4-atlantis');
        expect(atlantis.brackets.map((b) => [b.name, b.champion, b.standings.length]).sort()).toEqual([['Championship Bracket', null, 4], ['Signature Series', null, 4]]);
        expect(eventWinners(atlantis).map((t) => t.abbreviation).sort()).toEqual(['MEM', 'UVA']);
    });
    test('conference challenges, series of single games and canceled games are no tournament', () => {
        const all = KEYS.flatMap((k) => EVENTS[k].map((e) => e.name));
        expect(all.filter((n) => /ACC|SEC|MAC-|Summit|Metro/.test(n))).toEqual([]);
        expect(all).toContain('Cancun Challenge');
        expect(all.filter((n) => /Jimmy V|Champions Classic|CBS Sports/.test(n))).toEqual([]);
        for (const e of KEYS.flatMap((k) => EVENTS[k])) for (const b of e.brackets) expect(b.standings.filter((t) => t.wins + t.losses > 1).length, e.name).toBeGreaterThanOrEqual(3);
        const canceled = rowsOf('mbb:2026').map((r) => (/Maui/.test(r.notes_headline!) ? { ...r, status_type_name: 'STATUS_CANCELED' } : r));
        expect(earlyEvents(canceled).some((e) => /Maui/.test(e.name))).toBe(false);
    });
    test("every team's record and margin match the answer key", () => {
        let checked = 0;
        for (const key of KEYS) for (const e of EVENTS[key]) {
            // games outside the brackets are in the key and not in the standings
            const outside = new Set(e.others.flatMap((g) => [g.away.id, g.home.id]));
            for (const t of eventTeams(e)) {
                if (outside.has(t.id)) continue;
                const [w, l, m] = FIX.records[key][e.name][t.id];
                expect([t.wins, t.losses, t.margin!.toFixed(3)], `${e.name} ${t.name}`).toEqual([w, l, m.toFixed(3)]);
                checked++;
            }
        }
        expect(checked).toBeGreaterThan(600);
    });
    test('each game is shown once, and every bracket adds up', () => {
        for (const key of KEYS) for (const e of EVENTS[key]) {
            const ids = [...e.brackets.flatMap((b) => b.rounds.flat()), ...e.others].map((g) => g.id);
            expect(new Set(ids).size, e.name).toBe(ids.length);
            for (const b of e.brackets) {
                expect(b.standings.reduce((n, t) => n + t.wins - t.losses, 0)).toBe(0);
                // no team plays twice in one round
                for (const r of b.rounds) { const t = r.flatMap((g) => [g.away.id, g.home.id]); expect(new Set(t).size, e.name).toBe(t.length); }
            }
        }
    });
    test('against the projection is the margin minus the projected one, from the team\'s side', () => {
        const b = event('mbb:2027', 'southwest-maui-invitational').brackets[0];
        const priors = priorsOf('mbb:2027');
        const t = b.standings[0];
        const beats = b.rounds.flat().filter((g) => g.home.id === t.id || g.away.id === t.id).map((g) => {
            const home = g.home.id === t.id;
            return (home ? 1 : -1) * ((g.home.score! - g.away.score!) - priors.get(g.id)!);
        });
        expect(beats).toHaveLength(3);
        expect(t.vsProjection).toBeCloseTo(beats.reduce((a, x) => a + x, 0) / 3, 8);
        expect(earlyEvents(rowsOf('mbb:2027')).flatMap(eventTeams).every((x) => x.vsProjection === null)).toBe(true);
    });
    test('part way through: open place games follow the played rounds, nobody has won, and the next games are listed', () => {
        const events = earlyEvents(asOf('mbb:2027', '2026-11-25', /Maui.*(Championship|Place)/), priorsOf('mbb:2027'));
        const maui = events.find((e) => e.slug === 'southwest-maui-invitational')!;
        expect(maui.status).toBe('live');
        expect(maui.brackets[0].rounds.map((r) => r.length)).toEqual([4, 4, 4]);
        expect(maui.brackets[0].rounds[2].map((g) => [g.round, g.away.name, g.projected])).toEqual([['Championship', 'TBD', null], ['Third Place Game', 'TBD', null], ['Fifth Place Game', 'TBD', null], ['Seventh Place Game', 'TBD', null]]);
        expect(maui.brackets[0].standings).toHaveLength(8);
        expect(eventWinners(maui)).toEqual([]);
        // on the first morning only the opening pairs are known: the eight teams are one bracket already
        const first = earlyEvents(rowsOf('mbb:2027').filter((r) => /Maui/.test(r.notes_headline!)).map((r) => ({ ...r, status_type_completed: false, ...(r.game_date! > '2026-11-23' ? { home_id: -1, away_id: -2 } : {}) })));
        expect(first.map((e) => [e.status, e.others.length, e.brackets.map((b) => [b.standings.length, b.rounds.map((r) => r.length)])])).toEqual([['upcoming', 0, [[8, [4, 4, 4]]]]]);
        expect(first[0].brackets[0].standings.every((t) => t.margin === null)).toBe(true);
        // a title game with no teams and no division yet is played for by both divisions: it joins them, and stays after their rounds
        const classic = rowsOf('mbb:2026').filter((r) => /Charleston Classic/.test(r.notes_headline!) && Number(r.home_id) > 0);
        const lastDay = classic.map((r) => r.game_date!).sort().at(-1)!;
        const joined = earlyEvents([...classic, { ...classic[0], id: 1, home_id: -1, away_id: -2, game_date: lastDay, date: `${lastDay}T23:59Z`, status_type_completed: false, notes_headline: "Shriners Children's Charleston Classic - Championship" }]);
        expect(joined.map((e) => [e.status, e.brackets.length, e.brackets[0].standings.length, e.brackets[0].champion])).toEqual([['live', 1, 8, null]]);
        const next = nextGames(events, '2026-11-25', 12);
        expect(next).toHaveLength(12);
        expect(next.every(({ game }) => !game.completed && game.day >= '2026-11-25')).toBe(true);
        expect(nextGames(events, '2027-01-10', 12)).toEqual([]);
    });
    test('names to addresses, days to words', () => {
        expect(eventSlug('Hoopfest Women’s Basketball Classic')).toBe('hoopfest-womens-basketball-classic');
        expect(eventSlug("Terry's Chocolate ESPN Events Invitational")).toBe('terrys-chocolate-espn-events-invitational');
        for (const k of KEYS) { const s = EVENTS[k].map((e) => e.slug); expect(new Set(s).size).toBe(s.length); for (const x of s) expect(parseEventId(`2027-${x}`)).toEqual({ season: 2027, slug: x }); }
        expect(parseEventId('2027')).toBeNull();
        expect([dayRange('2026-11-24', '2026-11-26'), dayRange('2026-11-29', '2026-12-01'), dayRange('2026-11-24', '2026-11-24')]).toEqual(['Nov 24 to 26', 'Nov 29 to Dec 1', 'Nov 24']);
    });
});

describe("the pages, 'bball-early-events'", () => {
    let container: AstroContainer;
    const down = { schedule: false, priors: false };
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        Object.assign(down, { schedule: false, priors: false });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        sdv.from.mockReset().mockImplementation(async (source: { schema: string }, table: string, q: Record<string, string>) => {
            const key = `${source.schema}:${q.season}`;
            if (table === 'schedule') { if (down.schedule) throw new Error('down'); return FIX.schedule[key] ? rowsOf(key) : []; }
            if (table === 'rated_priors') { if (down.priors) throw new Error('down'); return (FIX.projections[key] ?? []).map(([game_id, exp_home_margin]: number[]) => ({ game_id, exp_home_margin })); }
            if (table === 'tournament_run_games') return [];
            throw new Error(`unexpected read: ${table}`);
        });
        sdv.rows.mockReset().mockImplementation(async (_l: string, table: string) => { if (table !== 'team_strength') throw new Error(`unexpected read: ${table}`); return STRENGTH; });
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const flags = (...f: string[]) => ({ preview: true, flagOverrides: bballOnly('bball-series', ...f) });
    const get = async (league: 'mbb' | 'wbb', path: string, locals: Record<string, unknown> = flags('bball-early-events')) => {
        const one = /\/early\/([^?]+)/.exec(path)?.[1];
        const file = one ? 'early/[id]' : path.includes('/early') ? 'early/index' : 'index';
        const { default: Page } = await import(/* @vite-ignore */ `../src/pages/${league}/tournaments/${file}.astro`);
        const cache = vi.fn();
        const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${league}/tournaments${path}`), params: one ? { id: one } : {}, locals: locals as unknown as App.Locals });
        return { status: res.status, html: await res.text(), control: res.headers.get('cache-control'), cache };
    };
    const text = (html: string) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    const row = (html: string, attr: string) => text(html.split(`${attr}>`)[1].split('</tr>')[0]);

    test('off: the site 404 with no read, and the Tournaments page has no link', async () => {
        const { prepareEarlyEvent, prepareEarlyEvents } = await import('../src/routes/basketball/earlyEvents');
        const astro = (id?: string): any => ({ locals: { preview: false }, params: { id }, url: new URL('https://gameonpaper.com/mbb/tournaments/early'), response: { headers: new Headers() }, cache: { set: vi.fn() } });
        expect([await prepareEarlyEvents(astro(), 'mbb'), await prepareEarlyEvent(astro('2026-southwest-maui-invitational'), 'mbb')]).toEqual([{ notFound: true }, { notFound: true }]);
        expect(sdv.from).not.toHaveBeenCalled();
        const off = await get('mbb', '?season=2026', flags());
        expect(off.html).not.toContain('/tournaments/early');
        expect((await get('mbb', '?season=2026')).html).toContain('href="/mbb/tournaments/early?season=2026"');
        expect((await get('mbb', '?season=2010')).html).not.toContain('/tournaments/early');
    });
    test('the season list: every event links its page, with its field and its winner', async () => {
        const { html, status } = await get('mbb', '/early?season=2026');
        expect(status).toBe(200);
        expect(html.match(/data-event="/g)).toHaveLength(EVENTS['mbb:2026'].length);
        expect(html).toContain('href="/mbb/tournaments/early/2026-southwest-maui-invitational"');
        const net = new Map(STRENGTH.map((r: any) => [r.team_id, r.adj_net_rtg]));
        const nets = eventTeams(event('mbb:2026', 'southwest-maui-invitational')).flatMap((t) => (net.get(t.id) as number) ?? []);
        expect(nets).toHaveLength(7); // Chaminade is Division II
        expect(row(html, 'data-event="southwest-maui-invitational"')).toContain(`Nov 24 to 26 8 +${(nets.reduce((a, b) => a + b, 0) / 7).toFixed(1)}`);
        expect(row(html, 'data-event="southwest-maui-invitational"')).toMatch(/USC Trojans 3-0$/);
        expect(html).not.toContain('early-events-next'); // a finished season has no next game
        const [, table, q] = sdv.from.mock.calls.find((c: unknown[]) => c[1] === 'schedule')!;
        expect([table, q.season, q.season_type, q.notes_headline__isnull, q.game_date__lt]).toEqual(['schedule', '2026', '2', 'false', '2026-01-10']);
    });
    test("an event's page: every game links its page, a Division II team is plain text, and the head keeps the result out", async () => {
        const { html, status } = await get('mbb', '/early/2026-southwest-maui-invitational');
        expect(status).toBe(200);
        expect(html.match(/data-event-game="/g)).toHaveLength(12);
        expect(html.match(/href="\/mbb\/game\/\d+"/g)).toHaveLength(12);
        expect(row(html, 'data-team="30"')).toContain('Champion 3-0 +6.0');
        expect(html.split('data-team="2070"')[1]?.split('</th>')[0] ?? '').not.toContain('<a');
        expect(html.split('</head>')[0]).not.toMatch(/USC|Champion\b/);
        expect((await get('wbb', '/early/2027-paradise-jam')).html).toContain('Reef Division');
    });
    test('an unknown event or season is the 404, a failed schedule the 503, and failed projections only blank their column', async () => {
        const { prepareEarlyEvent } = await import('../src/routes/basketball/earlyEvents');
        const astro = (id: string): any => ({ locals: flags('bball-early-events'), params: { id }, url: new URL('https://gameonpaper.com/x'), response: { headers: new Headers() }, cache: { set: vi.fn() } });
        for (const id of ['2026-no-such-event', '2015-southwest-maui-invitational', 'maui']) expect(await prepareEarlyEvent(astro(id), 'mbb'), id).toEqual({ notFound: true });
        down.priors = true;
        const a = astro('2026-southwest-maui-invitational');
        expect('event' in (await prepareEarlyEvent(a, 'mbb'))).toBe(true);
        expect(a.cache.set).toHaveBeenLastCalledWith(false);
        const page = await get('mbb', '/early/2026-southwest-maui-invitational');
        expect(page.html).not.toContain('vs. projected');
        expect(page.html).not.toContain('Projected:');
        down.schedule = true;
        expect((await get('mbb', '/early?season=2026')).status).toBe(503);
        expect((await get('mbb', '/early/2026-southwest-maui-invitational')).status).toBe(503);
    });
    test('before a season has any, the bare page shows the last one and a named season says so', async () => {
        const saved = FIX.schedule['mbb:2027'];
        delete FIX.schedule['mbb:2027'];
        try {
            expect((await get('mbb', '/early')).html).toContain('Early-season tournaments, 2025-26');
            expect((await get('mbb', '/early?season=2027')).html).toContain('id="early-events-empty"');
        } finally { FIX.schedule['mbb:2027'] = saved; }
    });
});
