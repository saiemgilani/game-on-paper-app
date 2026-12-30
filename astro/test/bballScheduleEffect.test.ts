// B1.3 ('bball-schedule-effect', ACC-2026-0331): the college team page's Schedule effect section, on real rows of the published
// ledger (fixtures/README.md, team-adjustment-ledger-college.json.gz): Duke (150) and South Carolina (2579) 2024-25, men and women,
// and Texas (251) men 2025-26 for the page, beside the real dashboard captures (mbb/dashboardFixtures.ts).
// The section only averages the producer's rows, so its figures are checked against the ledger's own adj_em.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { BbLedgerRow } from '../src/utils/bballScheduleEffect';
import { TEX, conferenceNames, conferences, coverage, leagueContext, scheduleTeams, seasonPlayers, texShots } from './mbb/dashboardFixtures';

type Row = BbLedgerRow & { season: number; team_id: string };
const FIX = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-adjustment-ledger-college.json.gz', import.meta.url))).toString()) as Record<'mbb' | 'wbb', Row[]>;
const DUKE = 150;
const SC = 2579;
const of = (lg: 'mbb' | 'wbb', id: number, season = 2025) => FIX[lg].filter((r) => r.team_id === String(id) && r.season === season);

const calls: [string, string, Record<string, string>][] = [];
const api = vi.hoisted(() => ({ mode: 'ok' as 'ok' | 'down' | 'busy' | 'not-served' | 'cut', strength: null as null | Record<string, number> }));
vi.mock('../src/resources/sdv', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    return {
        ...real,
        retrieveRowsFrom: async (source: { schema: 'mbb' | 'wbb' }, table: string, q: Record<string, string>) => {
            if (table !== 'team_adjustment_ledger') throw new Error(`unmocked read ${table}`);
            calls.push([source.schema, table, q]);
            if (api.mode === 'down') throw new Error('fetch failed');
            if (api.mode === 'busy') throw new real.SDVRequestError(504, table, 'Timed out');
            if (api.mode === 'not-served') throw new real.SDVRequestError(404, table, 'Not Found');
            const rows = FIX[source.schema].filter((r) => String(r.season) === q.season && r.team_id === q.team_id);
            return api.mode === 'cut' ? rows.slice(0, 20) : rows;
        },
    };
});
vi.mock('../src/resources/teamSeason', async (orig) => ({
    ...(await orig<typeof import('../src/resources/teamSeason')>()),
    retrieveTeamSeason: async () => ({ rates: [], strength: api.strength, games: [], gameRates: [] }),
}));
vi.mock('../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => seasonPlayers(2026),
    retrieveLeagueContextRows: async () => leagueContext(2026),
    retrieveTeamShots: async (_s: number, t: number) => (t === TEX ? texShots(2026) : []),
    retrieveConferenceRows: async () => ({ teams: conferences(2026), groups: conferenceNames(2026) }),
    retrieveScheduleTeamRows: async () => scheduleTeams(2026),
    retrieveCoverageRows: async () => coverage(),
}));

import Page from '../src/pages/mbb/team/[id].astro';
import TeamScheduleEffect from '../src/components/nba/TeamScheduleEffect.astro';
import { retrieveScheduleEffect } from '../src/resources/bballScheduleEffect';
import { prepareBasketballTeam } from '../src/routes/basketball/team';
import { BB_LEDGER_COLUMNS, bballScheduleEffect, effectSentence, fmtEm, publishedMismatch, type BbScheduleEffect } from '../src/utils/bballScheduleEffect';
import { FLAGS } from '../src/utils/features';

const ON = { 'bball-schedule-effect': true, 'bball-team-season': false };
const OFF = { 'bball-schedule-effect': false, 'bball-team-season': false };
function fakeAstro(path: string, id: number, flagOverrides: Record<string, boolean>) {
    const cache: unknown[] = [];
    return { astro: { params: { id: String(id) }, url: new URL(`https://gameonpaper.com${path}`), locals: { flagOverrides } as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers() } } as any, cache };
}
const ok = <T extends object>(r: T) => { if ('notFound' in r || 'unavailable' in r) throw new Error(JSON.stringify(r)); return r as Exclude<T, { notFound: true } | { unavailable: true }>; };
test.each([['mbb', DUKE], ['wbb', SC]] as const)('%s requires one dated venue per distinct game', (league, team) => {
    const rows = of(league, team);
    const first = rows.find(row => row.home_term !== 0)!;
    expect(bballScheduleEffect(rows)).not.toBeNull();
    for (const patch of [
        { game_id: Number(rows.find(row => row !== first)!.game_id) }, { opp_team_id: 0 },
        { date: '2025-02-29' }, { date: '' }, { neutral_site: true },
    ]) {
        expect(bballScheduleEffect(rows.map(row => row === first ? { ...row, ...patch } : row))).toBeNull();
    }
});

