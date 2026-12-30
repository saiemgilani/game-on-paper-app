/**
 * 'weekly-leaders' (roadmap TFD-1) rendered: the week mode of the CFB player boards and the scoreboard's
 * Top performances strip, from the Data API's real CFB 2026 week 13 reads (fixtures/README.md,
 * weekly-leaders-cfb-2026-w13.json.gz). Off, the board and the scoreboard are the pre-flag pages byte for
 * byte (snapshots written by main's code, before this change) and no weekly read is made.
 */
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { checkEveryColumn } from './helpers/columnPicker';
import { conferenceOptions } from '../src/utils/conferenceFilter';

const fx = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/weekly-leaders-cfb-2026-w13.json.gz', import.meta.url))).toString());
const seasonRows = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url)).toString()).cfb_passing;
const games = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;

/** Every table read, by table name; each answers what the fixture holds for it (the week's reads are week 13's). */
const reads: string[] = [];
/** a table whose read throws, as a strict read does on an outage (or a test of one read of it) */
let failing: string | ((table: string, query: Record<string, string>) => boolean) | null = null;
/** each retrieveRowsFrom read's timeout, by table and select */
const timeouts: Record<string, number | undefined> = {};
function answer(table: string, query: Record<string, string>): unknown[] {
    reads.push(table);
    if (typeof failing === 'function' ? failing(table, query) : table === failing) throw new Error(`${table} is down`);
    if (table === 'adv_passing' && query.select === 'week') return query.order === 'week' ? fx.weeks.first : fx.weeks.last;
    if (table === 'schedule' || table.startsWith('adv_')) return query.week === '13' ? fx[table] : [];
    return fx[table] ?? [];
}
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    // 'leaderboards-v2' (on for a preview viewer) reads the season's league averages: none here, no network
    retrieveLeagueAverages: async () => [],
    sdvIngestStamp: async () => undefined,
    retrievePlayerSummaries: async () => seasonRows,
    retrieveSeasonConferences: async () => conferenceOptions(fx.passing),
    retrieveRows: async (_lg: string, table: string, query: Record<string, string>) => answer(table, query),
    retrieveRowsFrom: async (_src: unknown, table: string, query: Record<string, string>, _ttl: unknown, _strict?: boolean, timeoutMs?: number) => {
        timeouts[`${table}:${query.select}`] = timeoutMs;
        return answer(table, query);
    },
}));

const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
// the LocalDate island prints kickoffs in the host's time zone (ET here, UTC on CI), so those are host bytes too
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x')
    .replace(/\d{1,2}\/\d{1,2}\/\d{4}, \d{1,2}:\d{2} [AP]M/g, '<local-date>');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.length = 0; failing = null; });

/** The page's Astro, as far as prepareWeekRead reads and writes it: the URL, the locals, the cache and the headers. */
const pageAstro = (url: string, locals: any) => {
    const calls: unknown[] = [];
    return { url: new URL(url), locals, cache: { calls, set: (c: unknown) => { calls.push(c); } }, response: { headers: new Headers() } };
};
/** As pages/year/[year]/players/[category].astro does it: the week read in the page's frontmatter, then the board. */
async function boardPage(search: string, locals: Record<string, unknown>, category = 'passing', metric = 'TEPA') {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    const { prepareWeekRead } = await import('../src/routes/leaderboards');
    const url = `https://gameonpaper.com/year/2026/players/${category}${search}`;
    const all = { league: 'cfb', ...locals } as App.Locals;
    const page = pageAstro(url, all);
    const weekRead = await prepareWeekRead(page as any, 'cfb', 2026, category);
    const html = await container.renderToString(Page, {
        props: { season: 2026, category, metric, ...(weekRead ? { weekRead } : {}) },
        request: new Request(url),
        locals: all,
    });
    return { html, page };
}
const board = async (search: string, locals: Record<string, unknown>, category = 'passing', metric = 'TEPA') => (await boardPage(search, locals, category, metric)).html;
async function scoreboard(locals: Record<string, unknown>, week = 13) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    return container.renderToString(SchedulePage, {
        props: { season: 2026, week, seasontype: 2, isScoreboard: true, games },
        request: new Request('https://gameonpaper.com/'),
        locals: renderLocals(locals),
    });
}
/** a public viewer, and a preview viewer with the flag overridden off (the Header's league switch differs between them) */
// 'leaderboard-consistency' (TFD-5g) is another feature on the same board: off here, it is its own test's. Both are public
// ('on'), so the anonymous viewer turns them off by override too. 'metric-help-above' is public and moves every header's "?",
// so the public render turns it off by override as well. 'cfb-conference-ladder' is public and adds a Conferences entry to the
// college header, so both renders turn it off by override.
const OFF = { public: { flagOverrides: { 'print-export': false, 'weekly-leaders': false, 'leaderboard-consistency': false, 'leaderboard-class-filter': false, 'metric-help-above': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } }, 'preview-off': { preview: true, flagOverrides: { 'glossary-term-pages': false, 'print-export': false, 'leaderboards-v2': false, 'usage-leaderboard': false, 'weekly-leaders': false, 'leaderboard-consistency': false, 'leaderboard-class-filter': false, 'slate-sorts': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false, 'football-count-grouping': false } } };

