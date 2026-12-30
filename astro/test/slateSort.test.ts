// TFD-3 'slate-sorts': the sort orders, the game-quality index and the red-zone row, on the real 2026 championship-week
// CFB slate with the real 2026 net adjusted EPA of every rated team (fixtures/README.md).
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { Settings } from 'luxon';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { liveSlate } from './helpers/liveSlate';
import { parseSlateSort, qualityIndex, redZoneNow, slateMetrics, sortSlate, type SlateMetrics } from '../src/utils/slateSort';
import { calculatePredictedPointMargin, calculatePredictedWinProb } from '../src/resources/sdv';
import { cleanAbbreviation } from '../src/utils/misc';
import { prepareSlate } from '../src/routes/scoreboard';

const { RATINGS, ratingsCalls } = vi.hoisted(() => {
    const { readFileSync: read } = require('node:fs') as typeof import('node:fs');
    const rows = JSON.parse(read(new URL('./fixtures/team-net-adj-epa-cfb-2026.json', import.meta.url), 'utf8'));
    return { RATINGS: new Map<string, number>(rows.map((r: any) => [String(r.team_id), r.net_adj_epa])), ratingsCalls: [] as unknown[][] };
});
let ratingsFail = false;
vi.mock('../src/resources/predictions', () => ({
    netAdjEpaBySeason: async (...args: unknown[]) => { ratingsCalls.push(args); if (ratingsFail) throw new Error('Data API down'); return RATINGS; },
}));

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const CFB: any[] = gz('scoreboard-cfb-2026-ccg.json.gz');
const ids = (games: any[]) => games.map((g) => String(g.id));
const metricsOf = (games: any[], ratings = RATINGS) => new Map(games.map((g) => [String(g.id), slateMetrics(g, ratings, 'cfb')]));

// computed once from the fixtures and read back here as literals
const LIVE_ORDER = ids(CFB);
const MARGIN_ORDER = ['401869532', '401869534', '401869546', '401858318', '401869536', '401869545', '401869533', '401874049', '401869542', '401869535'];
const QUALITY_ORDER = ['401858318', '401869534', '401869532', '401869545', '401869546', '401869533', '401874049', '401869536', '401869542', '401869535'];

describe('parseSlateSort', () => {
    test('the four keys, anything else the default', () => {
        expect(['live', 'margin', 'wp', 'quality'].map(parseSlateSort)).toEqual(['live', 'margin', 'wp', 'quality']);
        expect([null, undefined, '', 'MARGIN', 'spread', 'quality '].map(parseSlateSort)).toEqual(Array(6).fill('live'));
    });
});

