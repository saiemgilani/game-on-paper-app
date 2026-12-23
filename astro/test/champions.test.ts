// S13 champions history (/history/champions, /nfl/history/champions, behind 'champions'): the title-game pick, the
// reads, the loader and the template, on real Data API rows: `fixtures/champions-{cfb,nfl}.json.gz` are the pages' own
// reads (see fixtures/README.md). The expected champions are the historical record, checked independently of the code.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PostseasonRow, SuperBowlRow } from '../src/utils/champions';
import { withoutRoot } from './helpers/astroRoot';

const reads = vi.fn();
// no live Data API (helpers/networkGuard.ts): the /v1/meta stamp and every read the mock below leaves get an empty answer
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => reads(...a) }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => (k === 'ADMIN_PASS' ? 'test-secret' : 'test') }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));

const { BCS_TITLE_GAME_PINS, CFP_FIRST_SEASON, cfbTitleGameName, cfbTitleGames, isChampionsPath, missingSeasons, newestPlayedSeason, nflTitleGames } = await import('../src/utils/champions');
/** the capture's day, 2026-12-15: the 2025 finals are played, the 2026 ones are not */
const CAPTURED = Date.UTC(2026, 11, 15);
const { retrieveTitleGames } = await import('../src/resources/champions');
const { loadChampions } = await import('../src/routes/champions');
const { default: ChampionsPage } = await import('../src/components/history/ChampionsPage.astro');
const { default: Header } = await import('../src/components/Header.astro');
const { FLAGS } = await import('../src/utils/features');
const { onRequest } = await import('../src/middleware');
const { PREVIEW_COOKIE, mintPreviewCookie } = await import('../src/utils/preview');
const { ADMIN_COOKIE, mintAdminCookie } = await import('../src/utils/adminSession');
const { GET: sitemap } = await import('../src/pages/sitemap.xml');

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const CFB: { schedule: PostseasonRow[] } = gz('champions-cfb.json.gz');
const NFL: { schedule: SuperBowlRow[]; espn_schedule: PostseasonRow[] } = gz('champions-nfl.json.gz');

// The record: the BCS title game's winner through 2013, the CFP's from 2014 (2004's BCS title vacated in 2011, the game
// result stands); the Super Bowl's winner by the season it ends. Team names and abbreviations as ESPN spells them.
const CFB_CHAMPIONS: Record<number, string> = {
    2004: 'USC', 2005: 'Texas', 2006: 'Florida', 2007: 'LSU', 2008: 'Florida', 2009: 'Alabama', 2010: 'Auburn',
    2011: 'Alabama', 2012: 'Alabama', 2013: 'Florida State', 2014: 'Ohio State', 2015: 'Alabama', 2016: 'Clemson',
    2017: 'Alabama', 2018: 'Clemson', 2019: 'LSU', 2020: 'Alabama', 2021: 'Georgia', 2022: 'Georgia', 2023: 'Michigan',
    2024: 'Ohio State', 2025: 'Indiana',
};
const NFL_CHAMPIONS: Record<number, string> = {
    2002: 'TB', 2003: 'NE', 2004: 'NE', 2005: 'PIT', 2006: 'IND', 2007: 'NYG', 2008: 'PIT', 2009: 'NO', 2010: 'GB',
    2011: 'NYG', 2012: 'BAL', 2013: 'SEA', 2014: 'NE', 2015: 'DEN', 2016: 'NE', 2017: 'PHI', 2018: 'NE', 2019: 'KC',
    2020: 'TB', 2021: 'LAR', 2022: 'KC', 2023: 'KC', 2024: 'PHI', 2025: 'SEA',
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
// the loader's gap check reads the clock (newestPlayedSeason): every test runs on the capture's day
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(CAPTURED); });
afterEach(() => { vi.useRealTimers(); });

