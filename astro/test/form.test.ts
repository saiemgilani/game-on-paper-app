// S1, the Form page (/year/<y>/form, /form and the /nfl twins, behind 'form'): the view in the URL, the order, the units
// and the noise rule, the reads, the loader, the template and the gate, on real Data API rows:
// fixtures/rolling-windows-2025.json.gz holds the page's own reads (see fixtures/README.md). Expected orders are sorted
// here from the raw rows, apart from the code under test.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn } from './helpers/columnPicker';
import type { FormLeague, FormRow, FormState } from '../src/utils/form';
import { withoutRoot } from './helpers/astroRoot';

const reads = vi.fn();
// the weeks between a season's kickoff and its metrics' release (METRIC_YEAR a year behind), when the year pages redirect
const released = vi.hoisted(() => ({ year: undefined as number | undefined }));
vi.mock('../src/utils/constants', async (orig) => {
    const real = await orig<typeof import('../src/utils/constants')>();
    return Object.defineProperty({ ...real }, 'METRIC_YEAR', { enumerable: true, get: () => released.year ?? real.METRIC_YEAR });
});
// no live Data API (helpers/networkGuard.ts): every read the mock below leaves gets an empty answer
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => reads(...a) }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

const { PLAY_SD, SUCCESS_SD, activeByDefault, activeDays, activeRows, deltaArrow, deltaClass, formHref, formRows, formSearch, formatDelta, formatValue, isFormPath, parseFormState } = await import('../src/utils/form');
const { FORM_COLUMNS, retrieveFormRows, ttlOf } = await import('../src/resources/form');
const { FORM_CACHE, prepareForm, prepareFormIndex } = await import('../src/routes/form');
const { CACHE_KEY_PARAMS } = await import('../src/utils/cacheKey');
const { METRIC_YEAR } = await import('../src/utils/constants');
const { default: Header } = await import('../src/components/Header.astro');
const { FLAGS } = await import('../src/utils/features');
const { onRequest } = await import('../src/middleware');
const { PREVIEW_COOKIE, mintPreviewCookie } = await import('../src/utils/preview');
const { GET: sitemap } = await import('../src/pages/sitemap.xml');

type Raw = Omit<FormRow, 'team' | 'team_id'> & { team_id: string | number };
type Read = 'dropback_100_epa' | 'carry_50_success_rate' | 'play_150_epa';
const FX: Record<FormLeague, Record<Read, Raw[]> & { teams: { team_id: string | number; pos_team: string }[] }> =
    JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/rolling-windows-2025.json.gz', import.meta.url))).toString());
const BOTH = ['cfb', 'nfl'] as const;

/** the day after college's title game, while the capture's season was still being played, and a day long after it */
const IN_SEASON = Date.UTC(2026, 0, 20);
const OFFSEASON = Date.UTC(2026, 5, 1);
const DAY = 86_400_000;
const idle = (r: Raw | FormRow) => Date.parse(r.as_of_date) - Date.parse(r.last_event_date);

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(OFFSEASON); serve(); });
afterEach(() => { released.year = undefined; vi.useRealTimers(); vi.restoreAllMocks(); });

function serve() {
    reads.mockReset();
    reads.mockImplementation(async (src: { schema: FormLeague }, table: string, q: Record<string, string>) => (table === 'team_summaries'
        ? FX[src.schema].teams
        : FX[src.schema][`${q.window_unit}_${q.window_n}_${q.metric}` as Read] ?? []));
}
const q = (s: string) => new URLSearchParams(s);
const DEFAULT: FormState = { unit: 'dropback', metric: 'epa', windowN: 100, basis: 'prev', view: 'hottest', active: null };
/** the raw rows whose team the season's team table lists: every NFL row, the FBS rows of college */
const listed = (lg: FormLeague, read: Read) => {
    const ids = new Set(FX[lg].teams.map((t) => String(t.team_id)));
    return FX[lg][read].filter((r) => ids.has(String(r.team_id)));
};
const rowsOf = (lg: FormLeague, unit: FormState['unit'], metric: FormState['metric'], windowN: number) => retrieveFormRows(lg, 2025, { unit, metric, windowN });

describe('the view in the URL', () => {
    test('defaults, own keys only, and a window the unit has', () => {
        expect(parseFormState(q(''))).toEqual(DEFAULT);
        expect(parseFormState(q('unit=toString&metric=constructor&view=__proto__&window=x-y&active=yes'))).toEqual(DEFAULT);
        expect(parseFormState(q('metric=epa_per_play')).metric).toBe('epa'); // not a name the producer has
        expect(parseFormState(q('unit=target&window=100-prev')).windowN).toBe(30);
        expect(parseFormState(q('unit=play')).windowN).toBe(150);
        expect(parseFormState(q('unit=carry&window=50-career&view=improved&active=0&metric=success_rate')))
            .toEqual({ unit: 'carry', metric: 'success_rate', windowN: 50, basis: 'career', view: 'improved', active: false });
    });
    test('formHref round-trips, under the league, and every parameter it writes reaches the cache key', () => {
        const s: FormState = { unit: 'dropback', metric: 'success_rate', windowN: 300, basis: 'season', view: 'coldest', active: true };
        const url = new URL(formHref('nfl', 2025, s), 'https://gameonpaper.com');
        expect(url.pathname).toBe('/nfl/year/2025/form');
        expect(parseFormState(url.searchParams)).toEqual(s);
        expect(formHref('cfb', 2025, DEFAULT)).toBe('/year/2025/form?unit=dropback&metric=epa&window=100-prev&view=hottest');
        // a parameter missing there is dropped before the page runs, which would then show the default view (utils/cacheKey.ts)
        for (const k of url.searchParams.keys()) expect(CACHE_KEY_PARAMS.has(k), k).toBe(true);
    });
});

