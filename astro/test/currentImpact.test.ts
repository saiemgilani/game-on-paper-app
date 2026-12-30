// BB-G56: the NBA player page's Season impact / Current impact rows behind 'bball-current-impact', folded into the Impact
// table (Q17). The pure step (his player_impact row's season rating and his latest current_impact row as two table rows;
// early in the season, mostly prior), the read (current_impact in the games schema by person id, the latest as_of), the
// page-side step (the flag and the NBA from 2006-07 gate the read; the season rating shares BB-G6's read; a failed read keeps
// the page and is never cached), the Impact table's rows and caption, and the page: flag off is byte for byte the NBA
// byte-identity capture. On real producer output (fixtures/README.md: current-impact.json.gz).
// Every read is mocked.
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { bballOnly } from './helpers/flags';
import { seasonPlayerRows } from './nba/rows';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

// Every read is mocked: a live request from a test sends vitest.config's 'Bearer test' and counts as a failed auth
// against the Data API from this IP (429 lockout). A fetch here fails the file instead.
const fetched: string[] = [];
vi.stubGlobal('fetch', async (input: RequestInfo | URL) => { fetched.push(String(input instanceof Request ? input.url : input)); throw new Error('no network in tests'); });
afterAll(() => { vi.unstubAllGlobals(); expect(fetched).toEqual([]); });

type Row = any; // fixture rows: the producer frames, checked by the tests below
const CI = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/current-impact.json.gz', import.meta.url))).toString()) as Record<'season' | 'latest' | 'opening', Row[]>;
const fx = (path: string) => JSON.parse(readFileSync(new URL(`./fixtures/${path}.json`, import.meta.url)).toString());

const reads = vi.hoisted(() => ({ current: vi.fn(), impact: vi.fn() }));
vi.mock('../src/resources/currentImpact', async (orig) => ({
    ...(await orig<typeof import('../src/resources/currentImpact')>()),
    retrieveCurrentImpact: (...a: unknown[]) => reads.current(...a),
}));
vi.mock('../src/resources/playerImpact', () => ({ retrievePlayerImpact: (...a: unknown[]) => reads.impact(...a) }));
const sdv = vi.hoisted(() => ({ rows: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: (...a: unknown[]) => sdv.rows(...a),
    retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a),
}));
// the player page's other reads, exactly as playerWar.test.ts mocks them
vi.mock('../src/resources/shotQuality', () => ({ retrieveGameShotQuality: async () => [], retrieveTeamShotQuality: async () => [], retrievePlayerShotQuality: async () => [] }));
const oracle = fx('nba/league_context');
const shots = fx('nba/shots') as any[];
const byPlayer = fx('nba/player_games') as Record<string, any[]>;
const lite = (s: any) => ({ game_id: s.game_id, x_legacy: s.x_legacy, y_legacy: s.y_legacy, shot_distance: s.shot_distance, shot_value: s.shot_value, shot_result: s.shot_result });
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => seasonPlayerRows(),
    retrieveLeagueContextRows: async () => [
        ...oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })),
        { season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 },
    ],
    retrievePlayerShots: async (_s: number, id: number) => shots.filter((s) => s.person_id === id).map(lite),
    retrievePlayerGameRows: async (_s: number, id: number) => (byPlayer[String(id)] ?? []).map((g) => ({
        season: 2026, person_id: id, game_id: g.game_id, team_id: g.team_id, team_tricode: 'BKN', attempts: g.attempts, makes: g.makes,
        fg3a: g.fg3a, fg3m: g.fg3m, game_date: g.date, opponent_id: g.opponent_id, opponent: g.opponent, venue: g.venue, win: g.win,
    })),
    retrievePlayerSeasons: async () => [2025, 2026],
}));

import PlayerImpact from '../src/components/nba/PlayerImpact.astro';
import { BASKETBALL } from '../src/basketball/config';
import { NBA_READ_TIMEOUT_MS } from '../src/resources/nbaGames';
import { CURRENT_IMPACT_FIRST_SEASON, currentImpactFlag, hasCurrentImpact } from '../src/resources/currentImpact';
import { prepareBasketballPlayer } from '../src/routes/basketball/player';
import { impactViewsFor, parseControls } from '../src/utils/leaderboards';
import { prepareNbaPlayer } from '../src/routes/nba/player';
import { FLAGS } from '../src/utils/features';
import { currentImpactMeasures, currentImpactPanel, EARLY_POSS } from '../src/utils/currentImpact';
import { signed1 } from '../src/utils/shotQuality';
import { fmtDate } from '../src/nba/format';
import { withoutRoot } from './helpers/astroRoot';
import { metricHelp } from '../src/utils/metricHelp';

