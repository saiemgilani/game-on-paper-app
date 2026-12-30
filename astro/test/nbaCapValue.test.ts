// 'nba-cap-value' (ACC-2026-0474): the Worth column on the NBA cap sheet. The arithmetic is checked on the real 2025-26
// player_war totals; the sheet itself is the synthetic fixture (real salaries are private and never enter this repo).
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const secrets: Record<string, string | undefined> = vi.hoisted(() => ({}));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
const reads = vi.hoisted(() => ({ cap: vi.fn(), rows: vi.fn() }));
vi.mock('../src/resources/nbaCap', () => ({ readCapFile: reads.cap }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<object>()), retrieveRowsFrom: reads.rows }));

import { prepareNbaTeamCap } from '../src/routes/nba/teamCap';
import { retrieveCapValue } from '../src/resources/nbaCapValue';
import { sheetFor, stripAdminOnly, type CapFile } from '../src/utils/nbaCap';
import { capValue, fmtMillions, fmtWins, LEAGUE_PAYROLL_CAPS, MIN_LEAGUE_WAR, SEASON_WAR, wholeSeason, type CapValueReads, type WarRow } from '../src/utils/nbaCapValue';
import { FLAGS } from '../src/utils/features';

const load = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const file = (): CapFile => load('nba-team-cap');
const fixture = (): CapValueReads => load('nba-cap-value');
/** every player's 2025-26 regular-season WAR, public (sportsdataverse-py nba_player_war) */
const WAR_2026: WarRow[] = (load('nba-player-war-2026') as [number, number][]).map(([player_id, war]) => ({ player_id, war }));
const nets = () => sheetFor(file(), 17, 'BKN')!;
const PLUS = { tier: 'plus', email: 'reader@example.test' };
const SGA = 1628983;