describe('the view a redirect keeps', () => {
    test("formSearch: the page's own parameters as its selects write them, nothing else, and nothing for the default view", () => {
        expect(formSearch(q('view=improved'))).toBe('?unit=dropback&metric=epa&window=100-prev&view=improved');
        const all = '?unit=carry&metric=success_rate&window=50-career&view=coldest&active=0';
        expect(formSearch(q(`${all.slice(1)}&utm_source=x&sort=cur`))).toBe(all);
        for (const s of ['', 'utm_source=x', 'view=bogus&unit=toString&active=2', 'view=hottest']) expect(formSearch(q(s)), s).toBe('');
    });
});

describe('the order', () => {
    test.each(BOTH)('%s hottest and coldest: by the last window, 25 rows, places from 1', async (lg) => {
        const rows = await rowsOf(lg, 'dropback', 'epa', 100);
        const raw = listed(lg, 'dropback_100_epa').filter((r) => r.prev !== null).toSorted((a, b) => b.cur! - a.cur!);
        const hot = formRows(rows, 'hottest', 'prev');
        expect(hot.top.map((e) => e.r.entity_id)).toEqual(raw.slice(0, 25).map((r) => r.entity_id));
        expect(hot.top.map((e) => e.pos)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
        expect(hot.bottom).toEqual([]);
        expect(formRows(rows, 'coldest', 'prev').top.map((e) => e.r.entity_id)).toEqual(raw.toReversed().slice(0, 25).map((r) => r.entity_id));
    });
    test.each(BOTH)('%s hottest and coldest list only players with a value to compare with, on every basis, and number those', async (lg) => {
        for (const [unit, metric, n] of [['dropback', 'epa', 100], ['carry', 'success_rate', 50]] as const) {
            const rows = await rowsOf(lg, unit, metric, n);
            for (const [basis, column] of [['prev', 'prev'], ['season', 'season_start'], ['career', 'career_baseline']] as const) for (const view of ['hottest', 'coldest'] as const) {
                const at = `${unit} ${basis} ${view}`;
                const kept = listed(lg, `${unit}_${n}_${metric}` as Read).filter((r) => r[column] !== null);
                const { top } = formRows(rows, view, basis);
                expect(top.filter((e) => e.r[column] === null).map((e) => e.r.entity_name), at).toEqual([]);
                const order = kept.toSorted((a, b) => (view === 'hottest' ? b.cur! - a.cur! : a.cur! - b.cur!) || a.entity_name.localeCompare(b.entity_name));
                expect(top.map((e) => e.r.entity_id), at).toEqual(order.slice(0, 25).map((r) => String(r.entity_id)));
                for (const e of top) expect(Math.floor(e.pos), at).toBe(kept.filter((r) => (view === 'hottest' ? r.cur! > e.r.cur! : r.cur! < e.r.cur!)).length + 1);
            }
        }
    });
    test("offenses go by the same rule; a season with nothing before it lists nobody", async () => {
        // every 2025 offense has the plays, so the missing ones are blanked: the first three here, then all of them
        const rows = (await rowsOf('nfl', 'play', 'epa', 150)).map((r, i) => (i < 3 ? { ...r, season_start: null, delta_season: null } : r));
        const { top } = formRows(rows.slice(0, 20), 'hottest', 'season');
        expect(top.map((e) => e.r.entity_id).sort()).toEqual(rows.slice(3, 20).map((r) => r.entity_id).sort());
        const first = rows.map((r) => ({ ...r, season_start: null, delta_season: null }));
        for (const view of ['hottest', 'improved', 'coldest'] as const) expect(formRows(first, view, 'season'), view).toEqual({ top: [], bottom: [] });
    });
    test.each(BOTH)('%s improved: ten rises, then ten drops with the worst last, on the chosen basis', async (lg) => {
        const rows = await rowsOf(lg, 'dropback', 'epa', 100);
        for (const [basis, key] of [['prev', 'delta_prev'], ['season', 'delta_season'], ['career', 'delta_career']] as const) {
            const raw = listed(lg, 'dropback_100_epa').filter((r) => r[key] !== null).toSorted((a, b) => b[key]! - a[key]!);
            const { top, bottom } = formRows(rows, 'improved', basis);
            expect(top.map((e) => e.r.entity_id), basis).toEqual(raw.slice(0, 10).map((r) => r.entity_id));
            expect(bottom.map((e) => e.r.entity_id), basis).toEqual(raw.slice(-10).map((r) => r.entity_id));
            expect(bottom.at(-1)!.pos, basis).toBe(raw.length);
        }
        // the producer's own rank of the same change (in college it counts FCS players too)
        const ranks = formRows(rows, 'improved', 'prev').top.map((e) => e.r.delta_prev_rank!);
        expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
        if (lg === 'nfl') expect(ranks).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });
    test('improved never calls a drop a rise', async () => {
        const falling = (await rowsOf('nfl', 'dropback', 'epa', 100)).filter((r) => r.delta_prev !== null && r.delta_prev < 0).slice(0, 4);
        expect(falling).toHaveLength(4);
        expect(formRows(falling, 'improved', 'prev').top).toEqual([]);
        expect(formRows(falling, 'improved', 'prev').bottom).toHaveLength(4);
    });
    test('a short mixed list: rises above the divider, drops below it, an unchanged row in neither', async () => {
        const rows = (await rowsOf('nfl', 'dropback', 'epa', 100)).slice(0, 5).map((r, i) => ({ ...r, delta_prev: [0.3, 0.1, 0, -0.1, -0.3][i] }));
        const { top, bottom } = formRows(rows, 'improved', 'prev');
        expect(top.map((e) => e.r.delta_prev)).toEqual([0.3, 0.1]);
        expect(bottom.map((e) => e.r.delta_prev)).toEqual([-0.1, -0.3]);
    });
    test('a tie shares its first place, as T-n: success over 50 carries takes few values', async () => {
        const { top } = formRows(await rowsOf('nfl', 'carry', 'success_rate', 50), 'hottest', 'prev');
        const values = listed('nfl', 'carry_50_success_rate').filter((r) => r.prev !== null).map((r) => r.cur!);
        expect(top.some((e) => !Number.isInteger(e.pos))).toBe(true);
        for (const e of top) {
            const same = values.filter((v) => v === e.r.cur).length;
            expect(e.pos, e.r.entity_name).toBe(values.filter((v) => v > e.r.cur!).length + 1 + (same > 1 ? 0.5 : 0));
        }
    });
    test("14 days, and 35 in each league's own postseason", () => {
        const days = (d: string) => [activeDays('cfb', d), activeDays('nfl', d)];
        for (const d of ['2025-08-30', '2025-11-29']) expect(days(d), d).toEqual([14, 14]);
        for (const d of ['2025-12-06', '2025-12-27']) expect(days(d), d).toEqual([35, 14]);
        for (const d of ['2026-01-04', '2026-01-19', '2026-01-25']) expect(days(d), d).toEqual([35, 35]);
        expect(days('2026-02-08')).toEqual([14, 35]);
    });
    test.each([['cfb', 35, null], ['nfl', 35, null], ['nfl', 14, '2025-12-28']] as const)('%s: activeRows and the default both go by %i days (newest play %s)', async (lg, days, asOf) => {
        const rows = (await rowsOf(lg, 'dropback', 'epa', 100)).map((r) => (asOf ? { ...r, as_of_date: asOf } : r));
        const kept = activeRows(lg, rows);
        expect(kept.length).toBeGreaterThan(0);
        expect(kept.every((r) => idle(r) <= days * DAY)).toBe(true);
        expect(rows.filter((r) => !kept.includes(r)).every((r) => idle(r) > days * DAY)).toBe(true);
        expect(rows.some((r) => idle(r) > 14 * DAY && idle(r) <= 35 * DAY)).toBe(true); // the rows the two lengths disagree on
        expect(activeRows(lg, [{ ...kept[0], last_event_date: 'soon' }])).toEqual([]);
        const newest = Date.parse(rows[0].as_of_date);
        expect([0, days, days + 1].map((n) => activeByDefault(lg, rows, newest + n * DAY))).toEqual([true, true, false]);
        expect(activeByDefault(lg, [], newest)).toBe(false);
    });
    test('the NFL around the Super Bowl: the page opens on those who played lately, and that is the league, not four teams', async () => {
        const plays = await rowsOf('nfl', 'play', 'epa', 150);
        const passers = await rowsOf('nfl', 'dropback', 'epa', 100);
        // two days after it: every offense but Tampa Bay's, whose season ended on Saturday, January 3 (36 days)
        expect(plays[0].as_of_date).toBe('2026-02-08');
        expect(activeByDefault('nfl', plays, Date.UTC(2026, 1, 10))).toBe(true);
        const kept = activeRows('nfl', plays);
        expect(plays.filter((r) => !kept.includes(r)).map((r) => [r.entity_name, r.last_event_date])).toEqual([['Tampa Bay Buccaneers', '2026-01-03']]);
        expect(kept).toHaveLength(31);
        expect(plays.filter((r) => idle(r) <= 14 * DAY)).toHaveLength(4); // what 14 days left
        expect(passers.filter((r) => idle(r) <= 14 * DAY)).toHaveLength(4);
        expect(activeRows('nfl', passers)).toHaveLength(listed('nfl', 'dropback_100_epa').filter((r) => idle(r) <= 35 * DAY).length);
        expect(activeRows('nfl', passers)).toHaveLength(39); // of 70
        // Super Bowl Sunday, before that game loads: the newest play is the conference championships', January 25
        const before = plays.map((r) => ({ ...r, as_of_date: '2026-01-25', last_event_date: r.last_event_date > '2026-01-25' ? '2026-01-25' : r.last_event_date }));
        expect(activeByDefault('nfl', before, Date.UTC(2026, 1, 8, 23))).toBe(true);
        expect(activeRows('nfl', before)).toHaveLength(32);
    });
    test('a team waiting on its bowl stays listed: last game December 6, plays through December 27', async () => {
        // the five FBS teams that played on 2025-12-06 and next after the 27th (cfb.schedule): Georgia, Duke, Ohio State, Indiana, Texas Tech
        const waiting = ['61', '150', '194', '84', '2641'];
        const rows = (await rowsOf('cfb', 'play', 'epa', 150))
            .filter((r) => waiting.includes(r.entity_id) || r.last_event_date <= '2025-12-27')
            .map((r) => ({ ...r, as_of_date: '2025-12-27', ...(waiting.includes(r.entity_id) ? { last_event_date: '2025-12-06' } : {}) }));
        const kept = activeRows('cfb', rows).map((r) => r.entity_id);
        expect(kept).toEqual(expect.arrayContaining(waiting));
        expect(rows.filter((r) => !kept.includes(r.entity_id)).map((r) => r.last_event_date)).toEqual(['2025-11-18']); // 39 days
    });
});

describe('the labels', () => {
    test('values and changes carry their units', () => {
        expect(formatValue('epa', 0.1249)).toBe('0.12');
        expect(formatValue('success_rate', 0.52)).toBe('52.0%');
        expect(formatValue('epa', null)).toBe('—');
        expect(formatDelta('epa', 0.1234)).toBe('+0.12 EPA');
        expect(formatDelta('epa', -0.05)).toBe('-0.05 EPA');
        expect(formatDelta('success_rate', 0.031)).toBe('+3.1 pp');
        expect(formatDelta('success_rate', -0.2)).toBe('-20.0 pp');
        expect(formatDelta('success_rate', null)).toBe('—');
        expect([0.1, -0.1, 0, null].map(deltaArrow)).toEqual(['▲', '▼', '', '']);
    });
    test('gray within one standard error of a two-window difference, else green up and purple down', () => {
        // college dropbacks: 1.68 * sqrt(2 / 100) = 0.2376; the NFL's: 1.60 * sqrt(2 / 100) = 0.2263
        expect(deltaClass('epa', 0.23, 100, 'dropback', 'cfb')).toBe('text-muted');
        expect(deltaClass('epa', 0.23, 100, 'dropback', 'nfl')).toBe('hulk-text-green');
        expect(deltaClass('epa', -0.24, 100, 'dropback', 'cfb')).toBe('hulk-text-purple');
        // a longer window needs a smaller change: 1.68 * sqrt(2 / 300) = 0.137
        expect(deltaClass('epa', 0.15, 300, 'dropback', 'cfb')).toBe('hulk-text-green');
        // success over 50 carries: 0.5 * sqrt(2 / 50) = 0.1
        expect(deltaClass('success_rate', 0.09, 50, 'carry', 'nfl')).toBe('text-muted');
        expect(deltaClass('success_rate', 0.11, 50, 'carry', 'nfl')).toBe('hulk-text-green');
        expect(deltaClass('epa', null, 100, 'dropback', 'cfb')).toBe('text-muted');
    });
    test('every noise constant, as measured on the 2025 play-by-play', () => {
        const measured = {
            cfb: { dropback: 1.68, carry: 1.18, target: 1.51, play: 1.46 },
            nfl: { dropback: 1.60, carry: 1.00, target: 1.56, play: 1.39 },
        };
        expect(PLAY_SD).toEqual(measured);
        expect(SUCCESS_SD).toBe(0.5);
        for (const lg of BOTH) for (const [unit, sd] of Object.entries(measured[lg]) as [FormState['unit'], number][]) {
            const cutoff = sd * Math.sqrt(2 / 50);
            expect(deltaClass('epa', cutoff - 0.001, 50, unit, lg), `${lg} ${unit}`).toBe('text-muted');
            expect(deltaClass('epa', cutoff + 0.001, 50, unit, lg), `${lg} ${unit}`).toBe('hulk-text-green');
        }
    });
});

describe('the reads', () => {
    test('one window of full rows, and the team list the Usage board reads; strict and timed', async () => {
        await rowsOf('nfl', 'dropback', 'epa', 100);
        const by = Object.fromEntries(reads.mock.calls.map((c) => [c[1], c]));
        expect(Object.keys(by).sort()).toEqual(['rolling_windows', 'team_summaries']);
        expect(by.rolling_windows[2]).toEqual({ season: '2025', metric: 'epa', window_unit: 'dropback', window_n: '100', entity_type: 'player', qualified: 'true', select: FORM_COLUMNS, limit: '5000' });
        expect(by.team_summaries[2]).toEqual({ season: '2025', select: 'team_id,pos_team', limit: '400' });
        for (const c of reads.mock.calls) expect([c[0].schema, c[4], c[5]]).toEqual(['nfl', true, 8000]);
        reads.mockClear();
        await rowsOf('cfb', 'play', 'epa', 150);
        expect(reads.mock.calls[0][2]).toMatchObject({ window_unit: 'play', entity_type: 'team' });
    });
    test('college is FBS only; team_id is a string in both leagues, though one table holds a number', async () => {
        expect([typeof FX.cfb.dropback_100_epa[0].team_id, typeof FX.nfl.dropback_100_epa[0].team_id]).toEqual(['number', 'string']);
        for (const lg of BOTH) {
            const rows = await rowsOf(lg, 'play', 'epa', 150);
            expect(rows).toHaveLength(FX[lg].teams.length);
            expect(rows.every((r) => typeof r.team_id === 'string' && r.team !== '')).toBe(true);
        }
        expect(FX.cfb.play_150_epa.length).toBeGreaterThan(FX.cfb.teams.length);
        expect((await rowsOf('cfb', 'play', 'epa', 150)).find((r) => r.entity_id === '238')!.team).toBe('Vanderbilt');
    });
    test('a read at its limit is a cut one, whatever the API says; rows without a team list are an outage', async () => {
        const full = Array.from({ length: 5000 }, () => FX.nfl.dropback_100_epa[0]);
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.nfl.teams : full));
        await expect(rowsOf('nfl', 'dropback', 'epa', 100)).rejects.toThrow('5000-row limit');
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? [] : FX.nfl.dropback_100_epa));
        await expect(rowsOf('nfl', 'dropback', 'epa', 100)).rejects.toThrow('no nfl teams for 2025');
        // both empty is an outage too; no windows under a real team list is a season without rows
        reads.mockImplementation(async () => []);
        await expect(rowsOf('nfl', 'dropback', 'epa', 100)).rejects.toThrow('no nfl teams for 2025');
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.nfl.teams : []));
        expect(await rowsOf('nfl', 'dropback', 'epa', 100)).toEqual([]);
    });
    test('KV keeps an empty answer of either table for a minute, rows for hours', async () => {
        await rowsOf('nfl', 'dropback', 'epa', 100);
        const ttl = Object.fromEntries(reads.mock.calls.map((c) => [c[1], [c[3]({ data: [{}] }), c[3]({ data: [] }), c[3]({})]]));
        expect(ttl).toEqual({ rolling_windows: [10_800, 60, 60], team_summaries: [259_200, 60, 60] });
        expect(ttlOf(5)({ data: [{}] })).toBe(5);
    });
});