/** Serve each table from its fixture, recording each read. */
function serve() {
    reads.mockReset();
    reads.mockImplementation(async (src: { schema: string }, table: string) => {
        if (src.schema === 'cfb') return CFB.schedule;
        return table === 'schedule' ? NFL.schedule : NFL.espn_schedule;
    });
}
function fakeAstro(path: string) {
    const cache: unknown[] = [];
    const headers = new Headers();
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers } } as any, cache, headers };
}
const clone = <T>(rows: T[]): T[] => rows.map((r) => ({ ...r }));

describe('college: the title game per season', () => {
    const games = cfbTitleGames(CFB.schedule);
    test('exactly one per season 2004-2025, each the record\'s champion; 2026 (not played yet) has none', () => {
        expect(games.map((g) => g.season)).toEqual(Object.keys(CFB_CHAMPIONS).map(Number).sort((a, b) => b - a));
        for (const g of games) expect(g.winner.name, String(g.season)).toBe(CFB_CHAMPIONS[g.season]);
        expect(CFB.schedule.some((r) => r.season === 2026)).toBe(true);
    });
    test('the winner has the higher score, and the result is the row\'s', () => {
        for (const g of games) {
            expect(g.winner.score, String(g.season)).toBeGreaterThan(g.loser.score);
            const row = CFB.schedule.find((r) => String(r.game_id) === g.gameId)!;
            const asc = (a: number, b: number) => a - b;
            expect([row.home_points!, row.away_points!].sort(asc)).toEqual([g.winner.score, g.loser.score].sort(asc));
            expect(row.season).toBe(g.season);
        }
        expect(games.find((g) => g.season === 2025)).toMatchObject({ gameId: '401769076', game: 'CFP National Championship', winner: { id: '84', score: 27 }, loser: { name: 'Miami', score: 21 } });
    });
    test('never a semifinal or another playoff round; the CFP rows by the producer\'s round, the BCS rows by name', () => {
        const picked = new Set(games.map((g) => g.gameId));
        const otherRounds = CFB.schedule.filter((r) => r.playoff_competition === 'cfp' && r.playoff_round !== 'championship');
        expect(otherRounds.filter((r) => r.playoff_round === 'semifinal')).toHaveLength(24);
        for (const r of otherRounds) expect(picked.has(String(r.game_id)), `${r.season} ${r.playoff_round}`).toBe(false);
        for (const g of games) expect(g.game).toBe(g.season >= CFP_FIRST_SEASON ? 'CFP National Championship' : (g.season === 2004 ? 'Orange Bowl' : g.season === 2005 ? 'Rose Bowl' : 'BCS National Championship'));
        // other divisions' title games and conference championships are never picked
        for (const r of CFB.schedule.filter((x) => /championship/i.test(x.notes ?? '') && !picked.has(String(x.game_id)))) {
            expect(cfbTitleGameName(r), `${r.season} ${r.notes}`).toBeNull();
        }
    });
    test('the pins are the three BCS title games whose note does not name them', () => {
        expect(Object.keys(BCS_TITLE_GAME_PINS).map(Number)).toEqual([2004, 2005, 2007]);
        const notes = Object.entries(BCS_TITLE_GAME_PINS).map(([s, p]) => {
            const row = CFB.schedule.find((r) => String(r.game_id) === p.gameId)!;
            expect(row.season).toBe(Number(s));
            return row.notes;
        });
        expect(notes).toEqual(['ORANGE BOWL', 'The Rose Bowl Game presented by Citi', null]);
        // every other BCS season's game is named by its note, and only that one
        for (let s = 2006; s < CFP_FIRST_SEASON; s++) {
            if (BCS_TITLE_GAME_PINS[s]) continue;
            expect(CFB.schedule.filter((r) => r.season === s && /\bBCS NATIONAL CHAMPIONSHIP\b/i.test(r.notes ?? '')), String(s)).toHaveLength(1);
        }
        expect(games.find((g) => g.season === 2004)!.note).toBe('BCS title vacated in 2011 (the AP title stands)');
        expect(games.filter((g) => g.note)).toHaveLength(1);
    });
    test('no title-game row, two of them, one not final, or a tie: no row for that season, never a guess', () => {
        const without = (ids: string[]) => cfbTitleGames(CFB.schedule.filter((r) => !ids.includes(String(r.game_id)))).map((g) => g.season);
        // a season whose title game is missing gets nothing (2010's note-named game, 2007's pin, 2018's CFP final)
        expect(without(['310102483', '280070194', '401032087'])).toEqual(Object.keys(CFB_CHAMPIONS).map(Number).filter((s) => ![2010, 2007, 2018].includes(s)).sort((a, b) => b - a));
        const rows = clone(CFB.schedule);
        const at = (id: string) => rows.find((r) => String(r.game_id) === id)!;
        rows.push({ ...at('310102483'), game_id: 1 }); // a second 2010 title game
        at('401769076').completed = false; // 2025's final not final
        Object.assign(at('401677192'), { home_points: 30, away_points: 30 }); // 2024 a tie
        at('330070333').away_points = null; // 2012 a missing score
        at('400610325').completed = null; // 2014's final not marked final
        at('400852743').home_id = null; // 2015 a team without an id
        at('401331242').away_id = '333"><script>'; // 2021 an id that is not ESPN's number never reaches the page
        at('401442010').game_id = '401442010</style>'; // 2022 the same, the game's
        const seasons = cfbTitleGames(rows).map((g) => g.season);
        for (const s of [2010, 2025, 2024, 2012, 2014, 2015, 2021, 2022]) expect(seasons, String(s)).not.toContain(s);
        expect(seasons).toHaveLength(14);
        // the newest seasons too: by the capture's day 2025's final had been played
        expect(missingSeasons('cfb', cfbTitleGames(rows), 2004, CAPTURED)).toEqual([2010, 2012, 2014, 2015, 2021, 2022, 2024, 2025]);
        expect(missingSeasons('cfb', cfbTitleGames(rows), 2004, Date.UTC(2026, 0, 10))).toEqual([2010, 2012, 2014, 2015, 2021, 2022, 2024]);
        // a pinned season takes its pin only: a note naming the BCS game elsewhere in 2007 adds nothing
        const noted = clone(CFB.schedule);
        noted.find((r) => r.season === 2007 && String(r.game_id) !== '280070194')!.notes = 'ALLSTATE BCS NATIONAL CHAMPIONSHIP';
        expect(cfbTitleGames(noted).find((g) => g.season === 2007)!.gameId).toBe('280070194');
    });
});