describe('the arithmetic', () => {
    test('the calculator itself rejects duplicate current and prior season rows', () => {
        const war = [...WAR_2026, WAR_2026[0]];
        for (const reads of [{ war, priorWar: null }, { war: [], priorWar: war }, { war: war.slice(-2).concat(war.slice(-2)), priorWar: WAR_2026 }]) {
            expect(capValue(nets(), { ...fixture(), ...reads })).toBeNull();
        }
    });
    test('a malformed identifier cannot contribute to the league denominator', () => {
        expect(wholeSeason(WAR_2026)).toBe(true);
        for (const player_id of [null, '', ' ', 0, -4, 2.5, 'retired', '9007199254740992', '0x40', '1e3']) {
            expect(wholeSeason([{ ...WAR_2026[0], player_id }, ...WAR_2026.slice(1)])).toBe(false);
        }
    });
    test('a broken association cannot inherit last year or displace a valid teammate', () => {
        const priorIds = [{ espn_athlete_id: 9000001, nba_player_id: SGA }];
        for (const nba_player_id of ['unreadable', '0x' + SGA.toString(16), SGA + 'e0']) {
            const ids = [{ espn_athlete_id: 9000001, nba_player_id }, { espn_athlete_id: '9000002', nba_player_id: String(SGA) }];
            const result = capValue(nets(), { war: [], priorWar: WAR_2026, priorIds, ids })!;
            expect(result.byAthlete.has(9000001)).toBe(false);
            expect(result.byAthlete.has(9000002)).toBe(true);
            expect(result.total).toEqual(result.byAthlete.get(9000002));
        }
    });
    test('a full season of real WAR adds up to the constant, and the league is worth its payroll', () => {
        const total = WAR_2026.reduce((a, r) => a + Number(r.war), 0);
        expect(Math.abs(total / SEASON_WAR - 1)).toBeLessThan(0.02);
        const sheet = nets();
        const players = WAR_2026.map((r) => ({ espn_athlete_id: Number(r.player_id), name: 'x', salary_by_season: [] }));
        const v = capValue({ ...sheet, team: { ...sheet.team, players } }, { war: WAR_2026, priorWar: null, ids: WAR_2026.map((r) => ({ espn_athlete_id: r.player_id, nba_player_id: r.player_id })) })!;
        expect(v.total!.worth).toBeCloseTo(LEAGUE_PAYROLL_CAPS * 150_000_000, -2);
        expect(v.onPace, 'a finished season is not a pace').toBe(false);
        expect(v.perWin).toBeCloseTo(6_834_204, -1);
        const mvp = v.byAthlete.get(SGA)!;
        expect(mvp.wins).toBeCloseTo(Number(WAR_2026.find((r) => r.player_id === SGA)!.war) * SEASON_WAR / total, 6);
        expect(Math.max(...[...v.byAthlete.values()].map((p) => p.wins))).toBeLessThan(25);
    });
    test('part of a season is put on a full-season pace: half of everyone\'s WAR is worth the same', () => {
        const ids = [{ espn_athlete_id: 9000001, nba_player_id: SGA }];
        const full = capValue(nets(), { war: WAR_2026, priorWar: null, ids })!;
        const half = capValue(nets(), { war: WAR_2026.map((r) => ({ ...r, war: Number(r.war) / 2 })), priorWar: null, ids })!;
        expect(half.byAthlete.get(9000001)!.worth).toBeCloseTo(full.byAthlete.get(9000001)!.worth, 0);
        expect([half.onPace, half.seasonLabel]).toEqual([true, '2026-27']);
    });
    test('a young season gives way to the last one, at this season\'s rate; with neither there is no column', () => {
        const ids = [{ espn_athlete_id: '9000001', nba_player_id: String(SGA) }];
        const early = [{ player_id: SGA, war: MIN_LEAGUE_WAR - 1 }];
        const v = capValue(nets(), { war: early, priorWar: WAR_2026, ids })!;
        expect([v.season, v.seasonLabel, v.onPace]).toEqual([2026, '2025-26', false]);
        expect(v.byAthlete.get(9000001)!.worth).toBeCloseTo(capValue(nets(), { war: WAR_2026, priorWar: null, ids })!.byAthlete.get(9000001)!.worth, 0);
        expect(capValue(nets(), { war: early, priorWar: null, ids })).toBeNull();
        expect(capValue(nets(), { war: [], priorWar: [], ids })).toBeNull();
    });
    test('below replacement is negative and stays in the total; no row or no id is no value, never zero', () => {
        const v = capValue(nets(), fixture())!;
        expect(v.byAthlete.get(9000006)!.worth).toBeLessThan(0);
        expect(v.byAthlete.get(9000008)!.worth).toBe(0);
        expect(v.byAthlete.has(9000009)).toBe(false);
        expect(v.total!.wins).toBeCloseTo([...v.byAthlete.values()].reduce((a, p) => a + p.wins, 0), 9);
        expect(v.total!.worth).toBeCloseTo([...v.byAthlete.values()].reduce((a, p) => a + p.worth, 0), 3);
        expect(v.total!.worth).toBeLessThan([...v.byAthlete.values()].reduce((a, p) => a + Math.max(0, p.worth), 0));
        expect(capValue(nets(), { ...fixture(), ids: [] })!.total).toBeNull();
        expect(capValue(nets(), { ...fixture(), ids: [{ espn_athlete_id: null, nba_player_id: 1 }, { espn_athlete_id: 9000001, nba_player_id: null }] })!.byAthlete.size).toBe(0);
    });
    test('the numbers never use a salary: changing every one changes nothing', () => {
        const other = nets();
        other.team.players!.forEach((p) => p.salary_by_season!.forEach((s) => { s.amount = 1; }));
        expect(capValue(other, fixture())).toEqual(capValue(nets(), fixture()));
    });
    test('the formats', () => {
        expect([31_249_000, 0, -3_100_000, -40_000].map(fmtMillions)).toEqual(['$31.2M', '$0.0M', '($3.1M)', '$0.0M']);
        expect([4.21, 1, -0.02, -1.5].map(fmtWins)).toEqual(['4.2 wins', '1.0 win', '0.0 wins', '-1.5 wins']);
    });
});