function fakeAstro(path: string, year?: string) {
    const cache: unknown[] = [];
    const headers = new Headers();
    return {
        astro: { params: year === undefined ? {} : { year }, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers, status: 200 } } as any,
        cache, headers,
    };
}

describe('the loader', () => {
    test('a malformed or unserved year is a 404, and nothing is read', async () => {
        for (const [y, lg] of [['20x5', 'cfb'], ['1999', 'cfb'], ['2003', 'cfb'], ['2001', 'nfl'], ['2099', 'nfl'], ['', 'cfb']] as const) {
            expect(await prepareForm(fakeAstro(`/year/${y}/form`, y).astro, lg), y).toEqual({ notFound: true });
        }
        expect(reads).not.toHaveBeenCalled();
    });
    test('the rows, the view and the hold; who is shown follows the season, then the URL', async () => {
        const { astro, cache } = fakeAstro('/nfl/year/2025/form?view=coldest', '2025');
        const r = await prepareForm(astro, 'nfl') as any;
        expect(r).toMatchObject({ league: 'nfl', season: 2025, state: { ...DEFAULT, view: 'coldest' }, activeOnly: false });
        expect(r.rows).toHaveLength(FX.nfl.dropback_100_epa.length);
        expect(astro.locals.league).toBe('nfl');
        expect(cache).toEqual([FORM_CACHE]);
        vi.setSystemTime(IN_SEASON);
        expect(await prepareForm(fakeAstro('/year/2025/form', '2025').astro, 'cfb')).toMatchObject({ activeOnly: true });
        expect(await prepareForm(fakeAstro('/year/2025/form?active=0', '2025').astro, 'cfb')).toMatchObject({ activeOnly: false });
    });
    test('an answer without rows is a 200 nobody keeps', async () => {
        const { astro, cache, headers } = fakeAstro('/year/2025/form?unit=target', '2025'); // not in the capture
        expect(await prepareForm(astro, 'cfb')).toMatchObject({ rows: [], activeOnly: false });
        expect(cache).toEqual([false]);
        expect([astro.response.status, headers.get('Cache-Control')]).toEqual([200, 'no-store']);
    });
    test('a failed read: no rows, a 503, uncacheable', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        const { astro, cache, headers } = fakeAstro('/year/2025/form', '2025');
        expect(await prepareForm(astro, 'cfb')).toMatchObject({ rows: null, activeOnly: false });
        expect(cache).toEqual([false]);
        expect([astro.response.status, headers.get('Cache-Control'), headers.get('Retry-After')]).toEqual([503, 'no-store', '60']);
    });
    test('/form goes to the season the boards open on', () => {
        expect(prepareFormIndex(fakeAstro('/form').astro, 'cfb')).toEqual({ redirect: `/year/${METRIC_YEAR}/form` });
        expect(prepareFormIndex(fakeAstro('/nfl/form').astro, 'nfl')).toEqual({ redirect: `/nfl/year/${METRIC_YEAR}/form` });
    });
    test.each(BOTH)("%s redirects keep the view, the /preview surface and an admin's overrides, and drop any other parameter", async (lg) => {
        const p = lg === 'nfl' ? '/nfl' : '';
        const FILES = {
            cfb: [() => import('../src/pages/form.astro'), () => import('../src/pages/year/[year]/form.astro')],
            nfl: [() => import('../src/pages/nfl/form.astro'), () => import('../src/pages/nfl/year/[year]/form.astro')],
        }[lg];
        const go = async (file: number, path: string) => {
            const res = await container.renderToResponse((await FILES[file]()).default, { params: file ? { year: '2026' } : {}, request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true } as any });
            expect(res.status, path).toBe(302);
            return res.headers.get('Location');
        };
        const over = 'admin_view=preview&flags=form%3Aon';
        released.year = 2025; // 2026 has kicked off, its metrics are not out
        expect(await go(0, `${p}/form`)).toBe(`${p}/year/2025/form`);
        expect(await go(0, `/preview${p}/form`)).toBe(`/preview${p}/year/2025/form`);
        expect(await go(0, `${p}/form?flags=form:on&admin_view=preview`)).toBe(`${p}/year/2025/form?${over}`);
        const improved = 'unit=dropback&metric=epa&window=100-prev&view=improved';
        expect(await go(0, `${p}/form?view=improved&utm_source=x`)).toBe(`${p}/year/2025/form?${improved}`);
        expect(await go(0, `/preview${p}/form?view=improved&${over}`)).toBe(`/preview${p}/year/2025/form?${improved}&${over}`);
        expect(await go(0, `${p}/form?utm_source=x`)).toBe(`${p}/year/2025/form`);
        expect(await go(1, `${p}/year/2026/form?view=improved&x=1`)).toBe(`${p}/year/2025/form?${improved}`);
        expect(await go(1, `/preview${p}/year/2026/form?view=improved&${over}`)).toBe(`/preview${p}/year/2025/form?${improved}&${over}`);
        // behind the middleware's rewrite the page's own URL has lost /preview: only originPathname still says it
        const rewritten = (path: string, year?: string) => { const { astro } = fakeAstro(path, year); astro.originPathname = `/preview${path}`; return astro; };
        expect(prepareFormIndex(rewritten(`${p}/form`), lg)).toEqual({ redirect: `/preview${p}/year/2025/form` });
        expect(await prepareForm(rewritten(`${p}/year/2026/form`, '2026'), lg)).toEqual({ redirect: `/preview${p}/year/2025/form` });
        expect(reads).not.toHaveBeenCalled();
    }, 60_000);
});