describe('the NFL: the Super Bowl per season', () => {
    const games = nflTitleGames(NFL.espn_schedule, NFL.schedule);
    test('exactly one per season 2002-2025, each the record\'s champion, with ESPN\'s ids', () => {
        expect(games.map((g) => g.season)).toEqual(Object.keys(NFL_CHAMPIONS).map(Number).sort((a, b) => b - a));
        for (const g of games) {
            expect(g.winner.abbr, String(g.season)).toBe(NFL_CHAMPIONS[g.season]);
            expect(g.winner.score).toBeGreaterThan(g.loser.score);
            expect(g.game).toBe('Super Bowl');
        }
        expect(games[0]).toMatchObject({ season: 2025, gameId: '401772988', winner: { id: '26', name: 'Seattle Seahawks', score: 29 }, loser: { id: '17', score: 13 } });
    });
    test('never a conference championship: every pick is the nflverse SB row\'s ESPN game', () => {
        const sb = new Set(NFL.schedule.map((r) => String(r.espn)));
        expect(NFL.schedule.every((r) => r.game_type === 'SB')).toBe(true);
        for (const g of games) expect(sb.has(g.gameId)).toBe(true);
        expect(NFL.espn_schedule.length).toBeGreaterThan(games.length * 10);
    });
    test('no ESPN row, a different score there, or another nflverse game: no row', () => {
        const post = NFL.espn_schedule.filter((r) => String(r.game_id) !== '401671889'); // the 2024 Super Bowl
        expect(nflTitleGames(post, NFL.schedule).map((g) => g.season)).not.toContain(2024);
        const scored = clone(NFL.espn_schedule);
        scored.find((r) => String(r.game_id) === '401547378')!.home_points = 24; // 2023's score, changed on ESPN's side
        expect(nflTitleGames(scored, NFL.schedule).map((g) => g.season)).not.toContain(2023);
        const sbs = clone(NFL.schedule);
        sbs.find((r) => r.season === 2022)!.game_id = '2022_21_KC_CIN'; // the AFC title game's nflverse id
        expect(nflTitleGames(NFL.espn_schedule, sbs).map((g) => g.season)).not.toContain(2022);
        expect(nflTitleGames(NFL.espn_schedule, [...NFL.schedule, { ...NFL.schedule[0] }]).map((g) => g.season)).not.toContain(NFL.schedule[0].season);
        // another season on ESPN's side, a row that is not a Super Bowl, an ESPN id listed twice
        const seasoned = clone(NFL.espn_schedule);
        seasoned.find((r) => String(r.game_id) === '401438030')!.season = 2021; // the 2022 Super Bowl
        expect(nflTitleGames(seasoned, NFL.schedule).map((g) => g.season)).not.toContain(2022);
        const typed = clone(NFL.schedule);
        typed.find((r) => r.season === 2019)!.game_type = 'CON';
        expect(nflTitleGames(NFL.espn_schedule, typed).map((g) => g.season)).not.toContain(2019);
        const twice = [...NFL.espn_schedule, { ...NFL.espn_schedule.find((r) => String(r.game_id) === '401220403')! }]; // 2020's
        expect(nflTitleGames(twice, NFL.schedule).map((g) => g.season)).not.toContain(2020);
    });
    test('the score is compared as a pair: the sources may disagree on which side of a neutral-site game is home', () => {
        const flipped = clone(NFL.espn_schedule);
        const r = flipped.find((x) => String(x.game_id) === '401671889')!; // 2024: PHI 40, KC 22
        Object.assign(r, { home_id: r.away_id, home_team: r.away_team, home_abbreviation: r.away_abbreviation, home_points: r.away_points,
            away_id: r.home_id, away_team: r.home_team, away_abbreviation: r.home_abbreviation, away_points: r.home_points });
        expect(nflTitleGames(flipped, NFL.schedule).find((g) => g.season === 2024)).toMatchObject({ winner: { abbr: 'PHI', score: 40 }, loser: { abbr: 'KC', score: 22 } });
    });
});