describe('qualityIndex', () => {
    const pool = [0, 1, 2, 3, 4];
    test('two top teams in a toss-up score high, by hand: 100 * sqrt(((1 + 0.75) / 2) * 1) = 93.5', () => {
        expect(qualityIndex(4, 3, 0.5, pool)).toBe(94);
    });
    test('closeness is 1 - |2p - 1|: the same teams at 75% are 100 * sqrt(0.875 * 0.5) = 66.1', () => {
        expect(qualityIndex(4, 3, 0.75, pool)).toBe(66);
        expect(qualityIndex(4, 3, 0.25, pool)).toBe(66); // symmetric in which side is favoured
    });
    test('a lock scores 0 whoever plays; the two worst teams score 0 however even', () => {
        expect(qualityIndex(4, 3, 1, pool)).toBe(0);
        expect(qualityIndex(4, 3, 0, pool)).toBe(0);
        expect(qualityIndex(0, 0, 0.5, pool)).toBe(0);
    });
    test('the best against the worst at even odds: strength 0.5, 100 * sqrt(0.5) = 70.7', () => {
        expect(qualityIndex(4, 0, 0.5, pool)).toBe(71);
    });
    test('monotone: a better opponent never lowers it, a closer game never lowers it', () => {
        for (let a = 0; a < 4; a++) expect(qualityIndex(4, a + 1, 0.6, pool)!).toBeGreaterThanOrEqual(qualityIndex(4, a, 0.6, pool)!);
        for (const p of [0.9, 0.8, 0.7, 0.6]) expect(qualityIndex(2, 2, p - 0.05, pool)!).toBeGreaterThanOrEqual(qualityIndex(2, 2, p, pool)!);
    });
    test('no number without both ratings, a probability and a pool of two', () => {
        expect(qualityIndex(undefined, 3, 0.5, pool)).toBeNull();
        expect(qualityIndex(4, undefined, 0.5, pool)).toBeNull();
        expect(qualityIndex(4, 3, null, pool)).toBeNull();
        expect(qualityIndex(4, 3, Number.NaN, pool)).toBeNull();
        expect(qualityIndex(4, 4, 0.5, [4])).toBeNull();
    });
    test('WAKE vs MIA (neutral) by hand: percentile ranks off a sorted pool, the win probability off the margin', () => {
        const g = CFB.find((e) => e.id === '401858318');
        const comp = g.competitions[0];
        const id = (ha: string) => String(comp.competitors.find((c: any) => c.homeAway === ha).id);
        const sorted = [...RATINGS.values()].sort((x, y) => x - y);
        const rank = (v: number) => sorted.findIndex((x) => x >= v) / (sorted.length - 1);
        const h = RATINGS.get(id('home'))!, a = RATINGS.get(id('away'))!;
        expect(comp.neutralSite).toBe(true);
        const p = calculatePredictedWinProb(40.3653 * (h - a), 'cfb')!; // neutral: no home field
        const expected = Math.round(100 * Math.sqrt(((rank(h) + rank(a)) / 2) * (1 - Math.abs(2 * p - 1))));
        expect(slateMetrics(g, RATINGS, 'cfb').quality).toBe(expected);
        expect(expected).toBe(87);
    });
    test('on the real slate: 0-100 integers, and the projection the matchup page shows', () => {
        for (const g of CFB) {
            const m = slateMetrics(g, RATINGS, 'cfb');
            const comp = g.competitions[0];
            const side = (ha: string) => RATINGS.get(String(comp.competitors.find((c: any) => c.homeAway === ha).id));
            expect(m.margin).toBe(calculatePredictedPointMargin(side('away'), side('home'), comp.neutralSite === true, 'cfb'));
            expect(Number.isInteger(m.quality) && m.quality! >= 0 && m.quality! <= 100).toBe(true);
        }
    });
});