describe('the page', { timeout: 60_000 }, () => {
    const PAGES = { cfb: () => import('../src/pages/year/[year]/form.astro'), nfl: () => import('../src/pages/nfl/year/[year]/form.astro') };
    const render = async (lg: FormLeague, query = '', locals: Record<string, unknown> = {}) => {
        const { default: Page } = await PAGES[lg]();
        const path = `${lg === 'nfl' ? '/nfl' : ''}/year/2025/form${query}`;
        return withoutRoot(await container.renderToString(Page, { params: { year: '2025' }, request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true, ...locals } as any }));
    };
    const bodyRows = (html: string) => html.split('<tbody>')[1].split('</tbody>')[0].split('<tr').slice(1);
    const text = (cell: string) => cell.replace(/<script[\s\S]*?<\/script>|<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const cells = (row: string) => row.split('<td').slice(1).map((c) => text(`<td${c}`));
    const head = (html: string) => html.split('<thead>')[1].split('</thead>')[0];
    /** an option's value as the browser reads it */
    const options = (html: string) => [...html.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1].replace(/&(amp|#38);/g, '&'));

    test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
        await checkEveryColumn(await render('nfl'), 'https://gameonpaper.com/nfl/year/2025/form', { locked: ['Change'] });
        await checkEveryColumn(await render('cfb', '?unit=play'), 'https://gameonpaper.com/year/2025/form?unit=play', { locked: ['Change'] });
    });

    test('the NFL, hottest: the row, its links and logos, and six selects', async () => {
        const html = await render('nfl');
        const rows = bodyRows(html);
        const best = listed('nfl', 'dropback_100_epa').toSorted((a, b) => b.cur! - a.cur!);
        expect(rows).toHaveLength(25);
        // Malik Willis has the best last 100 but no full window of earlier dropbacks to compare it with, so no row
        expect(best[0]).toMatchObject({ entity_name: 'Malik Willis', prev: null });
        expect(html).not.toContain(`data-entity="${best[0].entity_id}"`);
        expect(cells(rows[0])).toEqual(['1', 'Joe Burrow', 'CIN', '0.30', '0.16', '▲ +0.13 EPA', String(best[1].delta_prev_rank)]);
        expect(rows[0]).toContain('href="/nfl/year/2025/team/4"');
        expect(rows[0]).toContain('href="/nfl/players/3915511');
        expect(html).toContain('teamlogos/nfl/500/cin.png');
        expect(rows[0]).toContain('aria-label="CIN"');
        expect(rows[0]).toContain('<picture class="team-logo-4">');
        expect(rows[0]).toMatch(/<img [^>]+ alt(?:="")?>/);
        const logos = html.match(/<picture class="team-logo-[^>]+><source [^>]+><img [^>]+>/g) ?? [];
        expect(logos.length).toBeGreaterThan(10);
        expect(logos.slice(0, 10).every(tag => !tag.includes('loading="lazy"'))).toBe(true);
        expect(logos.slice(10).every(tag => tag.includes('loading="lazy"'))).toBe(true);
        expect(rows[0]).toMatch(/<source media="\(prefers-color-scheme: dark\)" [^>]+teamlogos\/nfl\/500-dark\/cin.png/);
        expect(html).not.toContain('img.team-logo-4 {');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html.match(/<select/g)).toHaveLength(6);
        expect(options(html)).toContain('/nfl/year/2025/form?unit=dropback&metric=epa&window=100-prev&view=improved');
        expect(html).toContain('NFL players with two full windows of 100 dropbacks. Through February 8, 2026. A window can reach back into earlier seasons.');
        const main = text(html.split('data-flag="form"')[1].split('</table>')[0]);
        for (const bad of ['NaN', 'undefined', 'null']) expect(main, bad).not.toContain(bad);
    });
    test.each(BOTH)('%s: every row has a value to compare with, and the intro says how many plays that takes', async (lg) => {
        for (const [basis, needs] of [['prev', 'two full windows of 50 carries'], ['season', 'a full window of 50 carries before the season'], ['career', 'two full windows of 50 carries']] as const) for (const view of ['hottest', 'coldest']) {
            const html = await render(lg, `?unit=carry&metric=success_rate&window=50-${basis}&view=${view}`);
            expect(bodyRows(html), basis).toHaveLength(25);
            expect(bodyRows(html).flatMap(cells), `${basis} ${view}`).not.toContain('—');
            expect(html, basis).toContain(`players with ${needs}. Through `);
        }
    });
    test('one h1, and a head as wide as every row', async () => {
        for (const query of ['', '?view=improved', '?unit=play&window=150-prev', '?unit=play&window=150-career&view=improved']) {
            const html = await render('cfb', query);
            expect(html.match(/<h1/g), query).toHaveLength(1);
            const heads = head(html).match(/<th[ >]/g)!.length;
            for (const r of bodyRows(html)) {
                if (r.includes('form-drops-divider')) expect(r, query).toContain(`colspan="${heads}"`);
                else expect(cells(r), query).toHaveLength(heads);
            }
        }
    });
    test('college, improved: ten rises, the divider, ten drops; the change is in EPA', async () => {
        const rows = bodyRows(await render('cfb', '?view=improved'));
        expect(rows).toHaveLength(21);
        expect(text(`<tr${rows[10]}`)).toBe('Biggest Drops');
        const raw = listed('cfb', 'dropback_100_epa').filter((r) => r.delta_prev !== null).toSorted((a, b) => b.delta_prev! - a.delta_prev!);
        expect(rows[0]).toContain(`data-entity="${raw[0].entity_id}"`);
        expect(rows[20]).toContain(`data-entity="${raw.at(-1)!.entity_id}"`);
        expect(cells(rows[20])[0]).toBe(String(raw.length));
        for (const [i, r] of rows.entries()) if (i !== 10) expect(cells(r).at(-1)).toMatch(i < 10 ? /^▲ \+\d\.\d\d EPA$/ : /^▼ -\d\.\d\d EPA$/);
    });
    test('success rate: percents, points, T-n places, and a head that names what it compares with', async () => {
        const html = await render('nfl', '?unit=carry&metric=success_rate&window=50-season');
        const rows = bodyRows(html);
        expect(cells(rows[0])[3]).toBe('76.0%');
        expect(rows.map((r) => cells(r)[0]).some((c) => /^T-\d+$/.test(c))).toBe(true);
        expect(rows.map((r) => cells(r)[5]).some((c) => /^[▲▼] [+-]\d+\.\d pp$/.test(c))).toBe(true);
        expect(text(head(html).replaceAll('</th>', ' </th>'))).toBe('Rk Player Team Last 50 Entering Season Change');
    });
    test('offenses: the NFL name, its abbreviation on phones; college by school, Georgia in lower case', async () => {
        expect(bodyRows(await render('nfl', '?unit=play'))[0]).toMatch(/<span class="d-md-none">BAL<\/span><span class="d-none d-md-inline">Baltimore Ravens<\/span>/);
        const cfb = (await render('cfb', '?unit=play')).split('<tbody>')[1];
        expect(cfb).toContain('<strong>Vanderbilt</strong>');
        expect(cfb).not.toContain('Commodores');
        const uga = FX.cfb.play_150_epa.find((r) => r.entity_id === '61')!;
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.cfb.teams : [uga]));
        expect(await render('cfb', '?unit=play')).toContain('<strong>georgia</strong>');
    });
    test('who is shown: an idle high performer is on Everyone, not among those who played lately; the label says how lately', async () => {
        const star = listed('cfb', 'dropback_100_epa').toSorted((a, b) => b.cur! - a.cur!)[0];
        expect(idle(star)).toBeGreaterThan(35 * DAY);
        expect(await render('cfb')).toContain(`data-entity="${star.entity_id}"`); // the season is over: everyone
        const active = await render('cfb', '?active=1');
        expect(active).not.toContain(`data-entity="${star.entity_id}"`);
        expect(bodyRows(active)).toHaveLength(listed('cfb', 'dropback_100_epa').filter((r) => r.prev !== null && idle(r) <= 35 * DAY).slice(0, 25).length);
        expect(active).toContain('>Played in Last 35 Days</option>');
        expect(await render('nfl')).toContain('>Played in Last 35 Days</option>'); // the newest play is the Super Bowl's
        reads.mockImplementation(async (_s, table) => (table === 'team_summaries' ? FX.nfl.teams : FX.nfl.dropback_100_epa.map((r) => ({ ...r, as_of_date: '2025-11-30' }))));
        expect(await render('nfl')).toContain('>Played in Last 14 Days</option>');
        // another season opens on its own default, a view in this one keeps the choice
        expect(options(active)).toContain('/year/2024/form?unit=dropback&metric=epa&window=100-prev&view=hottest');
        expect(options(active)).toContain('/year/2025/form?unit=dropback&metric=epa&window=100-prev&view=coldest&active=1');
    });
    test('the Change hover: color can still be chance, and the cutoff is an upper bound on Entering Season and Career', async () => {
        const hover = async (window: string) => head(await render('nfl', `?window=${window}`)).match(/title="(Last [^"]*)"/)![1];
        expect(await hover('100-prev')).toBe('Last 100 minus Previous 100. Gray: within one standard error, so it may be noise. A colored change can still be chance');
        expect(await hover('100-season')).toBe('Last 100 minus Entering Season. Gray: within one standard error, so it may be noise. A colored change can still be chance. The cutoff is an upper bound here: with fewer than 100 dropbacks this season, the two share plays');
        expect(await hover('100-career')).toBe('Last 100 minus Career. Gray: within one standard error, so it may be noise. A colored change can still be chance. The cutoff is an upper bound here: the career side holds 100 dropbacks or more');
    });
    test('a failed read is a 503 page with its controls', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        for (const lg of BOTH) {
            const res = await container.renderToResponse((await PAGES[lg]()).default, { params: { year: '2025' }, request: new Request('https://gameonpaper.com/year/2025/form'), locals: { preview: true } as any });
            expect([res.status, res.headers.get('Cache-Control')], lg).toEqual([503, 'no-store']);
            const html = await res.text();
            expect(html).toContain('id="form-unavailable"');
            expect(html.match(/<select/g)).toHaveLength(6);
        }
    });
    test('without Plus: the first rows and the Plus card, the selects off and no team past the cut; with Plus the whole table', async () => {
        const { PLUS_TEASER_ROWS } = await import('../src/utils/plus');
        const full = await render('nfl');
        const teaser = await render('nfl', '', { plusTeaser: true });
        const rows = bodyRows(full);
        const ids = (r: string) => [...r.matchAll(/href="(\/nfl\/(?:players|year\/2025\/team)\/[^"?]+)/g)].map((m) => m[1]);
        expect(rows).toHaveLength(25);
        expect(bodyRows(teaser).map(cells)).toEqual(rows.slice(0, PLUS_TEASER_ROWS).map(cells));
        const shown = new Set(rows.slice(0, PLUS_TEASER_ROWS).flatMap(ids));
        const cut = rows.slice(PLUS_TEASER_ROWS).flatMap(ids).filter((h) => !shown.has(h));
        expect(cut.length).toBeGreaterThan(20);
        for (const h of cut) expect(teaser.includes(`href="${h}"`), h).toBe(false);
        expect(teaser).toContain('id="plus-teaser"');
        expect(teaser).toContain('See the rest of the 2025 form rankings and every view with Game on Paper Plus.');
        expect(teaser.match(/<select[^>]*id="form-[^>]*\sdisabled\b/g)).toHaveLength(6);
        const dataset = (html: string) => [...html.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1])).flat().find((x) => [x['@type']].flat().includes('Dataset'));
        expect(dataset(teaser).isAccessibleForFree).toBe(false);
        expect(full).not.toContain('plus-teaser');
        expect(full).not.toMatch(/<select[^>]*\sdisabled/);
        expect(dataset(full).isAccessibleForFree).toBe(true);
        // a failed read has no rows to cut: its own notice, no card
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        const down = await render('nfl', '', { plusTeaser: true });
        expect(down).toContain('id="form-unavailable"');
        expect(down).not.toContain('plus-teaser');
    });
    test('no rows and a failed read say so, under the same controls', async () => {
        const empty = await render('cfb', '?unit=target'); // not in the capture: an empty answer
        expect(empty).toContain('id="form-empty"');
        expect(empty).not.toContain('id="form-table"');
        expect(empty).toContain('>Played Lately</option>'); // no newest play, so no number of days to name
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        const down = await render('nfl');
        expect(down).toContain('id="form-unavailable"');
        expect(down).not.toContain('id="form-empty"');
        expect(down).toContain('>Played Lately</option>');
        expect(down.match(/<select/g)).toHaveLength(6);
    });
});