describe('the reads', () => {
    beforeEach(() => { reads.rows.mockReset(); });
    const serve = (war: Record<string, WarRow[]>) => reads.rows.mockImplementation(async (_src: unknown, table: string, q: Record<string, string>) =>
        (table === 'player_war' ? war[q.season] : [{ espn_athlete_id: 1, nba_player_id: 2 }]));
    test('conflicting ids within one season cannot fall back to an older or last match', async () => {
        const player = { espn_athlete_id: 9000001, nba_player_id: SGA };
        const other = { ...player, espn_athlete_id: 9000002 };
        const conflict = { ...player, nba_player_id: 1 };
        for (const ids of [[player, conflict, player], [player, conflict], [conflict, player]]) {
            reads.rows.mockImplementation(async (_src: unknown, table: string, q: Record<string, string>) => {
                if (table === 'player_war') return q.season === '2027' ? [] : WAR_2026;
                return q.season === '2027' ? [...ids, other, other] : [player];
            });
            const v = capValue(nets(), await retrieveCapValue(2027))!;
            expect(v.byAthlete.has(9000001)).toBe(false);
            expect(v.total).toEqual(v.byAthlete.get(9000002));
        }
    });
    test('strict reads of this season; the last one only while this one is young', async () => {
        serve({ 2027: WAR_2026 });
        expect((await retrieveCapValue(2027)).priorWar).toBeNull();
        expect(reads.rows.mock.calls.map((c) => [c[1], c[2].season, c[4]])).toEqual([['player_war', '2027', true], ['player_crosswalk', '2027', true]]);
        serve({ 2027: [{ player_id: 1, war: 3 }], 2026: WAR_2026 });
        expect((await retrieveCapValue(2027)).priorWar).toHaveLength(WAR_2026.length);
    });
    test('a young season reads the last one\'s ids too, and this season\'s win', async () => {
        reads.rows.mockImplementation(async (_src: unknown, table: string, q: Record<string, string>) => {
            if (table === 'player_war') return q.season === '2027' ? [{ player_id: 1, war: 3 }] : WAR_2026;
            return q.season === '2027' ? [{ espn_athlete_id: 9000001, nba_player_id: SGA }] : [{ espn_athlete_id: 9000001, nba_player_id: 1 }, { espn_athlete_id: 9000002, nba_player_id: SGA }];
        });
        const v = capValue(nets(), await retrieveCapValue(2027))!;
        expect(v.byAthlete.has(9000002), 'only in the last season\'s ids').toBe(true);
        expect(v.byAthlete.get(9000001)!.wins).toBe(v.byAthlete.get(9000002)!.wins);
        // The two crosswalks resolve to the same row of 2025-26 player WAR.
        expect(v.total).toEqual(v.byAthlete.get(9000001));
    });
    test.each([['no WAR', { player_id: 7, war: null }], ['a second row', WAR_2026[0]]])('a player with %s: throws, since the league total would be wrong', async (_name, row) => {
        serve({ 2027: [...WAR_2026, row] });
        await expect(retrieveCapValue(2027)).rejects.toThrow(/without WAR, or twice/);
    });
    test('both the league denominator and crosswalk require a complete response before caching', async () => {
        serve({ 2027: WAR_2026 });
        await retrieveCapValue(2027);
        expect(reads.rows).toHaveBeenCalledTimes(2);
        for (const [, table, , , , , check] of reads.rows.mock.calls) {
            const data = table === 'player_war' ? WAR_2026 : fixture().ids;
            expect(check({ data, count: data.length, next: null })).toBe(true);
            if (table === 'player_war') {
                const duplicate = [...WAR_2026, WAR_2026[0]];
                expect(check({ data: duplicate, count: duplicate.length, next: null })).toBe(false);
                expect(check({ data: [{ ...WAR_2026[0], war: null }], count: 1, next: null })).toBe(false);
            }
            expect(check({ data, count: data.length, next: 'more' })).toBe(false);
            expect(check({ data, count: data.length + 1, next: null })).toBe(false);
            expect(check({ data: Array(1500).fill(data[0]), count: 1500, next: null })).toBe(false);
        }
    });
    test('a read that fills its limit throws: a short league total would raise everyone', async () => {
        serve({ 2027: Array.from({ length: 1500 }, (_, i) => ({ player_id: i, war: 1 })) });
        await expect(retrieveCapValue(2027)).rejects.toThrow(/filled its 1500-row limit/);
    });
});