describe('the reads and the loader', () => {
    beforeEach(() => serve());
    test('college: one strict, timed read of the postseason rows from 2004', async () => {
        await retrieveTitleGames('cfb');
        expect(reads.mock.calls).toHaveLength(1);
        const [src, table, q, ttl, strict, timeout] = reads.mock.calls[0];
        expect(src).toMatchObject({ schema: 'cfb' });
        expect(table).toBe('schedule');
        expect(q).toEqual({ season_type_id: '3', season__gte: '2004', select: expect.stringContaining('playoff_round'), limit: '50000' });
        expect([ttl, strict, timeout]).toEqual([21600, true, 8000]);
    });
    test('the NFL: nflverse\'s Super Bowls and ESPN\'s postseason from 2002', async () => {
        await retrieveTitleGames('nfl');
        const byTable = Object.fromEntries(reads.mock.calls.map((c) => [c[1], c]));
        expect(Object.keys(byTable).sort()).toEqual(['espn_schedule', 'schedule']);
        expect(byTable.schedule[2]).toMatchObject({ game_type: 'SB', season__gte: '2002', limit: '50000' });
        expect(byTable.espn_schedule[2]).toMatchObject({ season_type_id: '3', season__gte: '2002', select: expect.stringContaining('nflverse_game_id') });
        for (const c of reads.mock.calls) expect([c[0].schema, c[4], c[5]]).toEqual(['nfl', true, 8000]);
        reads.mockImplementation(async () => Array.from({ length: 50000 }, () => ({})));
        await expect(retrieveTitleGames('nfl')).rejects.toThrow('50000-row cap');
    });
    test('the loader: the league, the games, the season pages\' hold', async () => {
        for (const lg of ['cfb', 'nfl'] as const) {
            const { astro, cache } = fakeAstro(lg === 'cfb' ? '/history/champions' : '/nfl/history/champions');
            const r = await loadChampions(astro, lg) as any;
            expect(astro.locals.league).toBe(lg);
            expect(r.games).toHaveLength(lg === 'cfb' ? 22 : 24);
            expect(cache).toEqual([{ maxAge: 21600, swr: 21600, tags: [lg] }]);
        }
    });
    test('a season inside the list that no rule could pick: the rest shown, logged, held 15 minutes', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockImplementation(async () => CFB.schedule.filter((r) => String(r.game_id) !== '310102483')); // 2010's title game
        const { astro, cache } = fakeAstro('/history/champions');
        const r = await loadChampions(astro, 'cfb') as any;
        expect(r.games).toHaveLength(21);
        expect(cache).toEqual([{ maxAge: 900, swr: 0, tags: ['cfb'] }]);
        expect(err).toHaveBeenCalledWith('ERROR: the cfb champions list has no title game for 2010');
        expect(missingSeasons('cfb', cfbTitleGames(CFB.schedule), 2004, CAPTURED)).toEqual([]);
        expect(missingSeasons('nfl', nflTitleGames(NFL.espn_schedule, NFL.schedule), 2002, CAPTURED)).toEqual([]);
        // the season whose finals are being played is never missing: March 1 turns it over
        // per league: the CFP final is played by February 1, the Super Bowl by March 1
        const days = [Date.UTC(2027, 0, 20), Date.UTC(2027, 1, 1), Date.UTC(2027, 1, 28, 23), Date.UTC(2027, 2, 1)];
        expect(days.map((d) => newestPlayedSeason('cfb', d))).toEqual([2025, 2026, 2026, 2026]);
        expect(days.map((d) => newestPlayedSeason('nfl', d))).toEqual([2025, 2025, 2025, 2026]);
        // a 2026 CFP final missing in February 2027 is reported; the NFL's is not missing until March
        expect(missingSeasons('cfb', cfbTitleGames(CFB.schedule), 2004, Date.UTC(2027, 1, 10))).toEqual([2026]);
        expect(missingSeasons('nfl', nflTitleGames(NFL.espn_schedule, NFL.schedule), 2002, Date.UTC(2027, 1, 10))).toEqual([]);
    });
    test('a read that never answers fails at the 10 s deadline: unavailable, not a hung page', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        vi.useFakeTimers();
        vi.setSystemTime(CAPTURED);
        try {
            reads.mockImplementation(() => new Promise(() => {}));
            const { astro, headers } = fakeAstro('/nfl/history/champions');
            const p = loadChampions(astro, 'nfl');
            await vi.advanceTimersByTimeAsync(9_999);
            let settled = false;
            p.then(() => { settled = true; });
            await vi.advanceTimersByTimeAsync(0);
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(await p).toEqual({ unavailable: true });
            expect(headers.get('Cache-Control')).toBe('no-store');
        } finally { vi.useRealTimers(); }
    });
    test('a failed read, or an answer without a title game: unavailable, uncacheable', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        let f = fakeAstro('/history/champions');
        expect(await loadChampions(f.astro, 'cfb')).toEqual({ unavailable: true });
        expect(f.headers.get('Cache-Control')).toBe('no-store');
        reads.mockResolvedValue([]);
        f = fakeAstro('/nfl/history/champions');
        expect(await loadChampions(f.astro, 'nfl')).toEqual({ unavailable: true });
        expect(f.headers.get('Cache-Control')).toBe('no-store');
    });
});

