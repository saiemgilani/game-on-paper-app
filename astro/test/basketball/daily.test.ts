// astro/test/basketball/daily.test.ts
// ACC-2026-0426 ('bball-daily'): /<nba|wnba>/daily, who moved in the latest ratings update and why, then today's games. The
// ratings are two real dates of the public current-impact files per league (fixtures/README.md, daily-impact-update.json.gz)
// and the games real ESPN scoreboard captures; the Data API is a mocked retrieveRowsFrom and any network call fails the file.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ImpactUpdate } from '../../src/resources/currentImpact';
import { gamesBetween, movers, signed2 } from '../../src/utils/bballDaily';
import { bballOnly } from '../helpers/flags';
import { withoutRoot } from '../helpers/astroRoot';
import NotFound from '../../src/pages/404.astro';

const fetched: string[] = [];
vi.stubGlobal('fetch', async (u: unknown) => { fetched.push(String(u)); throw new Error(`network: ${String(u)}`); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

type Pro = 'nba' | 'wnba';
const fix = (p: string) => readFileSync(new URL(`../fixtures/${p}`, import.meta.url));
const UPDATES = JSON.parse(gunzipSync(fix('daily-impact-update.json.gz')).toString()) as Record<Pro, ImpactUpdate & { season: number; asOf: string; previous: string }>;
const LINES = JSON.parse(fix('hub-game-lines.json').toString()) as Record<string, any[]>;
const events = (lg: Pro) => JSON.parse(fix(lg === 'nba' ? 'nba/scoreboard-20250115.json' : 'wnba/scoreboard-20250801.json').toString()).content.sbData.events as any[];
const DAY = { nba: '2025-01-15', wnba: '2025-08-01' };
/** a day of the season each league's ratings are from */
const NOW = { nba: '2026-12-22T17:00:00Z', wnba: '2026-09-26T17:00:00Z' };

const sb = vi.fn();
vi.mock('../../src/resources/espn', async (orig) => ({ ...(await orig<typeof import('../../src/resources/espn')>()), getScoreboardForDay: (...a: unknown[]) => sb(...a) }));
const rows = vi.fn();
vi.mock('../../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => rows(...a) }));

/** The Data API over the fixture: it answers by the query, so a wrong date, season, order or season type gets the wrong rows or none. */
const api = (lg: Pro) => async (_src: unknown, table: string, q: Record<string, string>) => {
    const u = UPDATES[lg];
    if (table === 'game_lines') return LINES[lg].filter((r) => String(r.game_id) === q.game_id);
    if (q.season !== String(u.season)) return [];
    if (table === 'player_impact') return q.season_type === 'Regular Season' ? u.players : [];
    if (table !== 'current_impact') throw new Error(`unexpected read ${table}`);
    if (q.as_of) return q.as_of === u.asOf ? u.now : q.as_of === u.previous ? u.before : [];
    const dates = [u.previous, u.asOf].filter((d) => !q.as_of__lt || d < q.as_of__lt);
    return (q.order === '-as_of' ? dates.reverse() : dates).slice(0, Number(q.limit)).map((as_of) => ({ as_of }));
};
const ratingReads = () => rows.mock.calls.filter((c) => c[1] !== 'game_lines');

let container: AstroContainer;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    container.insertPageRoute('/404', NotFound);
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => { sb.mockReset(); rows.mockReset(); });

const serve = (lg: Pro) => {
    vi.setSystemTime(new Date(NOW[lg]));
    sb.mockResolvedValue({ day: DAY[lg], events: events(lg), degraded: false });
    rows.mockImplementation(api(lg));
};
const KEEP = ['bball-daily', 'bball-current-impact', 'wnba-current-impact'];
async function page(lg: Pro, locals: Partial<App.Locals> = {}): Promise<{ html: string; res: Response }> {
    const { default: Page } = await import(/* @vite-ignore */ `../../src/pages/${lg}/daily.astro`);
    const l = { preview: true, ...locals, flagOverrides: { ...bballOnly(...KEEP), ...locals.flagOverrides } };
    const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${lg}/daily`), locals: l as App.Locals });
    return { html: withoutRoot(await res.text()), res };
}
const section = (html: string, id: string) => { const s = html.slice(html.indexOf(`id="${id}"`)); return s.slice(0, s.indexOf('</table>')); };
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
/** the page's own body: its inline scripts and the shell's say `undefined` */
const body = (html: string) => { const s = html.slice(html.indexOf('id="daily"')); return s.slice(0, s.indexOf('<script')); };
const card = (games: string, id: string) => text(games.split('class="col-xl-3 col-lg-6"').find((c) => c.includes(`/nba/game/${id}`)) ?? '');
const tableRows = (html: string, id: string) => section(html, id).split('<tbody>')[1].split('</tr>').map(text).filter(Boolean);

describe('movers', () => {
    test('the NBA from Dec 15 to Dec 21, 2026: the ten biggest rises and falls of the 387 who played, largest first', () => {
        const { up, down } = movers(UPDATES.nba);
        expect(up).toHaveLength(10);
        expect(down).toHaveLength(10);
        expect(up.slice(0, 3).map((m) => m.name)).toEqual(['Gary Trent Jr.', 'Sam Merrill', 'Collin Murray-Boyles']);
        expect(down.slice(0, 3).map((m) => m.name)).toEqual(['Georges Niang', 'Herbert Jones', 'Nikola Topić']);
        expect(up[0].change).toBeCloseTo(0.5088, 4);
        expect(up[0].boxChange).toBeCloseTo(0.2444, 4);
        expect(down[0].change).toBeCloseTo(-0.6569, 4);
        const every = movers(UPDATES.nba, Infinity);
        // 387 played; the ones whose change prints as 0.00 are not listed
        expect(every.up.length + every.down.length).toBeGreaterThan(370);
        expect(every.up.length + every.down.length).toBeLessThanOrEqual(387);
    });
    for (const lg of ['nba', 'wnba'] as const) {
        test(`${lg}: each move is the difference of two published ratings, and both splits add up to it`, () => {
            const u = UPDATES[lg];
            const at = (rs: typeof u.now, id: number) => rs.find((r) => r.player_id === id)!;
            const { up, down } = movers(u);
            for (const m of [...up, ...down]) {
                expect(m.change).toBeCloseTo(at(u.now, m.playerId).current_impact! - at(u.before, m.playerId).current_impact!, 10);
                expect(m.offChange + m.defChange).toBeCloseTo(m.change, 10);
                expect(m.boxChange + m.resultsChange).toBeCloseTo(m.change, 10);
            }
            expect(up.map((m) => m.change)).toEqual(up.map((m) => m.change).sort((a, b) => b - a));
            expect(down.map((m) => m.change)).toEqual(down.map((m) => m.change).sort((a, b) => a - b));
        });
    }
    test('a player who sat out drifted by 1.40, more than anyone who played moved, and is not a mover', () => {
        const u = UPDATES.nba;
        const idle = 1629726;
        const one = (rs: typeof u.now) => rs.filter((r) => r.player_id === idle);
        expect(one(u.now)[0].current_impact! - one(u.before)[0].current_impact!).toBeCloseTo(-1.399, 3);
        // named, so the possession count alone keeps him off
        const players = [{ player_id: idle, player_name: 'Idle', team_abbreviation: null, teams: null }];
        expect(movers({ now: one(u.now), before: one(u.before), players })).toEqual({ up: [], down: [] });
    });
    test('a player on one date only, one with a null value and one without a name are left out', () => {
        const u = UPDATES.nba;
        const id = movers(u).up[0].playerId;
        const now = u.now.filter((r) => r.player_id === id), before = u.before.filter((r) => r.player_id === id);
        const none = { up: [], down: [] };
        expect(movers({ now, before, players: u.players }).up).toHaveLength(1);
        expect(movers({ now, before: [], players: u.players })).toEqual(none);
        expect(movers({ now: [{ ...now[0], o_prior: null }], before, players: u.players })).toEqual(none);
        expect(movers({ now, before, players: [] })).toEqual(none);
    });
    test('the dates and the signs in words', () => {
        expect(gamesBetween('2026-12-15', '2026-12-21')).toBe('Dec 15 to 20');
        expect(gamesBetween('2026-12-29', '2027-01-05')).toBe('Dec 29 to Jan 4');
        expect(gamesBetween('2026-12-21', '2026-12-22')).toBe('Dec 21');
        expect([0.509, -0.657, 0.001, -0.001].map(signed2)).toEqual(['+0.51', '−0.66', '0.00', '0.00']);
    });
});

describe('the page', () => {
    test('NBA: both lists with their splits, the games of the update named, then tonight with its lines', async () => {
        serve('nba');
        const { html } = await page('nba');
        expect(html).toContain('data-flag="bball-daily"');
        expect(text(html)).toContain('Current impact after the games of Dec 15 to 20, for players who played in them.');
        expect(tableRows(html, 'daily-up')).toHaveLength(10);
        expect(tableRows(html, 'daily-up')[0]).toBe('Gary Trent Jr. MIL −4.4 +0.51 +0.24 +0.26 +0.55 −0.04');
        expect(tableRows(html, 'daily-down')[0]).toMatch(/^Georges Niang GSW −1\.7 −0\.66 −0\.39 −0\.27 /);
        expect(section(html, 'daily-up')).toContain('href="/nba/players/1629018');
        expect(section(html, 'daily-up')).toContain('hulk-text-green');
        expect(section(html, 'daily-down')).toContain('hulk-text-purple');
        const games = html.slice(html.indexOf('id="daily-games"'));
        for (const e of events('nba')) expect(games).toContain(`/nba/game/${e.id}`);
        // each card carries its own game's line, read off its fixture row
        for (const e of events('nba')) {
            const row = LINES.nba.find((r) => String(r.game_id) === e.id)!;
            const home = e.competitions[0].competitors.find((c: any) => c.homeAway === 'home').team.abbreviation;
            const away = e.competitions[0].competitors.find((c: any) => c.homeAway === 'away').team.abbreviation;
            const spread = row.spread_home_close;
            expect(card(games, e.id), e.id).toContain(`Line: ${spread < 0 ? home : away} -${Math.abs(spread)}, O/U ${row.total_close}`);
        }
        expect(body(html)).not.toMatch(/NaN|undefined|\[object/);
        // two date reads, two dates and the names
        expect(ratingReads()).toHaveLength(5);
    });
    test('WNBA: its own ratings and games', async () => {
        serve('wnba');
        const { html } = await page('wnba');
        expect(text(html)).toContain('after the games of Sep 18 to 24');
        expect(tableRows(html, 'daily-up')[0]).toMatch(/^Juste Jocyte GSV −2\.6 \+1\.03 /);
        expect(html).toContain(`/wnba/game/${events('wnba')[0].id}`);
        expect(body(html)).not.toMatch(/NaN|undefined|\[object/);
    });
    test('the season has no ratings yet, or only its first: it says so and the games still show', async () => {
        serve('wnba');
        vi.setSystemTime(new Date('2026-12-22T17:00:00Z')); // the 2027 season: no rows
        const off = await page('wnba');
        expect(text(off.html)).toContain("The season's ratings start on opening night.");
        expect(off.html).toContain('id="daily-games"');
        serve('nba');
        rows.mockImplementation(async (s: unknown, t: string, q: Record<string, string>) => (q.as_of__lt ? [] : api('nba')(s, t, q)));
        const first = await page('nba');
        expect(text(first.html)).toContain("The season's first ratings are from December 21, 2026.");
        expect(first.html).not.toContain('id="daily-up"');
    });
    test('a failed or empty ratings read says so, is never cached and leaves the games up', async () => {
        for (const broken of [
            async (s: unknown, t: string, q: Record<string, string>) => { if (t === 'player_impact') throw new Error('503'); return api('nba')(s, t, q); },
            async (s: unknown, t: string, q: Record<string, string>) => (q.as_of === UPDATES.nba.previous ? [] : api('nba')(s, t, q)),
        ]) {
            serve('nba');
            rows.mockImplementation(broken);
            const { html, res } = await page('nba');
            expect(html).toContain('id="daily-movers-failed"');
            expect(html).not.toContain('id="daily-up"');
            expect(html).toContain(`/nba/game/${events('nba')[0].id}`);
            expect(res.headers.get('Cache-Control')).toBe('no-store');
        }
    });
    test("the games are headed Tonight only on their own Eastern date: last night's and next season's name their day", async () => {
        const heading = (html: string) => text(html.slice(html.indexOf('id="daily-games-heading"')).split('</h2>')[0].split('>')[1]);
        serve('nba');
        for (const [day, at, want] of [
            ['2026-12-22', '2026-12-22T17:00:00Z', 'Tonight'],
            ['2026-12-22', '2026-12-23T04:30:00Z', 'Tonight'],  // 11:30 PM ET, already tomorrow in UTC
            ['2026-12-21', '2026-12-22T15:30:00Z', 'Monday, December 21'],
            ['2027-05-08', '2026-12-22T15:30:00Z', 'Saturday, May 8'],
        ] as const) {
            vi.setSystemTime(new Date(at));
            sb.mockResolvedValue({ day, events: events('nba'), degraded: false });
            expect(heading((await page('nba')).html), `${day} at ${at}`).toBe(want);
        }
    });
    test('ESPN down: the scoreboard says so and the ratings still show', async () => {
        serve('nba');
        sb.mockResolvedValue({ day: DAY.nba, events: [], degraded: true });
        const { html } = await page('nba');
        expect(html).toContain('The scoreboard is unavailable right now.');
        expect(tableRows(html, 'daily-up')).toHaveLength(10);
    });
});

describe('who sees it', () => {
    test("'bball-daily' off: the site's 404, no read", async () => {
        serve('nba');
        for (const lg of ['nba', 'wnba'] as const) {
            const { html, res } = await page(lg, { flagOverrides: { 'bball-daily': false } });
            expect(res.status, lg).toBe(404);
            expect(html, lg).not.toContain('id="daily"');
        }
        expect(rows).not.toHaveBeenCalled();
        expect(sb).not.toHaveBeenCalled();
    });
    test('the ratings flag off: the games alone, no ratings read', async () => {
        serve('nba');
        const { html } = await page('nba', { flagOverrides: { 'bball-current-impact': false } });
        expect(html).not.toContain('id="daily-movers"');
        expect(html).toContain('id="daily-games"');
        expect(ratingReads()).toEqual([]);
    });
    test("Plus launched: a reader without it gets the Plus card and no rating is read; a Plus reader gets the lists", async () => {
        serve('nba');
        const free = await page('nba', { flagOverrides: { 'gop-plus': true } });
        expect(free.html).toContain('id="plus-teaser"');
        expect(free.html).not.toContain('id="daily-up"');
        expect(ratingReads()).toEqual([]);
        const plus = await page('nba', { flagOverrides: { 'gop-plus': true }, plus: { email: 'x' } as any });
        expect(plus.html).not.toContain('id="plus-teaser"');
        expect(tableRows(plus.html, 'daily-up')).toHaveLength(10);
    });
});