describe('the route', () => {
    const astro = (locals: Record<string, unknown>) => ({ params: { id: '1610612751' }, locals, response: { headers: new Headers() }, url: new URL('https://gameonpaper.com/nba/team/1610612751/cap'), cache: { set: () => {} } }) as any;
    beforeEach(() => {
        reads.rows.mockReset().mockImplementation(async (_s: unknown, table: string) => (table === 'player_war' ? fixture().war : fixture().ids));
        reads.cap.mockReset().mockResolvedValue({ ok: true, file: file() });
        for (const k of Object.keys(secrets)) delete secrets[k];
    });
    afterEach(() => vi.restoreAllMocks());
    test('the flag is preview', () => expect(FLAGS['nba-cap-value']).toBe('preview'));
    test('on: a Plus viewer gets the numbers', async () => {
        const r: any = await prepareNbaTeamCap(astro({ preview: true, plus: PLUS }));
        expect(r.value.byAthlete.size).toBe(8);
    });
    test('off: no key, no read', async () => {
        const r = await prepareNbaTeamCap(astro({ preview: true, plus: PLUS, flagOverrides: { 'nba-cap-value': false } }));
        expect(r).not.toHaveProperty('value');
        expect(reads.rows).not.toHaveBeenCalled();
    });
    test('without Plus: the teaser, no number and no read', async () => {
        const r = await prepareNbaTeamCap(astro({ preview: true, flagOverrides: { 'gop-plus': true } }));
        expect(r).toMatchObject({ teaser: true, valueTeaser: true });
        expect(r).not.toHaveProperty('value');
        expect(reads.rows).not.toHaveBeenCalled();
    });
    test.each(['cap_lines', 'players.salary_by_season', 'season'])('%s admin-only: a reader gets no column and no read; an admin keeps it', async (name) => {
        reads.cap.mockResolvedValue({ ok: true, file: { ...file(), admin_only_fields: [name] } });
        expect(await prepareNbaTeamCap(astro({ preview: true, plus: PLUS }))).not.toHaveProperty('value');
        expect(reads.rows).not.toHaveBeenCalled();
        expect((await prepareNbaTeamCap(astro({ preview: true, adminAuthed: true, adminPlus: true })) as any).value.byAthlete.size).toBe(8);
    });
    test('a failed read costs the column, never the sheet', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.rows.mockRejectedValue(new Error('down'));
        const r: any = await prepareNbaTeamCap(astro({ preview: true, plus: PLUS }));
        expect(r.sheet.team.abbr).toBe('BKN');
        expect(r.value).toBeNull();
        expect(log.mock.calls).toEqual([['nba cap value: the read failed']]);
    });
});

describe('the render', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const team = { team_id: 1610612751, tricode: 'BKN', name: 'Brooklyn Nets', color: '#000000', espn_id: 17 };
    async function render(props: Record<string, unknown>) {
        const { default: Route } = await import('../src/components/routes/NbaTeamCapRoute.astro');
        return container.renderToString(Route, { props: { team, ...props }, request: new Request('https://gameonpaper.com/nba/team/1610612751/cap'), locals: { league: 'nba', preview: true } as any });
    }
    const grid = (html: string) => html.slice(html.indexOf('id="nba-cap-grid"'), html.indexOf('</table>', html.indexOf('id="nba-cap-grid"')));
    const cells = (html: string) => grid(html).split('<tr').slice(1).map((r) => (r.match(/<t[hd][ >]/g) ?? []).length);
    test('one more column, on every row, right after the season\'s salary', async () => {
        const off = await render({ sheet: nets() });
        const on = await render({ sheet: nets(), value: capValue(nets(), fixture()) });
        expect(cells(on)).toEqual(cells(off).map((n) => n + 1));
        expect(new Set(cells(on)).size).toBe(1);
        // 4.0 of 260 league WAR = 11.8 wins on pace, at 150M x 34.9 / 766 a win
        expect(grid(on)).toMatch(/\$40,000,000<\/td><td class="numeral text-center text-nowrap">\$80\.5M<span class="d-block text-muted small">11\.8 wins/);
        expect(on).toContain('($8.1M)');
        expect(on).toContain('on pace');
        expect(on).toContain('about $6.8M a win');
        expect(on).toContain('The team total counts each NBA player once.');
        expect(on.match(/data-flag="nba-cap-value"/g)).toHaveLength(1);
    });
    test('off, the page is today\'s byte for byte; no marker, no note', async () => {
        const off = await render({ sheet: nets() });
        expect(off).not.toContain('nba-cap-value');
        expect(off).not.toContain('nba-cap-worth-note');
        expect(off).not.toContain('Worth');
    });
    test('last season\'s wins say so; numbers that can\'t be had leave the grid as it was, with a line', async () => {
        const prior = await render({ sheet: nets(), value: capValue(nets(), { ...fixture(), war: [], priorWar: fixture().war }) });
        expect(prior).toContain('from 2025-26');
        expect(prior).not.toContain('on pace');
        const none = await render({ sheet: nets(), value: null });
        expect(grid(none)).toBe(grid(await render({ sheet: nets() })));
        expect(none).toContain('is unavailable right now');
    });
    test('the teaser names the column and carries the marker, with no figure', async () => {
        const html = await render({ teaser: true, valueTeaser: true });
        expect(html).toContain('data-flag="nba-cap-value"');
        expect(html.match(/id="plus-teaser"/g)).toHaveLength(1);
        expect(html).not.toMatch(/\$\d/);
    });
    test('a stripped sheet renders without the column', async () => {
        const s = stripAdminOnly(nets(), ['players.salary_by_season']);
        expect(capValue(s, fixture())).toBeNull();
    });
});