describe('sortSlate', () => {
    test("'live' is the order it came in", () => {
        expect(ids(sortSlate(CFB, 'live', metricsOf(CFB)))).toEqual(LIVE_ORDER);
    });
    test('closest projected margin first (UNT at UTSA, -1.7, first; JXST at LIB, 18.1, last)', () => {
        const sorted = sortSlate(CFB, 'margin', metricsOf(CFB));
        expect(ids(sorted)).toEqual(MARGIN_ORDER);
        const m = metricsOf(CFB);
        const abs = sorted.map((g) => Math.abs(m.get(String(g.id))!.margin!));
        expect(abs).toEqual([...abs].sort((x, y) => x - y));
    });
    test('pregame, closest win % is closest margin (the projection is monotone in the margin)', () => {
        expect(ids(sortSlate(CFB, 'wp', metricsOf(CFB)))).toEqual(MARGIN_ORDER);
    });
    test('game quality, best first', () => {
        expect(ids(sortSlate(CFB, 'quality', metricsOf(CFB)))).toEqual(QUALITY_ORDER);
    });
    test('closest win %, live: a game in progress uses ESPN\'s live number, a final goes last', () => {
        const games = liveSlate(CFB, {
            '401869535': { homeWp: 0.51, ball: 'home', text: '1st & 10 at LIB 30', redZone: false }, // pregame 85.5%, now a coin flip
        });
        const final = structuredClone(games.find((g) => g.id === '401869532'));
        final.competitions[0].status = final.status = { ...final.status, type: { ...final.status.type, name: 'STATUS_FINAL', state: 'post', completed: true } };
        const slate = games.map((g) => (g.id === '401869532' ? final : g));
        const order = ids(sortSlate(slate, 'wp', metricsOf(slate)));
        expect(order[0]).toBe('401869535');
        expect(order.at(-1)).toBe('401869532');
    });
    test(`a live game without ESPN's number (missing or null) uses the projection, never a 0% home team`, () => {
        const [live] = liveSlate(CFB.filter((g) => g.id === '401869535'), { '401869535': { homeWp: 0.51, ball: 'home', text: '1st & 10 at LIB 30', redZone: false } });
        const pregame = slateMetrics(CFB.find((g) => g.id === '401869535'), RATINGS, 'cfb').pHome;
        live.competitions[0].situation.lastPlay.probability.homeWinPercentage = null;
        expect(slateMetrics(live, RATINGS, 'cfb').pHomeNow).toBe(pregame);
        delete live.competitions[0].situation.lastPlay.probability;
        expect(slateMetrics(live, RATINGS, 'cfb').pHomeNow).toBe(pregame);
    });
    test('an unrated team goes last, in the incoming order; equal keys keep the incoming order', () => {
        const unrated = new Map(RATINGS);
        const tex = CFB.find((g) => g.id === '401869545').competitions[0].competitors[0].id;
        unrated.delete(String(tex));
        expect(ids(sortSlate(CFB, 'margin', metricsOf(CFB, unrated))).at(-1)).toBe('401869545');
        expect(ids(sortSlate(CFB, 'quality', metricsOf(CFB, unrated))).at(-1)).toBe('401869545');
        const same: SlateMetrics = { margin: 3, pHome: 0.6, pHomeNow: 0.6, quality: 50 };
        expect(ids(sortSlate(CFB, 'quality', new Map(CFB.map((g) => [String(g.id), same]))))).toEqual(LIVE_ORDER);
        expect(ids(sortSlate(CFB, 'margin', new Map()))).toEqual(LIVE_ORDER);
    });
});

describe('redZoneNow', () => {
    test('only games in progress with ESPN\'s red-zone flag, named by the team with the ball', () => {
        const slate = liveSlate(CFB, {
            '401869545': { homeWp: 0.62, ball: 'away', text: '2nd & 6 at UGA 12', redZone: true },
            '401869533': { homeWp: 0.48, ball: 'home', text: '1st & 10 at TTU 35', redZone: false },
        });
        const away = cleanAbbreviation(slate.find((g) => g.id === '401869545').competitions[0].competitors.find((c: any) => c.homeAway === 'away').team);
        expect(redZoneNow(slate)).toEqual([{ id: '401869545', offense: away, text: '2nd & 6 at UGA 12' }]);
        expect(redZoneNow(CFB)).toEqual([]);
        // a final that still carries a red-zone situation is not "now"
        const stale = structuredClone(slate);
        stale.find((g: any) => g.id === '401869545').competitions[0].status.type.state = 'post';
        expect(redZoneNow(stale)).toEqual([]);
        // halftime is state 'in' too, and can keep the flag from the half's last play
        const half = structuredClone(slate);
        half.find((g: any) => g.id === '401869545').competitions[0].status.type.name = 'STATUS_HALFTIME';
        expect(redZoneNow(half)).toEqual([]);
    });
});