const effect = (lg: 'mbb' | 'wbb', id: number) => bballScheduleEffect(of(lg, id))!;

beforeAll(() => { vi.stubGlobal('fetch', () => { throw new Error('unmocked network read'); }); });
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => { api.mode = 'ok'; api.strength = null; calls.length = 0; });

describe('the split', () => {
    test.each([
        ['mbb', DUKE, 39, '+30.9', '+16.2', '-0.5', '+46.7'],
        ['mbb', SC, 32, '-2.3', '+18.4', '-0.6', '+15.5'],
        ['wbb', SC, 39, '+29.2', '+33.4', '-0.5', '+62.1'],
        ['wbb', DUKE, 37, '+22.4', '+28.1', '-0.1', '+50.3'],
    ] as const)("%s %i: raw, schedule and home court add up to the ledger's Adj. EM, exactly, and as printed to within rounding", (lg, id, n, raw, schedule, court, adjusted) => {
        const e = effect(lg, id);
        expect(e.games).toHaveLength(n);
        expect(e.adjusted).toBe(of(lg, id)[0].adj_em);
        expect(Math.abs(e.raw + e.schedule + e.court - e.adjusted)).toBeLessThan(1e-9);
        expect([fmtEm(e.raw), fmtEm(e.schedule), fmtEm(e.court), fmtEm(e.adjusted)]).toEqual([raw, schedule, court, adjusted]);
        // four figures rounded on their own: "to within rounding", as the note says
        expect(Math.abs(Number(raw) + Number(schedule) + Number(court) - Number(adjusted))).toBeLessThan(0.2);
    });
    test('each game: neutral before home, the court term taken out, in date order', () => {
        const e = effect('mbb', DUKE);
        const rows = of('mbb', DUKE);
        expect(rows.some((r) => r.neutral_site && r.is_home)).toBe(true); // a neutral game still names a home team
        for (const g of e.games) {
            const r = rows.find((x) => String(x.game_id) === g.gameId)!;
            expect(g.venue).toBe(r.neutral_site ? 'neutral' : r.is_home ? 'home' : 'away');
            expect(Math.sign(g.court)).toBe({ home: -1, away: 1, neutral: 0 }[g.venue]);
        }
        expect(e.games.map((g) => g.date)).toEqual(e.games.map((g) => g.date).toSorted());
    });
    test('rows that are not one whole team-season give nothing', () => {
        const rows = of('mbb', DUKE);
        expect(bballScheduleEffect([])).toBeNull();
        expect(bballScheduleEffect(rows.slice(1))).toBeNull(); // a cut read
        expect(bballScheduleEffect([{ ...rows[0], adj_em: rows[0].adj_em + 1 }, ...rows.slice(1)])).toBeNull(); // two versions
        expect(bballScheduleEffect([{ ...rows[0], opp_adj_em: rows[0].opp_adj_em + 1 }, ...rows.slice(1)])).toBeNull();
        expect(bballScheduleEffect([{ ...rows[0], opp_adj_em: null as any }, ...rows.slice(1)])).toBeNull();
    });
    test('the copy: better, worse, average; never "-0.0"', () => {
        expect(effectSentence('Duke Blue Devils', effect('mbb', DUKE))).toBe('Duke Blue Devils opponents were 16.2 points per 100 possessions better than average, so the schedule adds that much.');
        expect(effectSentence('A', { schedule: -3.04 })).toBe('A opponents were 3.0 points per 100 possessions worse than average, so the schedule takes off that much.');
        expect(effectSentence('A', { schedule: -0.04 })).toContain('were average overall');
        expect([fmtEm(-0.04), fmtEm(0), fmtEm(-0.06), fmtEm(null)]).toEqual(['+0.0', '+0.0', '-0.1', '—']);
    });
    test('a published Adj. EM is mentioned only when it differs by more than rounding', () => {
        const e = { adjusted: 46.6959 };
        expect([46.6959, 46.75, 46.8, null, undefined].map((p) => publishedMismatch(e, p))).toEqual([null, null, null, null, null]);
        expect(publishedMismatch(e, 47.2)).toBe(47.2);
    });
});