describe("the pages behind 'form'", () => {
    async function run(path: string, cookie?: string) {
        let rewrittenTo: string | undefined = 'never-called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }),
            locals: {},
            cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        await (onRequest as any)(ctx, async (to?: string) => { rewrittenTo = to; return new Response('ok'); });
        return rewrittenTo;
    }
    const PATHS = ['/form', '/form/', '/year/2025/form', '/year/2025/form?view=improved', '/nfl/form', '/nfl/year/2025/form', '/nfl/year/2025/form/'];

    test('ships as preview; isFormPath is segment-exact', () => {
        expect(FLAGS.form).toBe('preview');
        for (const p of PATHS) expect(isFormPath(p.split('?')[0]), p).toBe(true);
        for (const p of ['/', '/formx', '/year/2025/formation', '/year/2025/teams/offensive', '/nba/form', '/year/2025/form/x', '/nfl/year/2025']) expect(isFormPath(p), p).toBe(false);
    });
    test('the public gets the 404 on every path and a preview viewer the page; flag off, nobody does', async () => {
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        for (const p of PATHS) {
            expect(await run(p), p).toBe('/404');
            expect(await run(p, preview), p).not.toBe('/404');
        }
        expect(await run('/formx')).not.toBe('/404');
        // 'gop-plus' previews too: this reader has no Plus, so only the default view renders (the teaser; see below)
        expect(await run(`/preview/nfl/year/${METRIC_YEAR}/form`, preview)).toBe(`/nfl/year/${METRIC_YEAR}/form`);
        expect(await run(`/year/${METRIC_YEAR}/form`, preview)).toBeUndefined();
        FLAGS.form = 'off';
        try { for (const p of PATHS) expect(await run(p, preview), p).toBe('/404'); } finally { FLAGS.form = 'preview'; }
    });
    test('a Plus page: gated with its flag, in a season of its league; another view or season of the teaser goes to the default view', async () => {
        const { isPlusGatedPage, plusMark, plusTeaserDefault, plusTeaserPage } = await import('../src/utils/plus');
        const on = { form: true, nfl: true, 'gop-plus': true, 'plus-teasers': true };
        for (const p of PATHS.map((x) => x.split('?')[0])) {
            expect(isPlusGatedPage(p, { flagOverrides: on }), p).toBe(true);
            expect(plusTeaserPage(p, { flagOverrides: on }), p).toBe(true);
            expect(isPlusGatedPage(p, { flagOverrides: { ...on, form: false } }), p).toBe(false);
            expect(isPlusGatedPage(p, { flagOverrides: { ...on, nfl: false } }), p).toBe(!p.startsWith('/nfl'));
        }
        // the route's 404s are never sold
        for (const p of ['/year/2003/form', '/nfl/year/2001/form', '/year/2099/form', '/nba/form', '/year/2025/form/x']) expect(isPlusGatedPage(p, { flagOverrides: on }), p).toBe(false);
        const to = (u: string) => { const { pathname, searchParams } = new URL(u, 'https://x.y'); return plusTeaserDefault(pathname, searchParams); };
        for (const lg of ['', '/nfl']) {
            const home = `${lg}/year/${METRIC_YEAR}/form`;
            for (const u of [home, `${home}/`, `${home}?view=hottest`, `${home}?utm_source=x`]) expect(to(u), u).toBeNull();
            for (const u of [`${lg}/form`, `${lg}/year/2025/form`, `${home}?view=coldest`, `${home}?window=300-career`, `${home}?unit=play`]) expect(to(u), u).toBe(home);
        }
        // the menu's mark waits for the launch
        const was = FLAGS['gop-plus'];
        try {
            for (const [state, mark] of [['preview', ''], ['on', ' (Plus)']] as const) {
                FLAGS['gop-plus'] = state;
                expect(plusMark(`/year/${METRIC_YEAR}/form`, { flagOverrides: { form: true } })).toBe(mark);
                const pub = await container.renderToString(Header, { locals: { league: 'cfb', flagOverrides: { form: true } } as any });
                expect(pub).toContain(`id="nav-form">Hottest &amp; Coldest${mark}</a>`);
            }
        } finally { FLAGS['gop-plus'] = was; }
    }, 60_000);
    test('promoted with gop-plus: it skips Workers Caching, and leaves the sitemap only while Plus redirects', async () => {
        const { skipsCache } = await import('../src/utils/cacheKey');
        const xml = async () => ((sitemap as any)({} as any) as Response).text();
        const names = ['gop-plus', 'plus-teasers', 'form'];
        const was = names.map((n) => FLAGS[n]);
        const page = new Request('https://gameonpaper.com/nfl/year/2025/form');
        try {
            FLAGS.form = 'on'; FLAGS['gop-plus'] = 'on'; FLAGS['plus-teasers'] = 'off';
            expect(skipsCache(page)).toBe(true);
            expect(await xml()).not.toContain('/form</loc>');
            FLAGS['plus-teasers'] = 'on';
            expect((await xml()).match(/\/form<\/loc>/g)).toHaveLength(2);
            FLAGS['gop-plus'] = 'off';
            expect(skipsCache(page)).toBe(false);
        } finally { names.forEach((n, i) => { FLAGS[n] = was[i]; }); }
    });
    test("the Leaderboards menu and the sitemap list it only once the flag is public (preview renders keep main's bytes)", async () => {
        const xml = async () => ((sitemap as any)({} as any) as Response).text();
        for (const [lg, href] of [['cfb', `/year/${METRIC_YEAR}/form`], ['nfl', `/nfl/year/${METRIC_YEAR}/form`]] as const) {
            expect(await container.renderToString(Header, { locals: { league: lg, preview: true } as App.Locals })).not.toContain('/form"');
            const pub = await container.renderToString(Header, { locals: { league: lg, flagOverrides: { form: true } } as any });
            expect(pub).toContain(`href="${href}" id="nav-form">`);
        }
        expect(await xml()).not.toContain('/form</loc>');
        FLAGS.form = 'on';
        try {
            const body = await xml();
            expect(body.match(/\/form<\/loc>/g)).toHaveLength(2);
            expect(body).toContain(`<loc>https://gameonpaper.com/year/${METRIC_YEAR}/form</loc>`);
            expect(body).toContain(`<loc>https://gameonpaper.com/nfl/year/${METRIC_YEAR}/form</loc>`);
        } finally { FLAGS.form = 'preview'; }
    }, 60_000);
});
