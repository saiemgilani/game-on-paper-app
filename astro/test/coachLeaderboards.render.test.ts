import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { numericValue, type CoachRow } from '../src/utils/coaches';
import { CURRENT_YEAR, METRIC_YEAR } from '../src/utils/constants';

// The head-coach boards rendered with the real 2024 builder rows
// (fixtures/nfl-coaches-2024.json). The SDV client is mocked -- the tables are
// not on the Data API yet -- so this pins the RENDER contract: copy per league,
// league-prefixed team links and logos, column-header sort links, the plays
// divider, and the empty state.
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-coaches-2024.json', import.meta.url)).toString()) as {
    team_tendencies: CoachRow[]; coach_tendencies: CoachRow[]; coach_careers: CoachRow[];
};

// per-test control of what the mocked client returns
const feed = { season: fx.coach_tendencies as CoachRow[], careers: fx.coach_careers as CoachRow[], fbs: [] as CoachRow[], calls: [] as any[], bySeason: {} as Record<number, CoachRow[]> };

vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveCoachTendencies: async (req: any) => { feed.calls.push(['coach_tendencies', req]); return feed.bySeason[req.season] ?? feed.season; },
    retrieveCoachCareers: async (req: any) => { feed.calls.push(['coach_careers', req]); return feed.careers; },
    retrieveTeamTendencies: async () => fx.team_tendencies,
    retrieveTeamSummaries: async (req: any) => { feed.calls.push(['team_summaries', req]); return feed.fbs; },
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function renderBoard(league: 'cfb' | 'nfl', board: string, opts: { season?: number; metric?: string; dir?: 'asc' | 'desc'; seasonView?: 'current'; preview?: boolean; flagOverrides?: Record<string, boolean> } = {}) {
    const { default: Page } = await import('../src/components/leaderboards/CoachLeaderboardPage.astro');
    const prefix = league === 'nfl' ? '/nfl' : '';
    const path = opts.season === undefined ? `${prefix}/coaches/${board}` : `${prefix}/year/${opts.season}/coaches/${board}`;
    return container.renderToString(Page, {
        props: { season: opts.season, board, metric: opts.metric ?? '', dir: opts.dir, ...(opts.seasonView ? { seasonView: opts.seasonView } : {}) },
        request: new Request(`https://gameonpaper.com${path}`),
        // the boards are behind the 'coaches' flag, so the only viewer who reaches
        // one holds the preview cookie -- render as that viewer (header entry included)
        locals: renderLocals({ league, preview: opts.preview ?? true, ...(opts.flagOverrides ? { flagOverrides: opts.flagOverrides } : {}) }),
    });
}

// live game-context rows (fixtures/coach-situations.json)
const sx = JSON.parse(readFileSync(new URL('./fixtures/coach-situations.json', import.meta.url)).toString()) as Record<string, CoachRow[]>;