describe('the read', () => {
    test("one read: the team's rows by the ESPN id, only the panel's columns", async () => {
        const r = await retrieveScheduleEffect('wbb', 2025, SC) as BbScheduleEffect;
        expect(calls).toEqual([['wbb', 'team_adjustment_ledger', { season: '2025', team_id: '2579', select: BB_LEDGER_COLUMNS.join(','), order: 'date', limit: '60' }]]);
        expect(r.games).toHaveLength(39);
    });
    test("not served yet, or rows that do not add up: 'pending'; no rows: 'none'; another failure throws", async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        api.mode = 'not-served';
        expect(await retrieveScheduleEffect('mbb', 2025, DUKE)).toBe('pending');
        expect(log).toHaveBeenCalledWith(expect.stringContaining('mbb team_adjustment_ledger for season 2025 (HTTP 404)'));
        log.mockClear();
        api.mode = 'cut';
        expect(await retrieveScheduleEffect('mbb', 2025, DUKE)).toBe('pending');
        expect(log).toHaveBeenCalledTimes(1);
        log.mockRestore();
        api.mode = 'ok';
        expect(await retrieveScheduleEffect('mbb', 2024, DUKE)).toBe('none');
        api.mode = 'down';
        await expect(retrieveScheduleEffect('mbb', 2025, DUKE)).rejects.toThrow('fetch failed');
        // an outage or a timeout is a failure the section names, never "not loaded yet"
        api.mode = 'busy';
        await expect(retrieveScheduleEffect('mbb', 2025, DUKE)).rejects.toThrow();
    });
});

describe('the team page', () => {
    const prep = async (flags: Record<string, boolean>) => {
        const tt = fakeAstro(`/mbb/team/${TEX}?season=2026`, TEX, flags);
        return { t: ok(await prepareBasketballTeam(tt.astro, 'mbb')), cache: tt.cache };
    };
    test('a preview flag; off, no read and no key', async () => {
        expect(FLAGS['bball-schedule-effect']).toBe('preview');
        const { t } = await prep(OFF);
        expect('scheduleEffect' in t).toBe(false);
        expect(calls).toEqual([]);
    });
    test('on: the split, and the page caches as usual', async () => {
        const { t, cache } = await prep(ON);
        expect(t.scheduleEffect?.games).toHaveLength(of('mbb', TEX, 2026).length);
        expect(cache).not.toContain(false);
    });
    test('on, not served yet: no key, and the page is not cached', async () => {
        api.mode = 'not-served';
        const { t, cache } = await prep(ON);
        expect('scheduleEffect' in t).toBe(false);
        expect(cache.at(-1)).toBe(false);
    });
    test('on, a failed read: null, and the page is not cached', async () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        api.mode = 'down';
        const { t, cache } = await prep(ON);
        log.mockRestore();
        expect(t.scheduleEffect).toBeNull();
        expect(cache.at(-1)).toBe(false);
    });
});

describe('rendered', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const section = (props: Record<string, unknown>, league: 'mbb' | 'wbb' = 'mbb') => container.renderToString(TeamScheduleEffect, { props: { season: 2025, teamName: 'Duke Blue Devils', ...props } as any, locals: { league } as unknown as App.Locals });
    const page = async (flags: Record<string, boolean>) => {
        return container.renderToString(Page, { params: { id: String(TEX) }, request: new Request(`https://gameonpaper.com/mbb/team/${TEX}?season=2026`), locals: { flagOverrides: { mbb: true, ...flags } } as unknown as App.Locals });
    };
    const text = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const cells = (html: string, id: string) => [...html.split(`id="${id}"`)[1].split('</table>')[0].split('<tbody>')[1].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => text(c[1])));

    test('the page: the section and its link, on; neither, off', async () => {
        const on = await page(ON);
        expect(on).toContain('<a href="#schedule-effect" class="ms-2">Schedule effect</a>');
        expect(cells(on, 'schedule-effect-figures')).toEqual([['+9.1', '+16.9', '-0.5', '+25.5']]);
        const off = await page(OFF);
        expect(off).not.toContain('schedule-effect');
    });
    test('every game: a row each, linked, the opponent short on a phone, neutral marked, the parts beside what it moved', async () => {
        const html = await section({ data: effect('mbb', DUKE) });
        const rows = cells(html, 'schedule-effect-games');
        expect(rows).toHaveLength(39);
        expect(rows[0]).toEqual(['Nov 4', 'vs Maine Black BearsME', '+46.7', '-4.2', '-2.9', '+39.5', '-0.2']);
        expect(rows.some((r) => r[1].endsWith('(N)') && r[4] === '+0.0')).toBe(true);
        expect(html).toContain('href="/mbb/game/');
        expect(html).not.toMatch(/NaN|undefined|null/);
    });
    test('a published rating that differs is said; one that agrees is not', async () => {
        const data = effect('mbb', DUKE);
        expect(await section({ data, published: 44.1 })).toContain('The published Adj. EM is +44.1.');
        expect(await section({ data, published: data.adjusted + 0.0004 })).not.toContain('schedule-effect-mismatch');
    });
    test('a failed read says so', async () => {
        expect(await section({ data: null }, 'wbb')).toContain('The 2024-25 schedule effect is temporarily unavailable.');
        // the "?" still has its definition to open
        const html = await section({ data: null }, 'wbb');
        const popover = html.split(`id="${/popovertarget="([^"]+)"/.exec(html)![1]}"`)[1];
        expect(text(popover)).toContain('comes from who it played');
    });
});