let container: AstroContainer;
const zone = Settings.defaultZone;
beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T20:00:00Z'));
    Settings.defaultZone = 'America/New_York'; // as the snapshots were written: each card's kickoff renders in this zone
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { vi.useRealTimers(); Settings.defaultZone = zone; });
beforeEach(() => { ratingsCalls.length = 0; ratingsFail = false; });
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');
/** The page's Astro, as far as prepareSlate reads and writes it: the URL, the locals, the cache and the headers. */
const pageAstro = (path: string, locals: any) => {
    const calls: unknown[] = [];
    return { url: new URL(`https://gameonpaper.com${path}`), locals, cache: { calls, set: (c: unknown) => { calls.push(c); } }, response: { headers: new Headers() } };
};
/** As pages/index.astro does it: the slate read in the page's frontmatter, then SchedulePage with its result. */
async function scoreboardPage(league: 'cfb' | 'nfl', games: any[], path: string, on: boolean, flags: Record<string, boolean> = {}) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const locals = { league, flagOverrides: { 'slate-sorts': on, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, ...flags } } as any; // 'image-fallback' (on) off: main's captures predate its script
    const page = pageAstro(path, locals);
    const slate = await prepareSlate(page as any, league, 2026, structuredClone(games));
    const html = normalize(await container.renderToString(SchedulePage, {
        props: { season: 2026, week: games[0]?.week?.number, seasontype: games[0]?.season?.type, isScoreboard: true, games: structuredClone(games), ...(slate ? { slate } : {}) },
        request: new Request(`https://gameonpaper.com${path}`),
        locals,
    }));
    return { html, page };
}
const scoreboard = async (league: 'cfb' | 'nfl', games: any[], path: string, on: boolean) => (await scoreboardPage(league, games, path, on)).html;
// the order the phone rows and the card grid list the games in (each links its game once)
const order = (html: string, from: string) => [...new Set([...html.slice(html.indexOf(from)).matchAll(/href="\/game\/(\d+)"/g)].map((m) => m[1]))].slice(0, CFB.length);
const PHONE = 'game-compact-list', GRID = '<div class="row mb-3 d-none d-md-flex">';