describe('the template', () => {
    beforeEach(() => serve());
    const page = async (lg: 'cfb' | 'nfl', path: string) => {
        const r = await loadChampions(fakeAstro(path).astro, lg);
        return withoutRoot(await container.renderToString(ChampionsPage, { props: { data: r as any }, locals: { league: lg, preview: true } as App.Locals, request: new Request(`https://gameonpaper.com${path}`) }));
    };
    test('college: a row per season linking the game and both team-season pages, logos through DarkModeLogos', async () => {
        const html = await page('cfb', '/history/champions');
        expect(html).toContain('data-flag="champions"');
        expect(html).toContain('<h1 class="fs-3 m-0">College Football Champions</h1>');
        expect(html).toMatch(/aria-current="page"[^>]*>\s*Champions\s*</); // only the NFL's page is "Super Bowls"
        expect(html).not.toContain('Super Bowls');
        expect(html.match(/<tr data-season=/g)).toHaveLength(22);
        expect(html).toContain('href="/game/401769076"');
        expect(html).toContain('href="/year/2025/team/84"'); // Indiana
        expect(html).toContain('href="/year/2025/team/2390"'); // Miami, the runner-up
        expect(html).toContain('>27-21</a>');
        // in its row and in order: the champion's cell, the score, the runner-up's cell
        expect(html).toMatch(/data-season="2025">\s*<td[^>]*>2025<\/td>\s*<td class="text-left">\s*<a href="\/year\/2025\/team\/84"[\s\S]*?>27-21<\/a><\/td>\s*<td class="text-left">\s*<a href="\/year\/2025\/team\/2390"/);
        // the 2004 note in USC's (the champion's) cell, before the score
        expect(html).toMatch(/data-season="2004">[\s\S]*?team\/30"[\s\S]*?BCS title vacated in 2011 \(the AP title stands\)<\/div>\s*<\/td>\s*<td class="text-center numeral text-nowrap"><a href="\/game\/250040030"/);
        expect(html).toContain('img.team-logo-84'); // DarkModeLogos' dark-mode rule
        expect(html).toContain('>Game</th>');
        expect(html).toContain('>Orange Bowl</td>');
        expect(html).toContain('class="img-fluid team-logo-84 me-2"');
        expect(html).toContain('BCS title vacated in 2011 (the AP title stands)');
        expect(html).toContain('The BCS title game was the Orange Bowl for the 2004 season and the Rose Bowl for 2005.');
        expect(html).toContain('>georgia</span>'); // the site's lowercase Georgia (cleanTextForTeam)
        expect(html.indexOf('data-season="2025"')).toBeLessThan(html.indexOf('data-season="2004"'));
        expect(html).not.toContain('NaN');
        expect(html).not.toContain('undefined');
    });
    test('the NFL: links under /nfl, no college footnote', async () => {
        const html = await page('nfl', '/nfl/history/champions');
        expect(html).toContain('<h1 class="fs-3 m-0">Super Bowls</h1>');
        expect(html).toContain('<title>Super Bowls | Game on Paper</title>');
        expect(html).toMatch(/<li class="breadcrumb-item active"[^>]*>\s*Super Bowls\s*<\/li>/);
        expect(html).not.toContain('NFL Champions');
        expect(html.match(/<tr data-season=/g)).toHaveLength(24);
        expect(html).toContain('href="/nfl/game/401772988"');
        expect(html).toContain('href="/nfl/year/2025/team/26"');
        expect(html).toContain('>29-13</a>');
        expect(html).not.toContain('BCS');
        expect(html).not.toContain('>Game</th>'); // every row is the Super Bowl: no Game column
        expect(html).not.toContain('>Super Bowl</td>');
        expect(html).not.toContain('undefined');
    });
    test("an admin's flag override rides along on the links", async () => {
        const html = await page('cfb', '/history/champions?flags=champions:on');
        expect(html).toMatch(/href="\/game\/401769076\?[^"]*flags=champions/);
    });
});