describe("'weekly-leaders' off: today's pages, byte for byte, and no weekly read", () => {
    test('the passing board, even asked for ?week=13', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await board('?week=13&sort=TEPA', locals))).toMatchFileSnapshot(`./__weekly_byte_identity__/board-passing.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
    test('the scoreboard', async () => {
        for (const [who, locals] of Object.entries(OFF)) {
            await expect(normalize(await scoreboard(locals))).toMatchFileSnapshot(`./__weekly_byte_identity__/scoreboard.${who}.html`);
            expect(reads).toEqual([]);
        }
    }, 60_000);
});

describe('the week rows, from the real week 13 reads', () => {
    test('FBS vs FBS games only, each row joined to its season row for the id, conference and stat line', async () => {
        const { buildWeekRows } = await import('../src/resources/weeklyLeaders');
        const rows = buildWeekRows('passing', fx.schedule, fx.adv_passing, fx.passing, fx.adv_passing);
        expect(rows).toHaveLength(214); // of the week's 239 passer-games; Weber State's (an FCS game) among the dropped
        expect(rows.some((r) => r.name === 'Nate Dahle')).toBe(false);
        const mensah = rows.find((r) => r.name === 'Darian Mensah')!;
        expect(mensah).toMatchObject({ player_id: 5121169, team_id: 2390, team: 'Miami', home: true, opponent: 'BC', conference: 'ACC', game_id: 401858311, volume: 41, line: '29/40, 431 yds, 5 TD' });
        expect(mensah.stats).toMatchObject({ dropbacks: 41, TEPA: 28.93 });
        expect(mensah.stats.EPAplay.toFixed(2)).toBe('0.71'); // 28.93 / 41, per dropback
    });
    test("EPA/play is EPA over the count the row shows, where the producer's play count differs", async () => {
        const { buildWeekRows } = await import('../src/resources/weeklyLeaders');
        const dampier = (rows: { name: string; team_id: number }[]) => rows.find((r) => r.name === 'Devon Dampier' && r.team_id === 254) as any;
        // a play ESPN files as a Sack whose text is an incompletion is both an attempt and a sack: 22 + 1 dropbacks
        // over the producer's 22 plays (EPA_per_Play 1.23 = 27.10 / 22)
        const advPass = fx.adv_passing.find((r: any) => r.passer_player_name === 'Devon Dampier');
        expect(advPass).toMatchObject({ Att: 22, Sck: 1, EPA: 27.1, EPA_per_Play: 1.23 });
        const pass = dampier(buildWeekRows('passing', fx.schedule, fx.adv_passing, fx.passing, fx.adv_passing));
        expect(pass.stats.dropbacks).toBe(23);
        expect(pass.stats.EPAplay.toFixed(2)).toBe('1.18');
        // the box score's 8 carries hold his sack; EPA (-5.9) and EPA_per_Play (-0.84) are over his 7 designed runs
        const advRush = fx.adv_rushing.find((r: any) => r.rusher_player_name === 'Devon Dampier');
        expect(advRush).toMatchObject({ Car: 8, EPA: -5.9, EPA_per_Play: -0.84 });
        const rush = dampier(buildWeekRows('rushing', fx.schedule, fx.adv_rushing, fx.rushing, fx.adv_passing));
        expect(rush).toMatchObject({ volume: 7, stats: { plays: 7 }, line: '8 car, 44 yds' });
        expect(rush.stats.EPAplay.toFixed(2)).toBe('-0.84');
        // the sacks come only from the passers' rows: given none, a rusher's carries are the box score's
        expect(dampier(buildWeekRows('rushing', fx.schedule, fx.adv_rushing, fx.rushing, [])).volume).toBe(8);
    });
    test('a name the team carries twice in the season table gets no id; it keeps the team conference', async () => {
        const { buildWeekRows } = await import('../src/resources/weeklyLeaders');
        const rows = buildWeekRows('receiving', fx.schedule, fx.adv_receiving, fx.receiving, fx.adv_passing);
        const williams = rows.find((r) => r.name === 'Marcel Williams' && r.team_id === 2006)!;
        expect(fx.receiving.filter((s: any) => s.team_id === 2006 && s.receiver_player_name === 'Marcel Williams')).toHaveLength(2);
        expect(williams.player_id).toBeNull();
        expect(williams.conference).toBe(fx.receiving.find((s: any) => s.team_id === 2006).conference);
    });
    test('a board: the minimum, the sort, and the conference filter', async () => {
        const { buildWeekRows, weekBoard } = await import('../src/resources/weeklyLeaders');
        const rows = buildWeekRows('passing', fx.schedule, fx.adv_passing, fx.passing, fx.adv_passing);
        const board = weekBoard(rows, 'passing', 'EPAplay', {}, 2026);
        expect(board).toHaveLength(133); // the 133 with 14+ dropbacks
        expect(board.slice(0, 3).map((r) => r.name)).toEqual(['Roman Gagliano', 'Devon Dampier', 'Conner Harrell']);
        const sec = weekBoard(rows, 'passing', 'TEPA', { conference: { slug: 'sec', name: 'SEC' } }, 2026);
        expect(sec).toHaveLength(14);
        expect(sec[0].name).toBe('Gunner Stockton');
        expect(sec.every((r) => r.conference === 'SEC')).toBe(true);
    });
    test('partial game stats keep independent ranks without filling gaps with zero', async () => {
        const { buildWeekRows, weekBoard, topPerformances } = await import('../src/resources/weeklyLeaders');
        const first = fx.adv_passing.find((p: any) => p.passer_player_name === 'Drew Mestemaker');
        const passing = buildWeekRows('passing', fx.schedule, [{ ...first, EPA: null, SR: null, Yds: null }], fx.passing, []);
        expect(passing[0].line).toContain('- yds');
        for (const metric of ['TEPA', 'EPAplay', 'success', 'yards']) expect(weekBoard(passing, 'passing', metric, {}, 2026)).toEqual([]);
        expect(weekBoard(passing, 'passing', 'dropbacks', {}, 2026)).toHaveLength(1);
        const rushing = buildWeekRows('rushing', fx.schedule, fx.adv_rushing, fx.rushing, fx.adv_passing).filter(r => r.name === first.passer_player_name);
        expect(rushing).toHaveLength(1);
        expect(topPerformances({ passing, rushing })).toEqual([]);
        const zero = buildWeekRows('passing', fx.schedule, [{ ...first, EPA: 0, SR: 0, Yds: 0 }], fx.passing, []);
        expect(weekBoard(zero, 'passing', 'TEPA', {}, 2026)).toHaveLength(1);
        expect(weekBoard([...passing, ...zero], 'passing', 'dropbacks', {}, 2026)[0]).toBe(zero[0]);
        const before = first.SR;
        try {
            first.SR = null;
            const html = await board('?week=13', { preview: true });
            expect(html).toContain('Drew Mestemaker');
            expect(html).not.toContain('NaN%');
        } finally { first.SR = before; }
    });
    test('top performances: passing, rushing and receiving EPA summed per player-game', async () => {
        const { retrieveWeek, topPerformances } = await import('../src/resources/weeklyLeaders');
        const top = topPerformances(await retrieveWeek(2026, 13));
        expect(top.map((p) => [p.name, Math.round(p.epa * 100) / 100])).toEqual([
            ['Drew Mestemaker', 32.04], ['Darian Mensah', 28.39], ['Roman Gagliano', 26.97], ['Deshawn Purdie', 24.51], ['Jackson Arnold', 23.78],
        ]);
        expect(top[1]).toMatchObject({ player_id: 5121169, line: expect.stringMatching(/^29\/40, 431 yds, 5 TD · \d+ car, -?\d+ yds/) });
        expect(top[0].line.split(' · ')).toHaveLength(2); // Mestemaker's throws and carries, one line each
    });
    test('the weeks a season has rows for', async () => {
        const { retrieveWeeks } = await import('../src/resources/weeklyLeaders');
        expect(await retrieveWeeks(2026)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    });
});

describe("'weekly-leaders' on", () => {
    const ON = { preview: true };
    const bodyRows = (html: string) => html.split('<tr>').slice(1).filter((r) => r.startsWith('<td class="text-right"'));
    test('?week=13: the week board, its Week select and week metrics, no season read', async () => {
        const html = await board('?week=13&sort=EPAplay', ON, 'passing', 'EPAplay');
        // the week board's own copy names no metric (it follows ?sort=, EPA/play here); the season copy says EPA per Play
        expect(html).toContain('<h1 class="h3 board-title">2026 Passing Leaders, Week 13</h1>');
        expect(html).toContain('<title>2026 College Football Passing Leaders, Week 13 | Game on Paper</title>');
        expect(html).toContain('content="The best FBS passing games of week 13 of the 2026 season, each with its stat line, total EPA, EPA per dropback and success rate."');
        // the structured data's measures are the week board's own columns: EPA/DB, not the season board's EPA per play
        const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
        const dataset = ld.flatMap((j) => j['@graph'] ?? [j]).find((j) => j['@type'] === 'Dataset');
        expect(dataset.variableMeasured.map((v: { name: string }) => v.name)).toEqual(['Dropbacks', 'Yards', 'EPA', 'EPA/DB', 'Pass SR%']);
        expect(dataset.description).toContain('EPA per dropback');
        expect(html).not.toContain('EPA per Play Leaders');
        expect(html).not.toContain('ranked by EPA per play');
        expect(html).toContain('data-week="13"');
        const logos = [...html.matchAll(/<picture class="team-logo-\d+">(.*?)<\/picture>/g)];
        expect(logos).toHaveLength(bodyRows(html).length);
        expect(logos.length).toBeGreaterThan(12);
        for (const [index, [, logo]] of logos.entries()) {
            expect(logo).toContain('<source media="screen and (prefers-color-scheme: dark)"');
            expect(logo).toContain('<img class="me-2" width="20" height="20"');
            expect(logo).toContain('data-fallback="team"');
            if (!logo.includes('/assets/img/')) {
                expect(logo).toMatch(/srcset="https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/ncaa\/500-dark\/\d+\.png&amp;w=100&amp;h=100"/);
                expect(logo).toMatch(/src="https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/ncaa\/500\/\d+\.png&amp;w=100&amp;h=100"/);
            }
            expect(logo.includes('loading="lazy"')).toBe(index >= 12);
        }
        // TFD-5g's season-board consistency columns (on, here too) never reach a week board or its dropdown
        for (const t of ['Game σ', 'Floor', 'Ceiling', 'Boom %', 'Bust %']) expect(html).not.toContain(`>${t}<`);
        const rows = bodyRows(html);
        expect(rows).toHaveLength(133);
        expect(rows[0]).toContain('href="/players/5194626?season=2026"'); // Gagliano
        expect(rows[0]).toContain('<td class="text-left text-nowrap" colspan="1">16/18, ');
        // our minimums, with no outside-site credit, and what EPA/DB and Pass SR% are over
        expect(html).toContain('To qualify, min. 14 dropbacks (attempts plus sacks) in the game; in a few games EPA and Pass SR% cover one or two other plays.</p>');
        expect(html).toMatch(/<select class="form-select form-select-md" aria-label="Week">[\s\S]*?<option value="13" selected="">Week 13<\/option>/);
        // the Metric select lists the week's metrics: EPA/DB, per dropback, as the season board's
        expect(html).toMatch(/<option value="EPAplay" selected="">EPA\/DB<\/option>/);
        expect(html).not.toContain('>Sack-Adj Yds</option>');
        // the week's reads only: no season summary read (that is retrievePlayerSummaries, not a table read here)
        expect(new Set(reads)).toEqual(new Set(['adv_passing', 'schedule', 'passing']));
    }, 60_000);
    test('the flag is public: an anonymous viewer gets the week board and the Top performances strip', async () => {
        const html = await board('?week=13&sort=EPAplay', {}, 'passing', 'EPAplay');
        expect(html).toContain('<h1 class="h3 board-title">2026 Passing Leaders, Week 13</h1>');
        expect(bodyRows(html)).toHaveLength(133);
        expect(await scoreboard({})).toContain('Top performances, week 13');
    }, 60_000);
    test('a week the season has no rows for is the season board, with the Week select on Season', async () => {
        const html = await board('?week=20', ON);
        expect(html).not.toContain('data-week=');
        expect(html).toContain('<h1 class="h3 board-title">2026 Passing EPA per Play Leaders</h1>'); // the season board keeps its copy
        expect(html).toMatch(/<option value="" selected="">Season<\/option>/);
        expect(html).toContain('>Sack-Adj Yds</option>');
    }, 60_000);
    test('no ?week, or an empty one, is the season board', async () => {
        for (const search of ['', '?week=', '?week=0']) {
            const html = await board(search, ON);
            expect(html, search).not.toContain('data-week=');
            expect(html, search).toMatch(/<option value="" selected="">Season<\/option>/);
        }
    }, 60_000);
    test('a season sort the week has no column for falls back to total EPA', async () => {
        const rows = bodyRows(await board('?week=13', ON, 'passing', 'sack_adj_yards'));
        expect(rows[0]).toContain('<strong>Darian Mensah</strong>'); // 28.93, the week's top passing EPA
    }, 60_000);
    test('the rushing and receiving week boards', async () => {
        const rushing = await board('?week=13', ON, 'rushing', 'TEPA');
        expect(bodyRows(rushing)).toHaveLength(150); // 268 with 7+ carries (designed runs), the board's 150
        expect(bodyRows(rushing)[0]).toContain('<strong>Yasin Willis</strong>');
        expect(rushing).toContain('>Carries <i');
        expect(rushing).toContain("To qualify, min. 7 designed runs in the game (the stat line, like the box score, also counts sacks).</p>");
        const receiving = await board('?week=13', ON, 'receiving', 'TEPA');
        expect(bodyRows(receiving)).toHaveLength(150); // 825 with 2+ targets, the board's 150
        expect(bodyRows(receiving)[0]).toContain('<strong>Derrick Eley</strong>');
        expect(receiving).toContain('8 rec, ');
        for (const t of ['Targets', 'Catches', 'EPA/Tgt']) expect(receiving).toContain(`>${t} <i`);
    }, 60_000);
    test('every row of each real week 13 board: the shown EPA over the shown count is the shown EPA/play, to rounding', async () => {
        const { WEEKLY_METRICS } = await import('../src/resources/weeklyLeaders');
        const columns = { passing: ['dropbacks', 'Dropbacks', 'EPA/DB'], rushing: ['plays', 'Carries', 'EPA/Rush'], receiving: ['targets', 'Targets', 'EPA/Tgt'] };
        for (const [category, [countKey, countTitle, rateTitle]] of Object.entries(columns)) {
            const html = await board('?week=13', ON, category, 'TEPA');
            const keys = Object.keys(WEEKLY_METRICS[category as keyof typeof WEEKLY_METRICS]);
            const rows = bodyRows(html);
            expect(rows.length, category).toBeGreaterThan(100);
            for (const row of rows) {
                // the desktop cells, in column order (the first text-center cell is the phone copy of the sorted one)
                const cells = [...row.matchAll(/<td class="text-center[^"]*" colspan="1">([^<]*)<\/td>/g)].slice(1).map((m) => Number(m[1].replace(/[,%]/g, '')));
                expect(cells, category).toHaveLength(keys.length);
                const [count, epa, rate] = [cells[keys.indexOf(countKey)], cells[keys.indexOf('TEPA')], cells[keys.indexOf('EPAplay')]];
                const name = row.match(/<strong>([^<]+)<\/strong>/)?.[1];
                // both shown to 2 places: the quotient may move by half a hundredth of the EPA over the count
                expect(Math.abs(epa / count - rate), `${category} ${name}: ${epa} / ${count} vs ${rate}`).toBeLessThanOrEqual(0.005 + 0.005 / count + 1e-9);
            }
            for (const t of [countTitle, rateTitle]) expect(html, category).toContain(`>${t} <i`);
        }
    }, 120_000);
    test('the qualifier counts the volume column: a quarterback\'s sacks are not carries toward the 7', async () => {
        const { buildWeekRows, weekBoard } = await import('../src/resources/weeklyLeaders');
        const rows = buildWeekRows('rushing', fx.schedule, fx.adv_rushing, fx.rushing, fx.adv_passing);
        const all = weekBoard(rows, 'rushing', 'TEPA', {}, 2026, Infinity);
        expect(all).toHaveLength(268);
        expect(all.every((r) => r.volume >= 7 && r.stats.plays === r.volume)).toBe(true);
        // the box score's carries, sacks in, would have qualified 294
        expect(weekBoard(buildWeekRows('rushing', fx.schedule, fx.adv_rushing, fx.rushing, []), 'rushing', 'TEPA', {}, 2026, Infinity)).toHaveLength(294);
    });
    test("a failed sacks read keeps the rushing board, on box-score carries, and the render is never cached", async () => {
        const render = () => boardPage('?week=13&conference=big-12', ON, 'rushing');
        // the read is bounded: a stall is a timeout, so a failure, like this one
        const ok = await render();
        expect(timeouts['adv_passing:game_id,pos_team_id,passer_player_name,Sck']).toBe(3000);
        expect(ok.page.cache.calls).toEqual([]);
        expect(ok.page.response.headers.get('Cache-Control')).toBeNull();
        failing = (table, query) => table === 'adv_passing' && query.select.includes('Sck');
        // decided in the page's frontmatter (prepareWeekRead), before a streamed render builds the headers; set from
        // the board component, the opt-out came too late and the /year/* route rule cached the board for 3 days
        const { html, page } = await render();
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
        const row = bodyRows(html).find((r) => r.includes('<strong>Devon Dampier</strong>'))!;
        const cells = [...row.matchAll(/<td class="text-center[^"]*" colspan="1">([^<]*)<\/td>/g)].slice(1).map((m) => m[1]);
        expect(cells.slice(0, 3)).toEqual(['8', '-5.90', '-0.74']); // the box score's 8 carries, his sack in
        expect(html).toContain("This week's sacks could not be read, so these carries are the box score's, sacks included.</p>");
    }, 60_000);
    test("a failed week read is the board's empty state, never cached (the route rule would hold it 3 days)", async () => {
        failing = (table, query) => table === 'adv_passing' && query.week === '13';
        const { html, page } = await boardPage('?week=13', ON);
        expect(page.cache.calls).toEqual([false]);
        expect(page.response.headers.get('Cache-Control')).toBe('no-store');
        expect(bodyRows(html)).toEqual([]);
        // the season board, with no ?week=, makes no cache decision of its own (the route rule's stands)
        failing = null;
        const season = await boardPage('', ON);
        expect(season.page.cache.calls).toEqual([]);
    });
    test("a failed week list with a ?week= asked: the season board in the week's place, never cached", async () => {
        // retrieveWeeks turns a failed read into no weeks, so the page cannot tell week 13 exists
        failing = (table, query) => table === 'adv_passing' && query.select === 'week';
        const asked = await boardPage('?week=13', ON);
        expect(asked.page.cache.calls).toEqual([false]);
        expect(asked.page.response.headers.get('Cache-Control')).toBe('no-store');
        // with no ?week= the season board is the page asked for: the route rule's policy stands
        expect((await boardPage('', ON)).page.cache.calls).toEqual([]);
    });
    test("the rushing page reads the week's passers for their sacks: Dampier's 8 box-score carries are 7 runs", async () => {
        const html = await board('?week=13&conference=big-12', ON, 'rushing', 'TEPA');
        expect(new Set(reads)).toEqual(new Set(['schedule', 'adv_passing', 'adv_rushing', 'rushing']));
        const row = bodyRows(html).find((r) => r.includes('<strong>Devon Dampier</strong>'))!;
        expect(row).toBeDefined();
        expect(row).toContain('>8 car, 44 yds</td>'); // the stat line keeps the box score
        // the desktop cells in column order (the first is the phone copy of the sorted one): Carries, EPA, EPA/Rush, Rush SR%
        const cells = [...row.matchAll(/<td class="text-center[^"]*" colspan="1">([^<]*)<\/td>/g)].slice(1).map((m) => m[1]);
        expect(cells.slice(0, 3)).toEqual(['7', '-5.90', '-0.84']);
        // no Yards column on the rushing week board: the box score's yards hold sack losses the carries no longer do
        expect(html).not.toContain('>Yards <i');
    }, 60_000);
    test('game pins are present only in preview and require compact rows', async () => {
        const root = 'data-flag="scoreboard-pins" data-league="cfb" data-season="2026"';
        expect(await scoreboard({})).not.toContain(root);
        expect(await scoreboard({ preview: true })).toContain(root);
        expect(await scoreboard({ preview: true, flagOverrides: { 'scoreboard-compact': false } })).not.toContain(root);
    });

    test('the scoreboard lists the week 13 top five, linked to the players and games', async () => {
        const html = await scoreboard(ON);
        const items = html.match(/<li class="mb-1" data-top-performance="\d+">/g) ?? [];
        expect(items).toHaveLength(5);
        expect(html).toContain('Top performances, week 13</h2>');
        expect(html).toContain('href="/players/5219834?season=2026"'); // Mestemaker
        expect(html).toContain('href="/game/401858311"');
        expect(html).toContain('(+32.0 EPA)');
        expect(html).toContain('href="/year/2026/players/passing?sort=TEPA&amp;week=13"');
    }, 60_000);
    test('a failed week read is no strip and an empty board, never a partial sum or an error page', async () => {
        failing = 'adv_rushing'; // Mensah's -0.54 rushing would go missing from his total
        const sb = await scoreboard(ON);
        expect(sb).toContain('team-logo-'); // the scoreboard still rendered
        expect(sb).not.toContain('top-performances');
        const html = await board('?week=13', ON, 'rushing', 'TEPA');
        expect(html).toContain('data-week="13"');
        expect(html).toContain('No qualifying players in week 13.');
    }, 60_000);
    test("the scoreboard's unplayed week 14 shows week 13; a week page shows only its own week", async () => {
        expect(await scoreboard(ON, 14)).toContain('Top performances, week 13</h2>');
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const weekPage = await container.renderToString(SchedulePage, {
            props: { season: 2026, week: 14, seasontype: 2, isScoreboard: false, games },
            request: new Request('https://gameonpaper.com/year/2026/type/2/week/14'),
            locals: ON as App.Locals,
        });
        expect(weekPage).not.toContain('top-performances');
    }, 60_000);
});

test("ACC-2026-0454: the column menu hides each column by itself ('hide-columns')", async () => {
    await checkEveryColumn(await board('?week=13', { preview: true }), 'https://gameonpaper.com/year/2026/players/passing?week=13', { locked: ['EPA'], away: true });
}, 60_000);