describe('slate-sorts on, the CFB scoreboard', () => {
    test('default: the live-first order, the sort row with "Live first" active, no ratings read', async () => {
        const html = await scoreboard('cfb', CFB, '/', true);
        expect(html).toContain('<nav class="mb-3" id="slate-sort" aria-label="Sort games" data-flag="slate-sorts">');
        expect(html).toMatch(/<a href="\/" class="btn btn-sm btn-outline-secondary active" aria-current="true"[^>]*>Live first<\/a>/);
        expect(html).toContain('href="/?sort=quality"');
        expect(order(html, GRID)).toEqual(LIVE_ORDER);
        expect(ratingsCalls).toEqual([]);
        expect(html).not.toContain('id="red-zone-now"');
    });
    test('Live first puts a later live kickoff ahead of earlier games on phones and desktop', async () => {
        const live = liveSlate(CFB, { '401869545': { homeWp: 0.62, ball: 'away', text: '2nd & 6 at UGA 12', redZone: true } });
        for (const path of ['/', '/?sort=quality']) {
            ratingsFail = path !== '/';
            const html = await scoreboard('cfb', live, path, true);
            expect(order(html, GRID)[0]).toBe('401869545');
            expect(order(html, PHONE)).toEqual(order(html, GRID));
            // the live game leads under its own header, and is listed once (`order` dedupes, so its links are counted)
            const phone = html.slice(html.indexOf(PHONE), html.indexOf(GRID));
            expect(phone.match(/class="gb-slot[^>]*>\s*([^<]+)</)![1].trim()).toBe('Live now');
            expect(phone.match(/Live now/g)).toHaveLength(1);
            expect(phone.match(/href="\/game\/401869545"/g)).toHaveLength(1);
        }
    });
    test('?sort=quality: both lists in quality order, one phone list without kickoff headers, the 2026 ratings read once', async () => {
        const html = await scoreboard('cfb', CFB, '/?sort=quality', true);
        expect(order(html, GRID)).toEqual(QUALITY_ORDER);
        expect(order(html, PHONE)).toEqual(QUALITY_ORDER);
        expect(html.slice(html.indexOf(PHONE))).not.toContain('class="gb-slot');
        expect(html).toMatch(/aria-current="true"[^>]*>Game quality<\/a>/);
        expect(html).toContain('Game quality, 0-100, from current ratings');
        expect(ratingsCalls).toEqual([['cfb', 2026]]);
    });
    test('a sorted phone list names each scheduled kickoff\'s day, since it has no kickoff headers', async () => {
        const phone = (html: string) => html.slice(html.indexOf(PHONE), html.indexOf('</div>', html.indexOf(PHONE)));
        // the day line, then a space, then the time span the viewer-time pass still localizes
        const days = (html: string) => [...phone(html).matchAll(/<span class="d-block" data-gb-day="([^"]+)" data-gb-fmt="(weekday|date)">([^<]+)<\/span> <span data-gb-utc="([^"]+)">/g)];
        const et = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', ...o }).format(new Date(iso)).replace(',', '');
        // the championship slate runs Friday 12/4 to Saturday 12/5: every row says which (ET on the server)
        const sorted = await scoreboard('cfb', CFB, '/?sort=margin', true);
        const found = days(sorted);
        expect(found).toHaveLength(CFB.length);
        expect(new Set(found.map((m) => m[3]))).toEqual(new Set(['Fri', 'Sat']));
        for (const [, iso, fmt, day, utc] of found) {
            expect(fmt).toBe('weekday');
            expect(day).toBe(et(iso, { weekday: 'short' }));
            expect(utc).toBe(iso);
        }
        // the viewer-time pass rewrites those days too: run it on stand-in elements and it writes the viewer's day in
        // each element's own format (and leaves a bad date alone)
        const pass = /<script>([^<]*\[data-gb-day\][^<]*)<\/script>/.exec(phone(sorted))?.[1];
        expect(pass).toBeTruthy();
        const el = (iso: string, fmt: string) => ({ textContent: 'ET', getAttribute: (a: string) => (a === 'data-gb-day' ? iso : fmt) });
        const els = [el('2026-12-05T01:00Z', 'weekday'), el('2026-12-20T01:00Z', 'date'), el('nope', 'weekday')];
        new Function('document', pass!)({ querySelectorAll: () => els });
        expect(els.map((e) => e.textContent)).toEqual([
            new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date('2026-12-05T01:00Z')),
            new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' }).format(new Date('2026-12-20T01:00Z')).replace(',', ''),
            'ET',
        ]);
        // a game under way shows its clock, no day
        const live = liveSlate(CFB, { '401869545': { homeWp: 0.62, ball: 'away', text: '2nd & 6 at UGA 12', redZone: true } });
        const liveDays = days(await scoreboard('cfb', live, '/?sort=margin', true));
        expect(liveDays).toHaveLength(CFB.length - 1);
        expect(liveDays.map((m) => m[1])).not.toContain(CFB.find((g: any) => g.id === '401869545').date);
        // one day only still names it: the list is out of kickoff order, and the viewer's day may differ from ET's
        const saturday = CFB.filter((g: any) => et(g.date, { weekday: 'short' }) === 'Sat');
        expect(days(await scoreboard('cfb', saturday, '/?sort=margin', true)).map((m) => m[3])).toEqual(saturday.map(() => 'Sat'));
        // kickoffs more than six days apart (bowl season) add the date, so two Saturdays differ
        const spread = structuredClone(CFB);
        spread[0].date = new Date(Date.parse(spread[0].date) + 14 * 86_400_000).toISOString();
        const wide = days(await scoreboard('cfb', spread, '/?sort=margin', true));
        expect(wide.every((m) => m[2] === 'date')).toBe(true);
        expect(wide.map((m) => m[3])).toContain(et(spread[0].date, { weekday: 'short', month: 'numeric', day: 'numeric' }));
        // live first keeps its dated kickoff headers and plain rows, and no day pass
        const plain = await scoreboard('cfb', CFB, '/', true);
        expect(days(plain)).toEqual([]);
        expect(plain).not.toContain('data-gb-day');
    });
    test('?sort=margin', async () => {
        expect(order(await scoreboard('cfb', CFB, '/?sort=margin', true), GRID)).toEqual(MARGIN_ORDER);
    });
    test('two games live, one in the red zone: the red-zone row links it', async () => {
        const live = liveSlate(CFB, {
            '401869545': { homeWp: 0.62, ball: 'away', text: '2nd & 6 at UGA 12', redZone: true },
            '401869533': { homeWp: 0.48, ball: 'home', text: '1st & 10 at TTU 35', redZone: false },
        });
        const html = await scoreboard('cfb', live, '/?sort=wp', true);
        const row = html.slice(html.indexOf('id="red-zone-now"'), html.indexOf('</div>', html.indexOf('id="red-zone-now"')));
        expect(row).toContain('Red zone now:');
        expect([...row.matchAll(/href="\/game\/(\d+)"/g)].map((m) => m[1])).toEqual(['401869545']);
        expect(row).toContain('2nd &amp; 6 at UGA 12');
        // TTU-UTAH live at 48% is the closest game on the board
        expect(order(html, GRID)[0]).toBe('401869533');
    });
    test('the ratings read fails: the live-first order, labelled as such, and never cached', async () => {
        ratingsFail = true;
        const { html, page } = await scoreboardPage('cfb', CFB, '/?sort=quality', true);
        expect(order(html, GRID)).toEqual(LIVE_ORDER);
        expect(html).toMatch(/aria-current="true"[^>]*>Live first<\/a>/);
        expect(html).not.toContain('Game quality, 0-100');
        expect(html).toContain('Team ratings are unavailable right now');
        // decided in the page's frontmatter (prepareSlate), before a streamed render builds the response headers;
        // set from SchedulePage, the opt-out came too late and the failure was cached
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
    });

    test('a sorted slate that read its ratings leaves the scoreboard\'s own cache policy alone', async () => {
        const { page } = await scoreboardPage('cfb', CFB, '/?sort=quality', true);
        expect(page.cache.calls).toEqual([]);
        expect(page.response.headers.get('Cache-Control')).toBeNull();
    });
    test(`the sort links keep an admin's ?flags= / ?view=, so the row survives a click`, async () => {
        const html = await scoreboard('cfb', CFB, '/?flags=slate-sorts:on&admin_view=preview&sort=margin', true);
        expect(html).toContain('href="/?sort=quality&amp;admin_view=preview&amp;flags=slate-sorts%3Aon"');
        expect(html).toContain('href="/?admin_view=preview&amp;flags=slate-sorts%3Aon"');
        // and a plain page's links stay plain
        expect(await scoreboard('cfb', CFB, '/', true)).toContain('href="/?sort=margin"');
    });
    test('an unknown ?sort= is the default', async () => {
        const html = await scoreboard('cfb', CFB, '/?sort=spread', true);
        expect(order(html, GRID)).toEqual(LIVE_ORDER);
        expect(ratingsCalls).toEqual([]);
    });
});

// the NFL's row is its own public flag ('nfl-slate-sorts', test/nflProjectedScheduleSlate.test.ts); rolled back, the college one adds nothing
describe("slate-sorts on and 'nfl-slate-sorts' off, the NFL scoreboard", () => {
    test('nothing changes: main\'s page byte for byte, ?sort= unread', async () => {
        const nfl = gz('scoreboard-nfl-2026-w13.json.gz');
        const snap = readFileSync(new URL('./__slate_sort_byte_identity__/nfl.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n'); // a Windows checkout may carry CRLF
        expect((await scoreboardPage('nfl', nfl, '/nfl?sort=margin', true, { 'nfl-slate-sorts': false })).html).toBe(snap);
        expect(ratingsCalls).toEqual([]);
    });
});