describe('situations board (coach-situations)', () => {
    const headers = (html: string) => [...html.matchAll(/<abbr title="([^"]+)">([^<]+)<\/abbr><\/a>/g)].map((m) => [m[2], m[1]]);

    test('both flags on: CFB careers render the columns in declaration order with hovers, sorted by one-score win %', async () => {
        const saved = feed.careers;
        feed.careers = sx.cfb_coach_careers;
        feed.calls = [];
        try {
            const html = await renderBoard('cfb', 'situations');
            const { COACH_BOARDS } = await import('../src/utils/coaches');
            expect(headers(html).map((h) => h[0])).toEqual(COACH_BOARDS.situations.columns.map((c) => c.label));
            expect(headers(html)[0][1]).toMatch(/12 days after/);
            expect(html).toContain('data-sort="win_rate_one_score_game"');
            expect(html).toMatch(/<option value="\/coaches\/situations" selected[^>]*>Situations<\/option>/);
            expect(html).toContain('>vs Ranked</abbr>');
            // the caption names the default sort's floor
            expect(html).toContain('So are coaches with fewer than 15 one-score games, the situation the board is sorted by.');
            expect(html).toContain('A situation shows the record (wins–losses) and the share won; losses are games not won.');
            // a college game cannot end tied, so the CFB caption does not mention ties
            expect(html).not.toContain('a tie counts');
            expect(feed.calls[0][1].columns).toEqual(expect.arrayContaining(['games_vs_ranked', 'win_rate_one_score_game', 'games_one_score_game', 'games_opener', 'games_after_bye']));
            // rank 1 is the best one-score record among coaches with 15+ one-score games and the plays floor
            const eligible = sx.cfb_coach_careers.filter((r) => (numericValue(r, 'plays') ?? 0) >= 1500 && (numericValue(r, 'games_one_score_game') ?? 0) >= 15);
            const top = byTop(eligible, 'win_rate_one_score_game');
            const rows = html.split('<tr').slice(2);
            expect(rows[0]).toContain(`<strong>${top.coach}</strong>`);
            const g = numericValue(top, 'games_one_score_game') as number;
            const w = numericValue(top, 'wins_one_score_game') as number;
            expect(rows[0]).toContain(`>${w}–${g - w} · ${((numericValue(top, 'win_rate_one_score_game') as number) * 100).toFixed(1)}%</td>`);
            // the 8–1 two-season record that used to lead sits under the divider
            const [above, below] = html.split('coach-partial-divider');
            expect(above).not.toContain('<strong>Sherrone Moore</strong>');
            expect(below).toContain('<strong>Sherrone Moore</strong>');
            expect(below).toMatch(/Sherrone Moore[\s\S]*?>8–1 · 88\.9%<\/td>/);
        } finally {
            feed.careers = saved;
        }
    }, 60_000);

    test('a career rate is shaded only among coaches with 5+ games in its own situation', async () => {
        const saved = feed.careers;
        feed.careers = sx.cfb_coach_careers;
        try {
            const html = await renderBoard('cfb', 'situations');
            const { COACH_BOARDS } = await import('../src/utils/coaches');
            const at = COACH_BOARDS.situations.columns.findIndex((c) => c.key === 'win_rate_opener');
            // the board's metric cells, in column order, for one coach's row (a record cell also carries text-nowrap)
            const cells = (coach: string) => {
                const row = html.split('<tr').find((r) => r.includes(`<strong>${coach}</strong>`))!;
                return [...row.matchAll(/<td class="text-center ([^"]*)" colspan="1">/g)].map((m) => m[1].replace('text-nowrap', '').trim()).slice(-COACH_BOARDS.situations.columns.length);
            };
            // ranked on one-score games, but too few openers to have his opener record shaded
            const ranked = sx.cfb_coach_careers.filter((r) => (numericValue(r, 'plays') ?? 0) >= 1500 && (numericValue(r, 'games_one_score_game') ?? 0) >= 15);
            const few = ranked.filter((r) => (numericValue(r, 'games_opener') ?? 0) < 5 && numericValue(r, 'win_rate_opener') !== null);
            expect(few.length).toBeGreaterThan(0);
            for (const r of few) expect(cells(String(r.coach))[at]).toBe('');
            // the best opener record among coaches with 5+ openers still gets the top shade
            const best = byTop(ranked.filter((r) => (numericValue(r, 'games_opener') ?? 0) >= 5), 'win_rate_opener');
            expect(cells(String(best.coach))[at]).toMatch(/hulk-bg-level-9/);
        } finally {
            feed.careers = saved;
        }
    }, 60_000);

    test('the /nfl twin has no vs-ranked header and never selects a vs-ranked column; 0 openers is a dash under the divider', async () => {
        const saved = feed.careers;
        feed.careers = sx.nfl_coach_careers;
        feed.calls = [];
        try {
            const html = await renderBoard('nfl', 'situations', { metric: 'win_rate_opener' });
            expect(html).not.toMatch(/vs Ranked/);
            expect(feed.calls[0][1].columns.some((c: string) => c.includes('vs_ranked'))).toBe(false);
            expect(html).toContain('data-sort="win_rate_opener"');
            expect(html).toContain('or fewer than 5 openers: shown, not ranked');
            expect(html).toContain('So are coaches with fewer than 5 openers, the situation the board is sorted by.');
            // the tables carry no ties: an NFL tie is a game not won, and the caption says where it went
            expect(html).toContain('A situation shows the wins out of its games and the share won; a tie is not a win.');
            expect(html).not.toContain('losses are games not won');
            const callahan = html.split('<tr').find((r) => r.includes('<strong>Bill Callahan</strong>'))!;
            expect(callahan).toMatch(/class="coach-partial( coach-more)?"/);
            // no opener: his Openers record is a dash, never "0–0" or 0.0%
            const { COACH_BOARDS } = await import('../src/utils/coaches');
            const at = COACH_BOARDS.situations.columns.findIndex((c) => c.key === 'win_rate_opener');
            const texts = [...callahan.matchAll(/<td class="text-center[^"]*" colspan="1">([^<]*)<\/td>/g)].map((m) => m[1]);
            expect(texts.slice(-3)[at]).toBe('—');
            expect(callahan).not.toContain('0–0');
        } finally {
            feed.careers = saved;
        }
    }, 60_000);

    test('a CFB season ranks only coaches with at least three games in the sorted one-score situation', async () => {
        const saved = feed.season;
        // give the first row no one-score game, as the producer writes it
        const [first, ...rest] = sx.cfb_coach_tendencies_2025;
        feed.season = [{ ...first, games_one_score_game: 0, wins_one_score_game: 0, win_rate_one_score_game: null }, ...rest];
        try {
            const html = await renderBoard('cfb', 'situations', { season: 2025 });
            expect(html).toContain('or fewer than 3 one-score games: shown, not ranked');
            expect(html).toContain('So are coaches with fewer than 3 one-score games, the situation the board is sorted by.');
            expect(html).toContain('data-sort="win_rate_one_score_game"');
            const row = html.split('<tr').find((r) => r.includes(`<strong>${first.coach}</strong>`))!;
            expect(row).toMatch(/class="coach-partial( coach-more)?"/);
            expect(row).not.toContain('0–0');
            // a 1-0 season sits under the divider
            const [above] = html.split('coach-partial-divider');
            const ones = rest.filter((r) => (numericValue(r, 'games_one_score_game') ?? 0) < 3);
            expect(ones.length).toBeGreaterThan(0);
            for (const r of ones) expect(above).not.toContain(`<strong>${r.coach}</strong>`);
            // the opener sort keeps the board's one-game season floor
            const opener = await renderBoard('cfb', 'situations', { season: 2025, metric: 'win_rate_opener' });
            expect(opener).toContain('So are coaches with no openers, the situation the board is sorted by.');
        } finally {
            feed.season = saved;
        }
    }, 60_000);

    test('no Plays column, a sticky coach column, and the top 50 rows with the rest behind "Show all"', async () => {
        const saved = feed.careers;
        feed.careers = sx.cfb_coach_careers;
        try {
            const html = await renderBoard('cfb', 'situations');
            const head = html.slice(html.indexOf('<thead>'), html.indexOf('</thead>'));
            expect(head).not.toContain('>Plays</abbr>');
            // Rk, Head Coach, Teams, Seasons + 6 stat columns = 10 header cells
            expect((head.match(/<th /g) ?? []).length).toBe(10);
            expect(html).toContain('coach-board-sticky');
            expect(head).toContain('<th class="text-left text-nowrap coach-name-cell" colspan="1">Head Coach</th>');
            // the container render leaves out component CSS: pin the rules in the component's source
            const css = readFileSync(new URL('../src/components/leaderboards/CoachLeaderboardTable.astro', import.meta.url)).toString();
            expect(css).toMatch(/\.coach-board-sticky \.coach-name-cell \{ position: sticky; left: 0;[^}]*background-color/);
            expect(css).toMatch(/\.coach-paged:has\(\.coach-show-all-toggle:not\(:checked\)\) tr\.coach-more \{ display: none; \}/);
            // every row is server-rendered; past the 50th they carry coach-more
            const body = html.slice(html.indexOf('<tbody>'), html.indexOf('</tbody>'));
            const dataRows = [...body.matchAll(/<tr( class="([^"]*)")?>/g)].filter((m) => !(m[2] ?? '').includes('coach-partial-divider'));
            expect(dataRows.length).toBe(sx.cfb_coach_careers.length);
            expect(dataRows.slice(0, 50).every((m) => !(m[2] ?? '').includes('coach-more'))).toBe(true);
            expect(dataRows.slice(50).every((m) => (m[2] ?? '').includes('coach-more'))).toBe(true);
            expect(html).toContain('coach-paged');
            expect(html).toContain('<input type="checkbox" class="visually-hidden coach-show-all-toggle" id="coach-show-all">');
            expect(html).toContain(`Show all ${sx.cfb_coach_careers.length} coaches`);
        } finally {
            feed.careers = saved;
        }
    }, 60_000);

    test('the other boards keep Plays, plain rows, no sticky column and no paging', async () => {
        const saved = feed.careers;
        feed.careers = sx.cfb_coach_careers.map((r) => ({ ...r, sec_per_play: 25 }));
        try {
            const html = await renderBoard('cfb', 'pace');
            expect(html).toContain('>Plays</abbr>');
            expect(html).not.toContain('coach-board-sticky');
            expect(html).not.toContain('coach-name-cell');
            expect(html).not.toContain('coach-more');
            expect(html).not.toContain('coach-show-all-toggle"');
            expect(html).toContain('<th class="text-left text-nowrap" colspan="1">Head Coach</th>');
        } finally {
            feed.careers = saved;
        }
    }, 60_000);

    test('coach-situations off (override): the board select does not list it, other boards unchanged', async () => {
        const html = await renderBoard('nfl', 'tendencies', { season: 2024, preview: false, flagOverrides: { 'coach-situations': false } });
        expect(html).not.toContain('Situations');
        expect(html).not.toContain('/coaches/situations');
        expect(html).toContain('value="/nfl/year/2024/coaches/defense"');
        const on = await renderBoard('nfl', 'tendencies', { season: 2024 });
        expect(on).toContain('value="/nfl/year/2024/coaches/situations"');
    }, 60_000);
});

const byTop = (rows: CoachRow[], key: string, lowerIsBetter = false) =>
    [...rows].sort((a, b) => ((numericValue(a, key) as number) - (numericValue(b, key) as number)) * (lowerIsBetter ? 1 : -1))[0];

describe('NFL season board', () => {
    test('fourth downs: NFL copy, prefixed team links, NFL logos, the go-rate leader ranked 1', async () => {
        feed.calls = [];
        const html = await renderBoard('nfl', 'fourth-downs', { season: 2024 });
        expect(html).toContain('2024 NFL Head Coach Fourth Down Decisions: Go Rate and Model Agreement');
        expect(html).toContain('<title>2024 NFL Head Coach Fourth Down Aggressiveness: Go Rate vs the Model | Game on Paper</title>');
        // the coach tables pool the playoffs (a 2024 row carries 18-21 games), unlike team_summaries
        expect(html).toContain('Regular season and playoffs');
        expect(html).not.toContain('Regular season games only');
        expect(html).not.toContain('FBS');
        expect(html).toContain('head coaches per the nflverse schedule');
        expect(html).not.toContain('game rosters');
        expect(feed.calls.map((c) => c[0])).not.toContain('team_summaries');
        // 32 head coaches, every one over the 300-play floor: no divider
        expect((html.match(/<tr>/g) ?? []).length).toBeGreaterThanOrEqual(32);
        expect(html).not.toContain('coach-partial-divider');
        // team links and logos carry the league
        expect(html).toContain('href="/nfl/year/2024/team/12"');
        expect(html).toContain('teamlogos/nfl/500/kc.png');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html).not.toMatch(/href="\/year\/2024\/team\//);
        // rank 1 is the coach who went for it most often; the row shows the coach and 1 decimal pct
        const top = byTop(fx.coach_tendencies, 'go_rate');
        const rows = html.split('<tr').slice(2); // header row first
        expect(rows[0]).toContain(`<strong>${top.coach}</strong>`);
        expect(rows[0]).toContain(`${((numericValue(top, 'go_rate') as number) * 100).toFixed(1)}%`);
        expect(rows[0]).toMatch(/<td class="text-right"[^>]*>1</);
        // the sorted column shows its arrow; WP left per decision is a percent of one
        // game's win probability, the season total is points and carries no % sign
        expect(html).toContain('data-sort="go_rate"');
        expect(html).toContain('href="?sort=fourth_wp_left_per_decision"');
        expect(html).toContain(`${(numericValue(top, 'fourth_wp_left_per_decision') as number).toFixed(1)}%`);
        expect(html).not.toMatch(/\d{3,}\.\d%/); // a total rendered as a percent would read "150.3%"
        // canonical + JSON-LD dataset url carry the league prefix
        expect(html).toContain('gameonpaper.com/nfl/year/2024/coaches/fourth-downs');
        expect(html).toContain('"@type":"Dataset"');
        expect(html).toContain('fourth-down agreement rate');
        // the resource was asked for exactly this board's columns
        expect(feed.calls[0][0]).toBe('coach_tendencies');
        expect(feed.calls[0][1]).toMatchObject({ season: 2024, league: 'nfl' });
        expect(feed.calls[0][1].columns).toContain('go_rate');
        expect(feed.calls[0][1].columns).not.toContain('sec_per_play');
    }, 60_000);

    test('pace: sorted ascending by seconds per play with a lowest-first rank, and ?sort switches the column', async () => {
        const html = await renderBoard('nfl', 'pace', { season: 2024 });
        const top = byTop(fx.coach_tendencies, 'sec_per_play', true);
        const rows = html.split('<tr').slice(2);
        expect(rows[0]).toContain(`<strong>${top.coach}</strong>`);
        expect(html).toContain('bi bi-arrow-up');
        expect(html).toContain('Seconds per Play');
        const sorted = await renderBoard('nfl', 'pace', { season: 2024, metric: 'plays_per_game' });
        expect(sorted).toContain('data-sort="plays_per_game"');
        const topPlays = byTop(fx.coach_tendencies, 'plays_per_game');
        expect(sorted.split('<tr').slice(2)[0]).toContain(`<strong>${topPlays.coach}</strong>`);
        // an unknown ?sort falls back to the default rather than an empty table
        const bogus = await renderBoard('nfl', 'pace', { season: 2024, metric: 'go_rate' });
        expect(bogus).toContain('data-sort="sec_per_play"');
    }, 60_000);

    test('season picker keeps a supported order and headings name the next action', async () => {
        const html = await renderBoard('nfl', 'tendencies', { season: 2024, metric: 'pass_rate', dir: 'asc' });
        expect(html).toContain('/nfl/year/2023/coaches/tendencies?sort=pass_rate&amp;dir=asc"');
        expect(html).toContain('/nfl/coaches/tendencies?sort=pass_rate&amp;dir=asc"');
        expect(html).toContain('/nfl/coaches/tendencies?view=seasons&amp;sort=pass_rate&amp;dir=asc"');
        expect(html).toContain('aria-label="Pass Rate, sort descending"');
        const reverse = await renderBoard('nfl', 'efficiency', { season: 2024, dir: 'asc' });
        expect(reverse).toContain('/nfl/coaches/efficiency?dir=asc"');
        const unavailable = await renderBoard('nfl', 'fourth-downs', { season: 2024, metric: 'fourth_wp_left' });
        expect(unavailable).toContain('/nfl/coaches/fourth-downs?view=seasons"');
        expect(unavailable).not.toContain('view=seasons&amp;sort=fourth_wp_left');
    });

    test("'coach-sort-dir': a second click turns the board round; rank 1 and the shading stay with the best; off, ?dir= is ignored", async () => {
        const off = { flagOverrides: { 'coach-sort-dir': false } };
        const ranked = (html: string) => html.slice(html.indexOf('<tbody')).split('coach-partial-divider')[0].split('<tr').slice(1)
            .filter((r) => r.includes('<strong>')).map((r) => ({ coach: r.match(/<strong>([^<]+)</)![1], rk: r.match(/<td class="text-right"[^>]*>([^<]*)</)![1], shades: r.match(/hulk-bg-level-\d/g) ?? [] }));
        const header = (html: string, key: string) => html.match(new RegExp(`<th class="text-center" colspan="1"([^>]*)>\\s*<a class="[^"]*" href="([^"]*sort=${key}[^"]*)"`))!.slice(1);

        const table = (html: string) => html.slice(html.indexOf('<div class="table-responsive"'), html.lastIndexOf('</table>')); // aria-sort is also a word in the page's scripts
        const plain = await renderBoard('nfl', 'efficiency', { season: 2024, ...off });
        expect(await renderBoard('nfl', 'efficiency', { season: 2024, dir: 'asc', ...off })).toBe(plain);
        expect(table(plain)).not.toContain('aria-sort');
        expect(plain).not.toContain('coach-sort-dir');
        const sort = plain.match(/data-sort="(\w+)"/)![1];

        // on, as it opens: the same rows and ranks, and the sorted heading asks for the other way
        const down = await renderBoard('nfl', 'efficiency', { season: 2024 });
        expect(ranked(down)).toEqual(ranked(plain));
        expect(header(down, sort)).toEqual([' aria-sort="descending" data-flag="coach-sort-dir"', `?sort=${sort}&amp;dir=asc`]);
        expect(table(down).match(/aria-sort=/g)).toHaveLength(1);

        const up = await renderBoard('nfl', 'efficiency', { season: 2024, dir: 'asc' });
        expect(ranked(up).length).toBeGreaterThan(20);
        const key = (r: { coach: string }) => r.coach;
        // each coach keeps the rank and the shades; the last rank leads
        expect([...ranked(up)].sort((a, b) => key(a).localeCompare(key(b)))).toEqual([...ranked(down)].sort((a, b) => key(a).localeCompare(key(b))));
        expect(ranked(up).at(-1)!.rk).toBe('1');
        expect(ranked(up)[0].coach).toBe(ranked(down).at(-1)!.coach);
        expect(header(up, sort)).toEqual([' aria-sort="ascending" data-flag="coach-sort-dir"', `?sort=${sort}`]);
        expect(up).toContain('bi bi-arrow-up');

        // the opt-out of the early-season view stays on the link
        const current = await renderBoard('nfl', 'efficiency', { season: 2024, seasonView: 'current' });
        expect(header(current, sort)[1]).toBe(`?sort=${sort}&amp;season_view=current&amp;dir=asc`);

        // low is best for this one, but it opens on the coaches who went most
        const kick = 'go_rate_when_model_says_kick';
        const most = await renderBoard('nfl', 'fourth-downs', { season: 2024, metric: kick });
        const least = await renderBoard('nfl', 'fourth-downs', { season: 2024, metric: kick, ...off });
        expect(ranked(least)[0].rk).toBe('1');
        expect(ranked(most).at(-1)!.rk).toMatch(/^(T-)?1$/);
        expect(most).toContain('bi bi-arrow-down');
        expect(header(most, kick)[1]).toBe(`?sort=${kick}&amp;dir=asc`);
    }, 60_000);

    test('navigation: every board, the careers link, the season select, and the header entry', async () => {
        const html = await renderBoard('nfl', 'tendencies', { season: 2024 });
        for (const b of ['pace', 'tendencies', 'efficiency', 'scoring', 'fourth-downs', 'defense']) {
            expect(html).toContain(`value="/nfl/year/2024/coaches/${b}"`);
        }
        expect(html).toContain('value="/nfl/coaches/tendencies"');
        expect(html).toContain('value="/nfl/year/2023/coaches/tendencies"');
        if (METRIC_YEAR != CURRENT_YEAR) {
            expect(html).not.toContain(`value="/nfl/year/${CURRENT_YEAR}/coaches/tendencies"`); // the current season redirects
        } else {
            expect(html).toContain(`value="/nfl/year/${CURRENT_YEAR}/coaches/tendencies"`); // the current season should not redirect
        }
        // the shared header offers the coach boards to every page
        expect(html).toContain('Head Coaches');
        expect(html).toContain(`href="/nfl/year/${METRIC_YEAR}/coaches/pace"`);
        expect(html).toContain('href="/nfl/coaches/pace"');
        // situation-neutral column with its hover
        expect(html).toContain('Neutral Pass Rate');
        expect(html).toContain('win probability between 20% and 80%');
    }, 60_000);
});

describe('careers board', () => {
    test('teams and season spans instead of a logo, interim stints under the divider, unranked', async () => {
        const html = await renderBoard('nfl', 'efficiency');
        expect(html).toContain('NFL Head Coach Career Offensive Efficiency: EPA per Play');
        expect(html).toContain('<th class="text-left text-nowrap" colspan="1">Teams</th>');
        expect(html).toContain('2023–2024 (2)');
        expect(html).not.toContain('teamlogos/');
        expect(html).toContain('coach-partial-divider');
        expect(html).toContain('Fewer than 1500 plays');
        const [above, below] = html.split('coach-partial-divider');
        expect(above).toContain('<strong>Andy Reid</strong>');
        expect(below).toContain('<strong>Giff Smith</strong>');
        expect(above).not.toContain('<strong>Giff Smith</strong>');
        // the partial rows carry a dash for a rank, never a number
        expect(below).toMatch(/<td class="text-right text-muted" colspan="1">—<\/td>/);
        // links back to the season boards
        expect(html).toContain('value="/nfl/year/2025/coaches/efficiency"');
        expect(html).toContain('gameonpaper.com/nfl/coaches/efficiency');
        // the Dataset's coverage is what the rows span, not the league's season range
        expect(html).toContain('"temporalCoverage":"2023/2024"');
        expect(html).not.toContain('2002/2025');
    }, 60_000);

    test('with no career rows the Dataset claims no coverage at all', async () => {
        const saved = feed.careers;
        feed.careers = [];
        try {
            const html = await renderBoard('cfb', 'pace');
            expect(html).toContain('No head coach data yet');
            expect(html).toContain('"@type":"Dataset"');
            expect(html).not.toContain('temporalCoverage');
        } finally {
            feed.careers = saved;
        }
    }, 60_000);
});

describe('college twin and the empty state', () => {
    test('/year/2024/coaches/defense stays college: unprefixed links, ncaa logos, FBS copy', async () => {
        const html = await renderBoard('cfb', 'defense', { season: 2024 });
        expect(html).toContain('2024 College Football Head Coach Defense: EPA per Play Allowed');
        expect(html).toContain('href="/year/2024/team/12"');
        expect(html).toContain('teamlogos/ncaa/500/12.png');
        expect(html).toMatch(/<img class="team-logo-12 me-2" width="20" height="20"[^>]* alt=""[^>]*>[^<]+<\/a>/);
        expect(html).not.toContain('href="/nfl/');
        // the tendency tables count every game, and CFB coaches come from CFBD, not ESPN
        expect(html).not.toContain('FBS vs FBS');
        expect(html).toContain('Includes all games (including bowls/CFP and those against FCS opponents).');
        expect(html).toContain('>CFBD</a>');
        expect(html).not.toContain('game rosters');
        // a defense board ranks lowest-first
        expect(html).toContain('bi bi-arrow-up');
        const top = byTop(fx.coach_tendencies, 'def_epa_per_play', true);
        expect(html.split('<tr').slice(2)[0]).toContain(`<strong>${top.coach}</strong>`);
    }, 60_000);

    test('a season the tables lack renders the empty note, not an empty table', async () => {
        const saved = feed.season;
        feed.season = [];
        try {
            const html = await renderBoard('cfb', 'pace', { season: 2004 });
            expect(html).toContain('No head coach data for the 2004 season yet');
            expect(html).not.toContain('<table');
            expect(html).toContain('2004 College Football Head Coach Pace');
        } finally {
            feed.season = saved;
        }
    }, 60_000);

    test('a null pace value renders as a dash', async () => {
        const saved = feed.season;
        feed.season = fx.coach_tendencies.map((r, i) => (i === 0 ? { ...r, sec_per_play: null, pace_coverage: 0 } : r));
        try {
            const html = await renderBoard('nfl', 'pace', { season: 2024 });
            const rows = html.split('<tr').slice(2);
            // the null row sorts last among the ranked rows and shows the dash
            const nullRow = rows.find((r) => r.includes(`<strong>${fx.coach_tendencies[0].coach}</strong>`))!;
            expect(nullRow).toContain('>—</td>');
            expect(nullRow).toContain('0.0%');
            expect(rows.indexOf(nullRow)).toBe(31);
        } finally {
            feed.season = saved;
        }
    }, 60_000);
});

describe('wave-2 board fixes', () => {
    test('a CFB season board names the FBS teams it has no head coach row for', async () => {
        const saved = feed.fbs;
        // fixture team 12 has a coach row; 99 and 213 (LSU, Penn State) changed coach mid-season
        feed.fbs = [
            { team_id: 12, pos_team: 'Arizona', season: 2024 },
            { team_id: 213, pos_team: 'Penn State', season: 2024 },
            { team_id: 99, pos_team: 'LSU', season: 2024 },
            // a fallback season's row never lands in this season's note
            { team_id: 57, pos_team: 'Florida', season: 2023 },
        ];
        feed.calls = [];
        try {
            const html = await renderBoard('cfb', 'efficiency', { season: 2024 });
            expect(html).toMatch(/A season counts for a head coach only when he led at least 80% of the team(&#39;|')s games\. Not listed: LSU, Penn State\./);
            expect(html).not.toContain('Florida');
            expect(feed.calls.find((c) => c[0] === 'team_summaries')?.[1]).toMatchObject({ season: 2024 });
            // careers: the rule, no list
            const careers = await renderBoard('cfb', 'efficiency');
            expect(careers).toContain('at least 80% of the team');
            expect(careers).not.toContain('Not listed');
        } finally {
            feed.fbs = saved;
        }
    }, 60_000);

    test('third downs over expected is a rate per 100, read from the count and the opportunities', async () => {
        feed.calls = [];
        const html = await renderBoard('nfl', 'efficiency', { season: 2024, metric: 'third_down_over_expected_rate' });
        expect(html).toContain('data-sort="third_down_over_expected_rate"');
        const cols = feed.calls.find((c) => c[0] === 'coach_tendencies')![1].columns;
        expect(cols).toEqual(expect.arrayContaining(['third_down_over_expected', 'third_down_opportunities']));
        expect(cols).not.toContain('third_down_over_expected_rate');
        const top = [...fx.coach_tendencies].sort((a, b) => rate(b) - rate(a))[0];
        const row = html.split('<tr').slice(2)[0];
        expect(row).toContain(`<strong>${top.coach}</strong>`);
        expect(row).toContain(`>${rate(top).toFixed(1)}</td>`);
    }, 60_000);

    test('style boards are unshaded; quality boards keep the green-purple ramp', async () => {
        for (const board of ['tendencies', 'pace']) {
            const html = await renderBoard('nfl', board, { season: 2024 });
            expect(html, board).not.toContain('hulk-bg-level');
        }
        const fourth = await renderBoard('nfl', 'fourth-downs', { season: 2024 });
        expect(fourth).toContain('hulk-bg-level');
        const efficiency = await renderBoard('nfl', 'efficiency', { season: 2024 });
        expect(efficiency).toContain('hulk-bg-level');
    }, 60_000);
});

const rate = (r: CoachRow) => 100 * (numericValue(r, 'third_down_over_expected') as number) / (numericValue(r, 'third_down_opportunities') as number);

describe('nfl page files render the shared component as NFL', () => {
    test('/nfl/year/2024/coaches/fourth-downs', async () => {
        const { default: Page } = await import('../src/pages/nfl/year/[year]/coaches/[board].astro');
        const html = await container.renderToString(Page, {
            params: { year: '2024', board: 'fourth-downs' },
            request: new Request('https://gameonpaper.com/nfl/year/2024/coaches/fourth-downs'),
            locals: renderLocals({ preview: true }),
        });
        expect(html).toContain('2024 NFL Head Coach Fourth Down Decisions');
        expect(html).toContain('href="/nfl/year/2024/team/12"');
        expect(html).not.toMatch(/href="\/year\/2024\/team\//);
    }, 60_000);

    test('/nfl/coaches/pace', async () => {
        const { default: Page } = await import('../src/pages/nfl/coaches/[board].astro');
        const html = await container.renderToString(Page, {
            params: { board: 'pace' },
            request: new Request('https://gameonpaper.com/nfl/coaches/pace'),
            locals: renderLocals({ preview: true }),
        });
        expect(html).toContain('NFL Head Coach Career Pace: Seconds per Play');
        expect(html).toContain(`href="/nfl/year/${METRIC_YEAR}/coaches/pace"`);
    }, 60_000);

    test('/year/2024/coaches/pace stays college', async () => {
        const { default: Page } = await import('../src/pages/year/[year]/coaches/[board].astro');
        const html = await container.renderToString(Page, {
            params: { year: '2024', board: 'pace' },
            request: new Request('https://gameonpaper.com/year/2024/coaches/pace'),
            locals: renderLocals({ preview: true }),
        });
        expect(html).toContain('2024 College Football Head Coach Pace');
        expect(html).toContain('href="/year/2024/team/12"');
        expect(html).not.toContain('href="/nfl/');
    }, 60_000);
});

describe('the current season Situations board early in the year', () => {
    const PREV = CURRENT_YEAR - 1;
    // an early-season table: every coach under the 300-play floor but `n` of them
    const sparse = (rows: CoachRow[], n: number) => rows.map((r, i) => (i < n
        ? { ...r, season: CURRENT_YEAR, plays: 320, games_one_score_game: 3, wins_one_score_game: 2, win_rate_one_score_game: 2 / 3 }
        : { ...r, season: CURRENT_YEAR, plays: 180 }));
    async function withSeasons<T>(bySeason: Record<number, CoachRow[]>, body: () => Promise<T>): Promise<T> {
        feed.bySeason = bySeason;
        feed.calls = [];
        try {
            return await body();
        } finally {
            feed.bySeason = {};
        }
    }
    const canonical = (html: string) => html.match(/<link rel="canonical" href="([^"]+)">/)?.[1];
    const seasonsAsked = () => feed.calls.filter((c) => c[0] === 'coach_tendencies').map((c) => c[1].season);

    test(`under ten ranked coaches the board shows last season, says so, links to the sparse one and canonicalises to last season`, async () => {
        const html = await withSeasons({ [CURRENT_YEAR]: sparse(sx.cfb_coach_tendencies_2025, 4), [PREV]: sx.cfb_coach_tendencies_2025 }, () => renderBoard('cfb', 'situations', { season: CURRENT_YEAR }));
        expect(seasonsAsked()).toEqual([CURRENT_YEAR, PREV]);
        expect(html).toContain(`Early in ${CURRENT_YEAR}, only 4 coaches have the 300 plays and 3 one-score games a rank needs, so this shows ${PREV}.`);
        expect(html).toContain(`<a href="/year/${CURRENT_YEAR}/coaches/situations?season_view=current">See ${CURRENT_YEAR} so far →</a>`);
        expect(canonical(html)).toBe(`https://gameonpaper.com/year/${PREV}/coaches/situations`);
        expect(html).toContain(`${PREV} CFB Head Coaches: Situations`);
        expect(html).toMatch(new RegExp(`<option value="/year/${PREV}/coaches/situations" selected`));
        // last season's table: its top one-score record leads
        const eligible = sx.cfb_coach_tendencies_2025.filter((r) => (numericValue(r, 'plays') ?? 0) >= 300 && (numericValue(r, 'games_one_score_game') ?? 0) >= 3);
        expect(html.split('<tr').slice(2)[0]).toContain(`<strong>${byTop(eligible, 'win_rate_one_score_game').coach}</strong>`);
        // the column-header sort links stay on the bare board (they fall back too)
        expect(html).toContain('href="?sort=win_rate_opener"');
    }, 60_000);

    test('a non-default sort keeps its column on the opt-out link and names that column\'s floor; the /nfl twin links under /nfl', async () => {
        const html = await withSeasons({ [CURRENT_YEAR]: sparse(sx.nfl_coach_tendencies_2024, 1), [PREV]: sx.nfl_coach_tendencies_2024 }, () => renderBoard('nfl', 'situations', { season: CURRENT_YEAR, metric: 'win_rate_opener' }));
        // one coach over the plays floor; every 2024 row has its opener, which meets the one-game floor
        expect(html).toContain(`Early in ${CURRENT_YEAR}, only 1 coach has the 300 plays and any openers a rank needs, so this shows ${PREV}.`);
        expect(html).toContain(`href="/nfl/year/${CURRENT_YEAR}/coaches/situations?sort=win_rate_opener&amp;season_view=current"`);
        expect(canonical(html)).toBe(`https://gameonpaper.com/nfl/year/${PREV}/coaches/situations`);
    }, 60_000);

    test('with ten ranked coaches the current season stands, and last season is never fetched', async () => {
        const html = await withSeasons({ [CURRENT_YEAR]: sparse(sx.cfb_coach_tendencies_2025, 10), [PREV]: sx.cfb_coach_tendencies_2025 }, () => renderBoard('cfb', 'situations', { season: CURRENT_YEAR }));
        expect(seasonsAsked()).toEqual([CURRENT_YEAR]);
        expect(html).not.toContain('coach-early-season');
        expect(canonical(html)).toBe(`https://gameonpaper.com/year/${CURRENT_YEAR}/coaches/situations`);
        expect(html).toContain(`${CURRENT_YEAR} CFB Head Coaches: Situations`);
    }, 60_000);

    test('?season_view=current renders the sparse season, keeps the opt-out on the sort links, and is noindex', async () => {
        const html = await withSeasons({ [CURRENT_YEAR]: sparse(sx.cfb_coach_tendencies_2025, 4), [PREV]: sx.cfb_coach_tendencies_2025 }, async () => {
            const { default: Page } = await import('../src/pages/year/[year]/coaches/[board].astro');
            const res = await container.renderToResponse(Page, {
                params: { year: `${CURRENT_YEAR}`, board: 'situations' },
                request: new Request(`https://gameonpaper.com/year/${CURRENT_YEAR}/coaches/situations?season_view=current`),
                locals: renderLocals({ preview: true }),
            });
            expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
            return res.text();
        });
        expect(seasonsAsked()).toEqual([CURRENT_YEAR]);
        expect(html).not.toContain('coach-early-season');
        expect(html).toContain(`${CURRENT_YEAR} CFB Head Coaches: Situations`);
        expect(html).toContain('href="?sort=win_rate_opener&amp;season_view=current"');
        // four ranked, the rest under the divider
        const [above] = html.split('coach-partial-divider');
        expect((above.match(/<td class="text-right" colspan="1">\d+<\/td>/g) ?? []).length).toBe(4);
    }, 60_000);

    test('other boards, past seasons and the careers board never fall back', async () => {
        const bySeason = { [CURRENT_YEAR]: sparse(sx.cfb_coach_tendencies_2025, 2), [PREV]: sx.cfb_coach_tendencies_2025, [PREV - 1]: sparse(sx.cfb_coach_tendencies_2025, 2) };
        for (const board of ['pace', 'efficiency', 'fourth-downs']) {
            const html = await withSeasons(bySeason, () => renderBoard('cfb', board, { season: CURRENT_YEAR }));
            expect(seasonsAsked(), board).toEqual([CURRENT_YEAR]);
            expect(html, board).not.toContain('coach-early-season');
        }
        const past = await withSeasons(bySeason, () => renderBoard('cfb', 'situations', { season: PREV - 1 }));
        expect(seasonsAsked()).toEqual([PREV - 1]);
        expect(past).not.toContain('coach-early-season');
        const saved = feed.careers;
        feed.careers = sx.cfb_coach_careers;
        try {
            const careers = await withSeasons(bySeason, () => renderBoard('cfb', 'situations'));
            expect(careers).not.toContain('coach-early-season');
            expect(canonical(careers)).toBe('https://gameonpaper.com/coaches/situations');
        } finally {
            feed.careers = saved;
        }
    }, 60_000);
});

describe('once Plus opened, a reader without it (owner 2026-12-31)', () => {
    const free = { preview: true, flagOverrides: { 'gop-plus': true } };
    const reading = async (rows: CoachRow[], render: () => Promise<string>) => {
        const saved = feed.season;
        Object.assign(feed, { season: rows, calls: [] });
        try { return await render(); } finally { feed.season = saved; }
    };
    const cards = (h: string) => (h.match(/id="plus-teaser"/g) ?? []).length;
    test("this season's board: the first five coaches by the board's own column, whatever the address sorts by", async () => {
        const got = await reading(sx.cfb_coach_tendencies_2025, () => renderBoard('cfb', 'situations', { season: METRIC_YEAR, metric: 'win_rate_opener', dir: 'asc', ...free }));
        const whole = await reading(sx.cfb_coach_tendencies_2025, () => renderBoard('cfb', 'situations', { season: METRIC_YEAR }));
        const teams = (h: string) => [...h.matchAll(/<td class="text-right" colspan="1">[^<]*<\/td>\s*<td[^>]*>\s*(?:<strong>)?([^<]+)/g)].map((m) => m[1].trim());
        expect(teams(got)).toHaveLength(5);
        expect(teams(got)).toEqual(teams(whole).slice(0, 5));
        // nobody below them either: not under the divider, and not in the page at all
        expect(got).not.toMatch(/coach-partial|below the divider/);
        const named = sx.cfb_coach_tendencies_2025.map((r) => String(r.coach));
        expect(named.filter((n) => whole.includes(n)).length).toBeGreaterThan(100);
        expect(named.filter((n) => got.includes(n))).toHaveLength(5);
        expect(cards(got)).toBe(1);
        expect(cards(whole)).toBe(0);
        expect(got).not.toMatch(/After Bye<\/abbr>|Openers<\/abbr>|>vs Ranked<\/abbr>/);
        expect(got).toContain('>One-Score</abbr>');
    }, 60_000);
    test('a coach whose number is missing is left out, not shown as a dash; the whole board keeps them', async () => {
        const six = fx.coach_tendencies.toSorted((x, y) => Number(y.plays) - Number(x.plays)).slice(0, 6).map((r, i) => (i < 2 ? { ...r, sec_per_play: null } : r));
        const shown = (h: string) => six.map((r) => String(r.coach)).filter((n) => h.includes(n));
        expect(shown(await reading(six, () => renderBoard('nfl', 'pace', { season: METRIC_YEAR, ...free }))).toSorted()).toEqual(six.slice(2).map((r) => String(r.coach)).toSorted());
        expect(shown(await reading(six, () => renderBoard('nfl', 'pace', { season: METRIC_YEAR })))).toHaveLength(6);
    }, 60_000);
    test('the careers and a past season: the heading and the card, with no coach read', async () => {
        for (const opts of [{}, { season: 2019 }]) {
            const got = await reading([], () => renderBoard('cfb', 'pace', { ...opts, ...free }));
            expect(feed.calls).toEqual([]);
            expect(cards(got)).toBe(1);
            expect(got).not.toContain('<thead');
            // this season, the free board, leads the list
            expect(got).toMatch(new RegExp(`id="coach-season"[^>]*>\\s*<option[^>]*>${METRIC_YEAR}<[\\s\\S]*>Career \\(Plus\\)`));
            // and the careers page says it is the one open
            expect(/<option[^>]* selected[^>]*>Career \(Plus\)/.test(got)).toBe(!('season' in opts));
        }
    }, 60_000);
});