describe('the page files', () => {
    beforeEach(() => serve());
    const PAGES = {
        'history/champions': () => import('../src/pages/history/champions.astro'),
        'nfl/history/champions': () => import('../src/pages/nfl/history/champions.astro'),
    };
    const render = async (file: keyof typeof PAGES) => {
        const { default: Page } = await PAGES[file]();
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/${file}`), locals: { preview: true } as any });
    };
    test('each league\'s page renders its own list', async () => {
        const cfb = await render('history/champions');
        expect(cfb.status).toBe(200);
        expect(await cfb.text()).toContain('College Football Champions</h1>');
        const nfl = await render('nfl/history/champions');
        expect(nfl.status).toBe(200);
        expect(await nfl.text()).toContain('href="/nfl/game/401772988"');
    });
    test('a failed read is a 503 nobody caches, never an empty page', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        reads.mockRejectedValue(new Error('503'));
        for (const [file, list] of [['history/champions', 'champions'], ['nfl/history/champions', 'Super Bowls']] as const) {
            const r = await render(file);
            expect(r.status).toBe(503);
            expect(r.headers.get('Cache-Control')).toBe('no-store');
            expect(await r.text()).toBe(`The ${list} list is temporarily unavailable. Please try again shortly.`);
        }
    });
});

describe("the pages behind 'champions'", () => {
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
    test('is public (owner 2026-12-22)', () => { expect(FLAGS.champions).toBe('on'); });
    test('isChampionsPath matches both leagues, segment-exact', () => {
        for (const p of ['/history/champions', '/history/champions/', '/nfl/history/champions']) expect(isChampionsPath(p), p).toBe(true);
        for (const p of ['/history', '/history/championsx', '/nba/history/champions', '/nfl/history', '/champions']) expect(isChampionsPath(p), p).toBe(false);
    });
    test('the public gets both pages; at preview only a preview viewer does; an admin override turns it off', async () => {
        expect(await run('/history/champions')).not.toBe('/404');
        expect(await run('/nfl/history/champions')).not.toBe('/404');
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        const was = FLAGS.champions;
        FLAGS.champions = 'preview';
        try {
            for (const p of ['/history/champions', '/nfl/history/champions']) {
                expect(await run(p), p).toBe('/404');
                expect(await run(p, preview), p).not.toBe('/404');
            }
        } finally { FLAGS.champions = was; }
        const admin = `${ADMIN_COOKIE}=${await mintAdminCookie('test-secret')}`;
        expect(await run('/history/champions?admin_view=preview&flags=champions:off', admin)).toBe('/404');
    });
    test('the gate reads the path the router does: a trailing slash, the /preview surface, the flag off', async () => {
        const preview = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        expect(await run('/preview/history/champions', preview)).toBe('/history/champions');
        expect(await run('/preview/nfl/history/champions', preview)).toBe('/nfl/history/champions');
        expect(await run('/preview/history/champions')).toBe('never-called'); // no cookie: bounced to the public path
        const was = FLAGS.champions;
        FLAGS.champions = 'off';
        try {
            expect(await run('/history/champions', preview)).toBe('/404');
            expect(await run('/history/champions/')).toBe('/404');
            expect(await run('/nfl/history/champions/')).toBe('/404');
            expect(await run('/preview/nfl/history/champions', preview)).toBe('/404');
        } finally { FLAGS.champions = was; }
    });
    test('the Seasons menu lists the page while the flag is public, and not when it is off', async () => {
        for (const [lg, href, label] of [['cfb', '/history/champions', 'Champions'], ['nfl', '/nfl/history/champions', 'Super Bowls']] as const) {
            const off = await container.renderToString(Header, { locals: { league: lg, preview: true, flagOverrides: { champions: false } } as any });
            expect(off).not.toContain('/history/champions');
            expect(off).not.toContain('>History</h6>');
            const pub = await container.renderToString(Header, { locals: { league: lg } as any });
            expect(pub).toContain(`href="${href}" id="nav-champions">${label}</a>`);
        }
    }, 60_000);
    test('the sitemap carries both pages while the flag is public', async () => {
        const xml = async () => ((sitemap as any)({} as any) as Response).text();
        const body = await xml();
        expect(body).toContain('<loc>https://gameonpaper.com/history/champions</loc>');
        expect(body).toContain('/nfl/history/champions</loc>');
        const was = FLAGS.champions;
        FLAGS.champions = 'preview';
        try { expect(await xml()).not.toContain('/history/champions'); } finally { FLAGS.champions = was; }
    });
});