const esc = (t: string) => t.replace(/[+.]/g, (c) => `\\${c}`);

const PID = Number(Object.keys(byPlayer)[0]); // 1629008, Michael Porter Jr., a Net in seasonPlayerRows()
const OFF = bballOnly();
const locals = (on: boolean, impact = false) => ({ preview: true, flagOverrides: { ...OFF, 'bball-current-impact': on, 'bball-impact': impact } });
const [S] = CI.season;
const [NOW] = CI.latest;
const [OPEN] = CI.opening;

let container: AstroContainer;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-12T16:00:00Z')); // as byteIdentity.render.test.ts: the page's season picker reads the clock
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { vi.useRealTimers(); });
beforeEach(() => {
    for (const f of [...Object.values(reads), sdv.rows, sdv.from]) f.mockReset();
    reads.current.mockResolvedValue(CI.latest); reads.impact.mockResolvedValue(CI.season);
});

function fakeAstro(on: boolean, impact = false, season = 2026) {
    const cache: unknown[] = [];
    return { astro: { params: { id: String(PID) }, url: new URL(`https://gameonpaper.com/nba/players/${PID}?season=${season}`), locals: locals(on, impact), cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
function ok<T extends object>(r: T | { notFound: true } | { unavailable: true }): T { if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r)); return r as T; }

describe('the captures', () => {
    test("his regular-season row carries the season rating and its box prior; current_impact's opening night has no possessions", () => {
        expect([S.player_id, S.season, S.season_type]).toEqual([PID, 2026, 'Regular Season']);
        expect(S.o_reml_rapm + S.d_reml_rapm).toBeCloseTo(S.reml_rapm, 9);
        expect(S.o_box_prior + S.d_box_prior).toBeCloseTo(S.box_prior, 9);
        expect([OPEN.off_poss, OPEN.def_poss]).toEqual([0, 0]);
        expect(NOW.as_of > OPEN.as_of).toBe(true);
        expect(NOW.off_poss).toBeGreaterThan(EARLY_POSS);
        expect(NOW).not.toHaveProperty('current_impact_lo'); // no interval column: the panel shows none
    });
});

describe('currentImpactPanel', () => {
    test("the season rating and its box prior; the latest current rating, its prior (no net) and its date, as read", () => {
        const p = currentImpactPanel(CI.season, CI.latest)!;
        expect(p.season).toEqual({ rating: { off: S.o_reml_rapm, def: S.d_reml_rapm, net: S.reml_rapm }, prior: { off: S.o_box_prior, def: S.d_box_prior, net: S.box_prior } });
        expect(p.current).toEqual({
            rating: { off: NOW.o_current_impact, def: NOW.d_current_impact, net: NOW.current_impact },
            prior: { off: NOW.o_prior, def: NOW.d_prior, net: null },
            asOf: NOW.as_of, lastGame: NOW.last_game_date, offPoss: NOW.off_poss, defPoss: NOW.def_poss, early: false,
        });
    });
    test('the "mostly prior" cut is under 300 possessions on either side (Nov 17 decisions, #463)', () => {
        expect(EARLY_POSS).toBe(300);
        const early = (off: number, def: number) => currentImpactPanel(CI.season, [{ ...NOW, off_poss: off, def_poss: def }])!.current!.early;
        expect(early(299, 300)).toBe(true);
        expect(early(300, 299)).toBe(true);
        expect(early(300, 300)).toBe(false);
    });
    test('opening night is mostly prior; either side alone still makes a panel; neither, no panel', () => {
        expect(currentImpactPanel(CI.season, CI.opening)!.current!.early).toBe(true);
        expect(currentImpactPanel(CI.season, [{ ...NOW, off_poss: null, def_poss: null }])!.current!.early).toBe(false);
        expect(currentImpactPanel(CI.season, [{ ...NOW, off_poss: null }])!.current!.early).toBe(false);
        expect(currentImpactPanel([], CI.latest)!.season).toBeNull();
        expect(currentImpactPanel(CI.season, [])!.current).toBeNull();
        // a season row before BB-D38's build: reml_rapm null, so no season rating
        expect(currentImpactPanel([{ ...S, o_reml_rapm: null, d_reml_rapm: null, reml_rapm: null }], [])).toBeNull();
        expect(currentImpactPanel([], [])).toBeNull();
    });
    test('as two Impact table rows: the trios as read, each prior in the hover, no rank or percentile', () => {
        const [season, now] = currentImpactMeasures(currentImpactPanel(CI.season, CI.latest));
        expect([season.label, season.off!.value, season.def!.value, season.net.value, season.net.col]).toEqual(['Season impact', S.o_reml_rapm, S.d_reml_rapm, S.reml_rapm, 'reml_rapm']);
        expect([now.label, now.off!.value, now.def!.value, now.net.value, now.net.col]).toEqual(['Current impact', NOW.o_current_impact, NOW.d_current_impact, NOW.current_impact, 'current_impact']);
        expect(season.hover).toContain(`Its box prior: off ${signed1(S.o_box_prior)}, def ${signed1(S.d_box_prior)}, net ${signed1(S.box_prior)}.`);
        expect(now.hover).toContain(`Its prior: off ${signed1(NOW.o_prior)}, def ${signed1(NOW.d_prior)}.`);
        expect([season, now].flatMap((m) => [m.off!, m.def!, m.net]).every((c) => c.rank === null && c.pct === null)).toBe(true);
        expect(currentImpactMeasures(currentImpactPanel([], CI.latest)).map((m) => m.label)).toEqual(['Current impact']);
        expect(currentImpactMeasures(null)).toEqual([]);
    });
});

describe('the read', () => {
    test("current_impact in the NBA games schema by person id, the season's latest as_of; the NBA and the WNBA from 2007", async () => {
        const actual = await vi.importActual<typeof import('../src/resources/currentImpact')>('../src/resources/currentImpact');
        sdv.from.mockResolvedValue(CI.latest);
        expect(await actual.retrieveCurrentImpact('nba', 2026, PID)).toEqual(CI.latest);
        expect(sdv.from).toHaveBeenLastCalledWith(BASKETBALL.nba.gamesSource, 'current_impact', { season: '2026', player_id: String(PID), order: '-as_of', limit: '1' }, 21600, true, NBA_READ_TIMEOUT_MS);
        expect(BASKETBALL.nba.gamesSource.schema).toBe('nba');
        expect([hasCurrentImpact('nba', CURRENT_IMPACT_FIRST_SEASON), hasCurrentImpact('nba', CURRENT_IMPACT_FIRST_SEASON - 1), hasCurrentImpact('wnba', 2026), hasCurrentImpact('wnba', CURRENT_IMPACT_FIRST_SEASON - 1), hasCurrentImpact('mbb', 2026)]).toEqual([true, false, true, false, false]);
        sdv.from.mockResolvedValue(CI.latest);
        await actual.retrieveCurrentImpact('wnba', 2026, PID);
        expect(sdv.from.mock.lastCall?.[0]).toBe(BASKETBALL.wnba.gamesSource);
        expect(BASKETBALL.wnba.gamesSource.schema).toBe('wnba');
    });
});

describe('the WNBA (NM-0407)', () => {
    const wnba = (flags: Record<string, boolean>) => {
        const a = fakeAstro(false);
        a.astro.locals = { preview: true, flagOverrides: { ...OFF, ...flags } };
        a.astro.url = new URL(`https://gameonpaper.com/wnba/players/${PID}?season=2026`);
        return a.astro;
    };
    test("its own flag, 'on' since NM-0434; the NBA's flag alone does not show it", async () => {
        expect(FLAGS['wnba-current-impact']).toBe('on'); // NM-0434, promoted 2026-12-13
        expect([currentImpactFlag('wnba'), currentImpactFlag('nba')]).toEqual(['wnba-current-impact', 'bball-current-impact']);
        const r = ok(await prepareBasketballPlayer(wnba({ 'bball-current-impact': true }), 'wnba'));
        expect(reads.current).not.toHaveBeenCalled();
        expect('currentImpact' in r).toBe(false);
    });
    test('on: both reads for the WNBA, keyed by his person id', async () => {
        const r = ok(await prepareBasketballPlayer(wnba({ 'wnba-current-impact': true }), 'wnba'));
        expect(reads.current).toHaveBeenCalledWith('wnba', 2026, PID);
        expect(reads.impact).toHaveBeenCalledWith('wnba', 2026, PID, false);
        expect(r.currentImpact).toEqual({ seasonRows: CI.season, current: CI.latest });
    });
    test("the NBA's page ignores the WNBA flag", async () => {
        const a = fakeAstro(false);
        a.astro.locals = { preview: true, flagOverrides: { ...OFF, 'wnba-current-impact': true } };
        expect('currentImpact' in ok(await prepareNbaPlayer(a.astro))).toBe(false);
        expect(reads.current).not.toHaveBeenCalled();
    });
    test("the Impact board's Season vs Current view: the WNBA's only with its flag", () => {
        expect(impactViewsFor('wnba')).toEqual(['measures']);
        expect(impactViewsFor('wnba', true)).toEqual(['measures', 'current']);
        expect(impactViewsFor('nba')).toEqual(['measures', 'current']);
        expect(impactViewsFor('wbb', true)).toEqual(['measures']);
        const sp = new URLSearchParams('board=impact&impact=current');
        expect(parseControls(sp, 'wnba', () => true).impact).toBe('measures');
        expect(parseControls(sp, 'wnba', () => true, false, undefined, false, true).impact).toBe('current');
    });
});

describe('the player page', () => {
    test("the flag is 'preview'", () => { expect(FLAGS['bball-current-impact']).toBe('preview'); });
    test('off: no read and no currentImpact key', async () => {
        const r = ok(await prepareNbaPlayer(fakeAstro(false).astro));
        expect(reads.current).not.toHaveBeenCalled();
        expect(reads.impact).not.toHaveBeenCalled();
        expect('currentImpact' in r).toBe(false);
    });
    test('on: both reads keyed by his person id; with the Impact panel on too, its read is shared', async () => {
        const a = fakeAstro(true);
        const r = ok(await prepareNbaPlayer(a.astro));
        expect(reads.current).toHaveBeenCalledWith('nba', 2026, PID);
        expect(reads.impact).toHaveBeenCalledWith('nba', 2026, PID, false);
        expect(r.currentImpact).toEqual({ seasonRows: CI.season, current: CI.latest });
        expect(a.cache.at(-1)).not.toBe(false);
        reads.impact.mockClear();
        const both = ok(await prepareNbaPlayer(fakeAstro(true, true).astro));
        expect(reads.impact).toHaveBeenCalledTimes(1);
        expect(both.impact).toEqual(CI.season);
    });
    test('a failed read is null and never cached', async () => {
        for (const f of [reads.current, reads.impact]) {
            f.mockRejectedValueOnce(new Error('503'));
            const b = fakeAstro(true);
            const rb = ok(await prepareNbaPlayer(b.astro));
            expect(f === reads.current ? rb.currentImpact!.current : rb.currentImpact!.seasonRows).toBeNull();
            expect(b.cache.at(-1)).toBe(false);
        }
    });
    test('before 2006-07: no read and no key', async () => {
        const r = ok(await prepareNbaPlayer(fakeAstro(true, false, CURRENT_IMPACT_FIRST_SEASON - 1).astro));
        expect(reads.current).not.toHaveBeenCalled();
        expect('currentImpact' in r).toBe(false);
    });
});

describe('the Impact table', () => {
    const render = (current: any, rows?: any, season = 2026) => container.renderToString(PlayerImpact, { props: { ...(rows !== undefined ? { rows } : {}), ...(current !== undefined ? { current } : {}), season, name: 'Him' }, locals: { league: 'nba' } as any });
    const both = { seasonRows: CI.season, current: CI.latest };
    const note = ` Current impact as of ${fmtDate(NOW.as_of)} (last game ${fmtDate(NOW.last_game_date)}), from ${NOW.off_poss.toLocaleString('en-US')} offensive and ${NOW.def_poss.toLocaleString('en-US')} defensive possessions this season.`;
    test("'bball-impact' off: just the two rows, the date and the possessions in the caption; no interval anywhere", async () => {
        const html = await render(both);
        expect(html).toMatch(new RegExp(`id="impact-reml_rapm"[\\s\\S]*?Season impact[\\s\\S]*?>${esc(signed1(S.reml_rapm))}</td>`));
        expect(html).toMatch(new RegExp(`id="impact-current_impact"[\\s\\S]*?Current impact[\\s\\S]*?>${esc(signed1(NOW.current_impact))}</td>`));
        expect(html.match(/<tr id="impact-/g)).toHaveLength(2);
        expect(html).toContain(`Per 100 possessions, regular season. Positive is better at both ends.${note}</caption>`);
        expect(html).toContain(`Its box prior: off ${signed1(S.o_box_prior)}`);
        expect(withoutRoot(html)).not.toMatch(/interval|±|undefined|NaN|mostly its prior|id="impact-sample"/);
    });
    test("with 'bball-impact' on: the two rows before WAR, and the rest of the table is BB-G6's", async () => {
        const [plain, folded] = [await render(undefined, CI.season), await render(both, CI.season)];
        const ids = [...folded.matchAll(/<tr id="impact-([a-z_]+)"/g)].map((m) => m[1]);
        expect(ids.slice(-3)).toEqual(['reml_rapm', 'current_impact', 'war']);
        const strip = (h: string) => h.replace(/<tr id="impact-(reml_rapm|current_impact)"[\s\S]*?<\/tr>\s*/g, '').replace(note, '');
        expect(strip(folded)).toBe(plain);
    });
    test("the WNBA page (NM-0407): the two rows carry 'wnba-current-impact' and say her", async () => {
        const wnba = await container.renderToString(PlayerImpact, { props: { current: both, season: 2026, name: 'Her', wnba: true }, locals: { league: 'wnba' } as any });
        expect(wnba.match(/<tr id="impact-[a-z_]+" data-flag="wnba-current-impact"/g)).toHaveLength(2);
        expect(wnba).toContain('toward her box-score prior');
        expect(wnba).toContain('Her expected impact going forward');
        expect(wnba).not.toMatch(/\bhis\b|\bhe has\b|bball-current-impact/);
        const nba = await render(both);
        expect(nba.match(/<tr id="impact-[a-z_]+" data-flag="bball-current-impact"/g)).toHaveLength(2);
        expect(nba).toContain('toward his box-score prior');
    });
    test("the column help is the league's entry: the WNBA board's names the WNBA, the NBA's the NBA", () => {
        expect(metricHelp('current', 'basketball', 'wnba')?.definition).toContain('WNBA player page');
        expect(metricHelp('current', 'basketball', 'nba')?.definition).toContain('NBA player page');
        expect(metricHelp('current', 'basketball', 'nba')?.definition).not.toContain('WNBA');
    });
    test('opening night: the caption says mostly prior', async () => {
        expect(await render({ seasonRows: CI.season, current: CI.opening })).toContain(' Early in the season the current rating is mostly its prior: few of this season’s possessions are in it yet.</caption>');
    });
    test("an unbuilt season (2026-27's today) says so; one side missing or failed says which", async () => {
        expect(await render({ seasonRows: [], current: [] }, undefined, 2027)).toContain('id="impact-empty">No 2026-27 impact numbers for Him yet.<');
        expect(await render({ seasonRows: CI.season, current: [] })).not.toContain('id="impact-current_impact"');
        expect(await render({ seasonRows: [], current: CI.latest })).not.toContain('id="impact-reml_rapm"');
        expect(await render({ seasonRows: CI.season, current: null })).toContain(' Current impact is temporarily unavailable.</caption>');
        expect(await render({ seasonRows: null, current: CI.latest })).toContain(' Season impact is temporarily unavailable.</caption>');
        expect(await render({ seasonRows: null, current: null })).toContain('id="impact-unavailable"');
        expect(await render({ seasonRows: [], current: null })).toContain('id="impact-unavailable"');
    });
});

describe('the page', () => {
    const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
    const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');
    async function page(on: boolean, impact = false) {
        const { default: Page } = await import('../src/pages/nba/players/[id].astro');
        return normalize(await container.renderToString(Page, { params: { id: String(PID) }, request: new Request(`https://gameonpaper.com/nba/players/${PID}?season=2026`), locals: locals(on, impact) as unknown as App.Locals }));
    }
    const impactSection = (html: string) => html.match(/<section id="impact"[\s\S]*?<\/section>/)?.[0];
    test("off: byte for byte the NBA byte-identity capture (main's page)", async () => {
        const snap = readFileSync(new URL('./nba/__byte_identity__/player.html', import.meta.url)).toString().replace(/\r\n/g, '\n');
        expect(await page(false)).toBe(snap);
        expect(reads.current).not.toHaveBeenCalled();
    });
    test('on: the two rows in the Impact table, its "On this page" link, no section of their own', async () => {
        const [off, on] = [await page(false), await page(true)];
        const link = '<a href="#impact" class="ms-2">Impact</a>';
        expect(on).toContain(link);
        expect(on).not.toMatch(/id="current-impact"|Season vs current/);
        const section = impactSection(on)!;
        expect(section).toContain('id="impact-reml_rapm"');
        expect(section).toContain('id="impact-current_impact"');
        expect(section).toContain(`Current impact as of ${fmtDate(NOW.as_of)}`);
        expect(on.replace(section, '').replace(link, '')).toBe(off.replace(/(<\/nav>)(\s*)/, '$1$2'));
    });
    test("on with 'bball-impact' on too: one Impact section, BB-G6's measures and the two rows", async () => {
        const section = impactSection(await page(true, true))!;
        expect(section.match(/<section id="impact"/g)).toHaveLength(1);
        for (const id of ['rapm', 'adj_rapm', 'reml_rapm', 'current_impact', 'war']) expect(section).toContain(`id="impact-${id}"`);
        expect(impactSection(await page(false, true))).not.toContain('id="impact-current_impact"');
    });
});
