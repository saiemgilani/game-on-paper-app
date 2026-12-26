import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { categoryColumns, formatPlayerMetric, GAME_PERCENTILE_MIN_PLAYS, gameStatLine, percentileOf, totalGameLog } from '../src/utils/players';
import { formatPercent, formatRank, generateColorRampValue, roundNumber } from '../src/utils/misc';
import { weekLabel } from '../src/utils/league';

// The player pages rendered with the REAL bodies the Data API's player-keyed
// routes return (fixtures captured 2026-09-19; see fixtures/README.md). The SDV
// client is mocked -- the routes are merged but the live API has not been
// restarted onto them -- so what this pins is the RENDER contract: every cell
// holds the field its header names, the summary tiles are the game log summed,
// the percentile bar is as wide as the producer's `_pct`, and a 404 from the
// API is a 404 page rather than an identity shell.
const cfb = JSON.parse(readFileSync(new URL('./fixtures/player-cfb-4433971-2024.json', import.meta.url)).toString());
const nfl = JSON.parse(readFileSync(new URL('./fixtures/player-nfl-16800-2024.json', import.meta.url)).toString());
const nb = JSON.parse(readFileSync(new URL('./fixtures/neighbors-ranked-rows.json', import.meta.url)).toString());

// `cohortMissing(args)`: true -> that percentiles read 404s (`{}`), as a cohort under
// the API's 30-game minimum does; `pctlCalls` records every read in order
const feed: any = { cfb, nfl, missing: new Set<string>(), percentiles: true, cohortMissing: () => false, pctlCalls: [], splitPercentiles: true,
    groupSplitMissing: (_split: string) => false, splitCalls: [] };
// call counter for the flag-off assertion below: the gate must stop the fetch,
// not just hide the panel, so the test resets and reads this around each render
let rankedRowsCalls = 0;

vi.mock('../src/resources/sdv', async (orig) => {
    const real = await orig<typeof import('../src/resources/sdv')>();
    const pick = (league: string) => (league === 'nfl' ? feed.nfl : feed.cfb);
    return {
        ...real,
        retrievePlayerPage: async () => undefined, // the separate reads below answer
        retrievePlayer: async (id: string, league = 'cfb') =>
            (feed.missing.has(id) ? null : pick(league).identity),
        retrievePlayerSeasons: async (_id: string, league = 'cfb') => pick(league).seasons.data,
        // note the arity: games and splits take (id, season, league)
        retrievePlayerGames: async (_id: string, _season: number, league = 'cfb') => pick(league).games.data,
        retrievePlayerSplits: async (_id: string, _season: number, league = 'cfb') => pick(league).splits.data,
        // 2024_01_LV_LAC -> the ESPN event id GOP's game pages are keyed on
        retrieveNflEspnGameIds: async () => ({ '2024_01_LV_LAC': '401671592' }),
        // the league-season distribution the game log's second shading reads. A
        // straight ramp per metric, so a value's percentile is arithmetic the test
        // can redo: `plays` 0..100, `epa` -50..50, the two rates 0..1.
        retrievePlayerGamePercentiles: async (...args: unknown[]) => (feed.pctlCalls.push(args), feed.percentiles && !feed.cohortMissing(args)
            ? {
                plays: Array.from({ length: 101 }, (_, i) => i),
                epa: Array.from({ length: 101 }, (_, i) => i - 50),
                epa_per_play: Array.from({ length: 101 }, (_, i) => i / 100),
                success_rate: Array.from({ length: 101 }, (_, i) => i / 100),
            }
            : {}),
        // the splits table's per-split distribution, the same straight ramps (epa
        // 0..300 here, so a season total lands mid-ramp; 0..600 for a position group,
        // so which cohort a cell read is visible in its percentile). Overtime is left
        // out, as the route leaves out any split with too few player-seasons, and
        // `groupSplitMissing(split)` drops a split from the GROUP response only.
        retrievePlayerSplitPercentiles: async (...args: unknown[]) => (feed.splitCalls.push(args), feed.splitThrows?.(args) ? Promise.reject(new Error('Data API 503')) : feed.splitPercentiles
            ? Object.fromEntries(['all', 'standard_downs', 'passing_downs', 'red_zone', 'first_half', 'second_half']
                .filter((k) => !args[2] || !feed.groupSplitMissing(k)).map((k) => [k, {
                plays: Array.from({ length: 101 }, (_, i) => i * 10),
                epa: Array.from({ length: 101 }, (_, i) => i * (args[2] ? 6 : 3)),
                epa_per_play: Array.from({ length: 101 }, (_, i) => i / 100),
                success_rate: Array.from({ length: 101 }, (_, i) => i / 100),
            }]))
            : {}),
        retrieveTeamSummaries: async () => [
            { team_id: 183, pos_team: 'Syracuse', EPAplay_off: 0.21, success_off: 0.48, explosive_off: 0.12, EPAplay_def: 0.09, EPAplay_off_rank: 7, success_off_rank: 9, explosive_off_rank: 11, EPAplay_def_rank: 103 },
            { team_id: 13, pos_team: 'LV', EPAplay_off: -0.08, success_off: 0.41, explosive_off: 0.09, EPAplay_def: 0.02, EPAplay_off_rank: 27, success_off_rank: 29, explosive_off_rank: 25, EPAplay_def_rank: 18 },
            { team_id: 20, pos_team: 'NYJ', EPAplay_off: -0.02, success_off: 0.44, explosive_off: 0.10, EPAplay_def: -0.04, EPAplay_off_rank: 21, success_off_rank: 18, explosive_off_rank: 20, EPAplay_def_rank: 6 },
        ],
        resolveEspnAthleteId: async (gsis: string) => (gsis === '00-0031381' ? '16800' : null),
        retrieveRankedRows: async (req: any) => {
            rankedRowsCalls++;
            return req.league === 'nfl' ? nb.nfl_receiving_2024 : nb.cfb_passing_2024;
        },
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(league: 'cfb' | 'nfl', id: string, query: string) {
    feed.pctlCalls = [];   // per render: the ladder's first (narrowest) read is `pctlCalls[0]`
    feed.splitCalls = [];
    const path = league === 'nfl' ? `/nfl/players/${id}` : `/players/${id}`;
    const { default: Page } = await import(
        league === 'nfl' ? '../src/pages/nfl/players/[id].astro' : '../src/pages/players/[id].astro');
    return container.renderToString(Page, {
        params: { id },
        request: new Request(`https://gameonpaper.com${path}${query}`),
        // the pages are behind the 'player-pages' flag, so the only viewer who
        // reaches one holds the preview cookie
        locals: renderLocals({ preview: true }),
    });
}
const renderPage = (league: 'cfb' | 'nfl', id: string, season: number) => render(league, id, `?season=${season}`);
/** No `?season=`: the page's default, the player's whole career. */
const renderCareer = (league: 'cfb' | 'nfl', id: string) => render(league, id, '');
/** The Situational Splits panel subtitle (what its percentiles rank against), or undefined. */
const splitsCaption = (html: string) => html.match(/<p[^>]*data-league-pct-caption[^>]*>([^<]*)<\/p>/)?.[1];

/** The `<tr>` blocks of one table, header row dropped. */
const bodyRows = (html: string, id: string): string[] => {
    const table = html.split(`id="${id}"`)[1];
    expect(table, id).toBeTruthy();
    return table.split('</table>')[0].split('<tr').slice(2);
};

// A percentage max-width (Bootstrap's img-fluid) lets a narrow table discount
// the logo when sizing the cell, so team or opponent names can cover the next stat.
function expectFixedTeamLogo(row: string) {
    const logo = row.match(/<img [^>]*team-logo-\d+[^>]*>/)?.[0];
    expect(logo).toMatch(/\swidth="20px"/);
    expect(logo).not.toContain('img-fluid');
}

/**
 * The game log's rows, one per game. A game's stat line is a second `<tr>` under
 * it (`stat-line-row`), so it rides along with the row above: `rows[i]` is game i.
 */
const logRows = (html: string): string[] =>
    bodyRows(html, 'player-game-log').reduce<string[]>((games, tr) => {
        if (tr.startsWith(' class="stat-line-row"')) games[games.length - 1] += `<tr${tr}`;
        else games.push(tr);
        return games;
    }, []);
/**
 * The game log's numeric cells carry the league percentile as a second span, shown
 * only in the league shading mode, so the number a reader sees is the cell without it.
 */
const logCells = (row: string): string[] =>
    cells(row.replace(/<small[^>]*data-league-pct[^>]*>[\s\S]*?<\/small>/g, ''));

/** The text of each `<td>` in a row, tags stripped. */
const cells = (row: string): string[] =>
    [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]*>/g, '').replace(/&nbsp;|&emsp;/g, ' ').trim());

describe('CFB player page', () => {
    test('identity, season pills and SEO', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        expect(html).toContain('Kyle McCord');
        expect(html).toContain('<title>QB Kyle McCord 2024 Stats: EPA per Play &amp; Game Log | Game on Paper</title>');
        expect(html).toContain('"@type":"Dataset"');
        expect(html).toContain('"temporalCoverage":"2024"');
        // canonical, og:url and the Dataset all name the season the page SHOWS:
        // `?season=` changes the content, so canonicalising every season onto
        // one URL would advertise a page that renders a different year
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/players/4433971?season=2024">');
        expect(html).toContain('"url":"https://gameonpaper.com/players/4433971?season=2024"');
        // the dropdown offers Career plus exactly the seasons the player has
        // rows for, newest first, and the shown one is `selected`
        const picker = html.split('id="player-season"')[1].split('</select>')[0];
        expect(picker).toContain('<option value="/players/4433971"');
        for (const y of [2024, 2023, 2022, 2021]) expect(picker, `${y}`).toContain(`<option value="/players/4433971?season=${y}"`);
        expect(picker).not.toContain('?season=2020');
        expect(picker).toContain('<option value="/players/4433971?season=2024" selected');
        expect(html).toContain('headshots/college-football/players/full/4433971.png');
        expect(html).toContain('teamlogos/ncaa/500/183.png');
        expect(html).not.toContain('teamlogos/nfl/');
        // no full-size photo or logo loads with the page (the ranks panel's are lazy): each was 40-680 KB for a 20-72px slot, and the photo was a phone's largest paint
        expect(html).not.toMatch(/<img(?![^>]*loading="lazy")[^>]*src="https:\/\/(?:a\.espncdn\.com\/(?:i\/|combiner\/(?![^"]*(?:&|&amp;)w=\d))|static\.www\.nfl\.com\/image\/upload\/f_auto,q_auto\/)/);
    }, 60_000);

    test('the summary row is the game log summed, in the same table format as every other section', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const totals = totalGameLog(cfb.games.data);
        const table = html.split('id="player-summary-totals"')[1].split('</table>')[0];
        // a table, not a row of loose tiles, and with margin under it (review on #267)
        expect(html).toContain('class="table-responsive mb-4" id="player-summary-totals"');
        expect(cells(table.split(/<tbody[^>]*>/)[1])).toEqual([
            `${totals.games}`,
            `${totals.plays}`,
            roundNumber(totals.epa, 2, 2),
            roundNumber(totals.epa_per_play, 2, 2),
            `${roundNumber((totals.success_rate as number) * 100, 2, 1)}%`,
        ]);
        // and the all-plays split is the same population, so the same play count
        expect(totals.plays).toBe(cfb.splits.data.find((s: any) => s.split === 'all').plays);
    }, 60_000);

    test('season line table: the team cell is the abbreviation on a phone and the full name from md up', async () => {
        // Review on #267: a CFB team name pushed the metric columns off a phone.
        // Akshay's call was the abbreviation rather than nothing, so BOTH
        // spellings ship and Bootstrap picks (`routes/StandingsRoute.astro`'s
        // pattern); every other visible cell stays short.
        const html = await renderPage('cfb', '4433971', 2024);
        const head = html.split('id="player-season-passing"')[1].split('</thead>')[0];
        expect(head).toContain('<th class="text-left" colspan="1">Team</th>');
        for (const row of bodyRows(html, 'player-season-passing')) {
            const tds = [...row.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)];
            for (const m of tds) {
                // the phone reading of a cell: whatever `d-none d-md-inline` hides is not there
                const text = m[2].replace(/<span class="d-none d-md-inline">[\s\S]*?<\/span>/g, '')
                    .replace(/<[^>]*>/g, '').replace(/&nbsp;|&emsp;/g, ' ').trim();
                expect(text.length, text).toBeLessThanOrEqual(12);
            }
        }
        // the abbreviation comes from the team index, not from truncating the name
        const first = bodyRows(html, 'player-season-passing')[0];
        expectFixedTeamLogo(first);
        expect(first).toContain('<span class="d-md-none">SYR</span>');
        expect(first).toContain('<span class="d-none d-md-inline">Syracuse</span>');
    }, 60_000);

    test('a category the producer published no ranks for says why, in the table caption', async () => {
        // Akshay on #267: Darian Mensah's 2026 rushing. The payload says "does
        // not qualify" by withholding every `_rank`; the table says it in words.
        const html = await renderPage('cfb', '4433971', 2024);
        const rushing = html.split('id="player-season-rushing"')[1].split('</table>')[0];
        expect(rushing).toContain('<caption class="text-small">Did not qualify for rushing ranks in 2024. (min. 6.25 carries per team-game)</caption>');
        // ... and a category he IS ranked in carries no caption
        expect(html.split('id="player-season-passing"')[1].split('</table>')[0]).not.toContain('<caption');
    }, 60_000);

    test('the career caption names every season that did not qualify, not only an all-miss', async () => {
        // Akshay on #267: 2024 and 2026 unranked, 2025 ranked -> both years, joined
        const base = cfb.seasons.data.find((r: any) => r.category === 'passing');
        const rankKeys = Object.keys(base).filter((k) => k.endsWith('_rank'));
        const unrank = (r: any) => ({ ...r, ...Object.fromEntries(rankKeys.map((k) => [k, null])) });
        const seasons = [unrank({ ...base, season: 2024 }), { ...base, season: 2025, TEPA_rank: 5 }, unrank({ ...base, season: 2026 })];
        const before = feed.cfb;
        feed.cfb = { ...cfb, seasons: { ...cfb.seasons, data: seasons } };
        try {
            const html = await renderCareer('cfb', '4433971');
            const passing = html.split('id="player-season-passing"')[1].split('</table>')[0];
            expect(passing).toContain('<caption class="text-small">Did not qualify for passing ranks in 2024 and 2026. (min. 14 dropbacks per team-game)</caption>');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('season line table: every cell holds the field its header names, with EPA/DB per dropback', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const columns = categoryColumns('passing');
        const head = html.split('id="player-season-passing"')[1].split('</thead>')[0];
        expect(head).toContain('>EPA/DB<'); // never "EPA/Play" for a passer
        for (const [, label] of columns) expect(head, label).toContain(`>${label}<`);
        const rows = bodyRows(html, 'player-season-passing');
        const row = cells(rows[0]);
        const fx = cfb.seasons.data.find((r: any) => r.category === 'passing' && r.season === 2024);
        expect(row[0]).toBe('2024');
        expect(row[1]).toContain('Syracuse');
        // the rank rides IN the metric cell (team/TeamCard.astro's pattern), so
        // there is no second row and the columns stay one number wide
        // (a preview render, so 'football-count-grouping' groups the counts: the format's `group`)
        columns.forEach(([k], i) => {
            const rank = fx[`${k}_rank`];
            const want = formatPlayerMetric('passing', k, fx[k], undefined, true)
                + (rank === null || rank === undefined ? '' : ` #${formatRank(rank)}`);
            expect(row[i + 2], k).toBe(want);
        });
        expect(row[2 + columns.findIndex(([k]) => k === 'TEPA')]).toContain('#2');
        expect(rows.some((r) => cells(r)[0] === 'Rank')).toBe(false);
        // the career roll-up is the last row, over all four seasons
        expect(cells(rows[rows.length - 1])[0]).toBe('Career');
    }, 60_000);

    test('game log: every row carries its stat line, its EPA and a link to the game page', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        // the stat line is inside the week cell
        const head = html.split('id="player-game-log"')[1].split('</thead>')[0];
        expect(head).not.toContain('Stat line');
        expect((head.match(/<th[\s>]/g) ?? []).length).toBe(6);
        const rows = logRows(html);
        expect(rows.length).toBe(cfb.games.data.length);
        expectFixedTeamLogo(rows[0]);
        cfb.games.data.forEach((g: any, i: number) => {
            const c = logCells(rows[i]);
            // the date is a LocalDate island (client:only), so what the server
            // ships is the UTC instant for the viewer's browser to localise --
            // a 7:30pm ET Saturday kickoff must not render as Sunday
            expect(rows[i], String(g.game_id)).toContain(String(g.game_date));
            expect(c[1]).toContain(weekLabel('cfb', g.week, g.season_type, 2024));
            expect(c[1]).toContain(g.opponent);
            expect(c[1]).toContain("TD,");
            expect(c[2]).toBe(String(g.plays));
            expect(c[3]).toBe(roundNumber(g.epa_per_play, 2, 2));
            expect(c[4]).toBe(roundNumber(g.epa, 2, 2));
            expect(c[5]).toBe(formatPercent(g.success_rate));
            expect(rows[i]).toContain(`href="/game/${g.game_id}"`);
            // every opponent links to its team page, logo and name in one flex row
            expect(rows[i], `opponent ${g.opponent_id}`).toContain(`href="/year/${g.season}/team/${g.opponent_id}"`);
        });
        // The page renders the API's rows in order and never re-sorts. This pins
        // that CONTRACT, not GOP code: sdv-db's player_routes sorts on the
        // kickoff date precisely so a postseason game whose schedule `week`
        // restarts at 1 still sorts last. A producer that stopped sorting would
        // break here, which is the point -- nothing in this repo can.
        const dates = cfb.games.data.map((g: any) => String(g.game_date));
        expect([...dates].sort()).toEqual(dates);
        // and that last row is a bowl game, so its week cell is NAMED, not "1"
        const last = cfb.games.data[cfb.games.data.length - 1];
        expect(last.week).toBe(1);
        expect(last.season_type).toBe('postseason');
        expect(cells(rows[rows.length - 1])[1]).toContain('Postseason');
    }, 60_000);

    test('game log: W/L is green/purple, and the metric cells are shaded by rank within the season', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const rows = logRows(html);
        cfb.games.data.forEach((g: any, i: number) => {
            if (g.result === 'W') expect(rows[i], String(g.game_id)).toContain('<span class="hulk-text-green">W</span>');
            if (g.result === 'L') expect(rows[i], String(g.game_id)).toContain('<span class="hulk-text-purple">L</span>');
            expect(rows[i], String(g.game_id)).not.toContain('text-danger');
        });
        // the best EPA game is green, the worst purple, on the same ramp the
        // season table uses -- ranked among THIS player's games, the only
        // distribution the page reads
        const byEpa = [...cfb.games.data].toSorted((a: any, b: any) => b.epa - a.epa);
        const rowOf = (g: any) => rows[cfb.games.data.indexOf(g)];
        expect(rowOf(byEpa[0])).toContain('hulk-bg-level-9');
        expect(rowOf(byEpa[byEpa.length - 1])).toContain('hulk-bg-level-0');
    }, 60_000);

    test('a row with no schedule row renders an em dash, never "Invalid DateTime"', async () => {
        // Akshay on #267: the NFL log showed `Invalid DateTime` for 2025, because
        // the API adds a game the player has attributed plays in even when
        // nothing joined a schedule row to it -- luxon renders an absent date as
        // that literal. An absent date is an em dash, like every other cell.
        const sdv = await import('../src/resources/sdv');
        const bare = cfb.games.data.map((g: any) => ({ game_id: g.game_id, season: g.season, plays: g.plays, epa: g.epa }));
        const spy = vi.spyOn(sdv, 'retrievePlayerGames').mockResolvedValue(bare);
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            const rows = logRows(html);
            expect(rows.length).toBe(bare.length);
            for (const row of rows) {
                expect(cells(row)[0]).toBe('—');
                expect(row).not.toContain('LocalDate');
                // no box, no stat line, and no empty second row standing in for one
                expect(row).not.toContain('stat-line-row');
            }
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('only opponents on a meme list are lowercased, never the whole log', async () => {
        // Akshay on #267: viewing a player whose OWN team is on the list
        // lowercased every opponent, because `cleanField` reads the id off the
        // row and a game-log row carries HIS team's id. The opponent's own id
        // decides now (`cleanTextForTeam`).
        const sdv = await import('../src/resources/sdv');
        const games = cfb.games.data.map((g: any, i: number) => ({
            ...g, team_id: 61, opponent_id: i === 0 ? 61 : g.opponent_id, opponent: i === 0 ? 'Georgia' : g.opponent,
        }));
        const spy = vi.spyOn(sdv, 'retrievePlayerGames').mockResolvedValue(games);
        try {
            const rows = logRows(await renderPage('cfb', '4433971', 2024));
            expect(cells(rows[0])[1]).toContain('georgia');
            games.slice(1).forEach((g: any, i: number) => {
                expect(cells(rows[i + 1])[1], g.opponent).toContain(g.opponent);
            });
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('a player whose team is on a meme list has his own name lowercased too', async () => {
        const sdv = await import('../src/resources/sdv');
        const seasons = cfb.seasons.data.map((r: any) => (r.season === 2024 ? { ...r, team_id: 61, pos_team: 'Georgia' } : r));
        const spy = vi.spyOn(sdv, 'retrievePlayerSeasons').mockResolvedValue(seasons);
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).toContain('<h2 class="mb-0" data-astro-cid-kzafhnxi>kyle mccord</h2>');
            // ... but the <title> and the schema.org name keep the real spelling
            expect(html).toContain('<title>QB Kyle McCord 2024 Stats');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('splits: the table is the API\'s rows, and overtime with no plays is left out', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const rows = bodyRows(html, 'player-splits-table');
        const played = [
            ...cfb.splits.data.filter((s: any) => s.plays > 0 && s.split != "all"),
            ...cfb.splits.data.filter((s: any) => s.plays > 0 && s.split == "all")
        ];
        expect(rows.length).toBe(played.length);
        played.forEach((s: any, i: number) => {
            // the league percentile rides in each metric cell as a second span
            const c = logCells(rows[i]);
            expect(c[1], s.split).toBe(String(s.plays));
            expect(c[2], s.split).toBe(roundNumber(s.epa_per_play, 2, 2));
            expect(c[3], s.split).toBe(roundNumber(s.epa, 2, 2));
            // success rate only: the raw count of successful plays earns no cell
            expect(c[4], s.split).toBe(formatPercent(s.success_rate));
            expect(c.length, s.split).toBe(5);
        });
        expect(html).not.toContain('>Successes<');
        expect(html).toContain('>SR%<');
        // only the two down-type splits offer a definition, and as an <abbr>
        expect(html).toContain('<abbr title="2nd and 8 or more, 3rd or 4th and 5 or more">Passing downs</abbr>');
        expect(html).not.toContain('Every play from scrimmage');
        expect(html).not.toContain('>Overtime<');
        expect(html).toContain('Standard downs');
        expect(html).toContain('Passing downs');
        expect(html).toContain('Red zone');
    }, 60_000);

    test('splits: each metric cell is shaded against the league split, with its percentile', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const rows = bodyRows(html, 'player-splits-table');
        const all = cfb.splits.data.find((s: any) => s.split === 'all');
        const allRow = rows[rows.length - 1];
        const metric = [...allRow.matchAll(/<td[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]).slice(2);
        expect(metric).toHaveLength(3);
        // he is a QB, so every split reads the QB cohort's ramps: EPA/play 0.31 -> 31st,
        // EPA 203.0 on the group's 0..600 by 6s -> 33rd, SR 53.1% -> 53rd
        const want = [Math.floor(all.epa_per_play * 100), Math.floor(all.epa / 6), Math.floor(all.success_rate * 100)];
        metric.forEach((cell, i) => {
            // the ramp leaves its middle (40th-59th) unshaded, as every table on the site does
            const cls = generateColorRampValue(want[i], 100);
            if (cls) expect(cell).toContain(cls);
            else expect(cell).not.toContain('hulk-bg-level-');
            expect(cell).toMatch(new RegExp(`<small[^>]*data-league-pct[^>]*> ${want[i]}(st|nd|rd|th) %ile</small>`));
        });
        // Akshay on #326: the season by name, in the panel subtitle (not a caption under the table)
        expect(splitsCaption(html)).toBe('Percentile among every QB player-season in the nation in 2024, min 10 plays in the split.');
        expect(html.split('id="player-splits-table"')[1].split('</table>')[0]).not.toContain('<caption');
        // both cohorts read at once: every player's, and his group's
        expect(feed.splitCalls).toEqual([[2024, 'cfb'], [2024, 'cfb', 'QB']]);
        // plays is a count, not a performance: no shading, no percentile (as in the game log)
        const plays = [...allRow.matchAll(/<td[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0])[1];
        expect(plays).not.toContain('hulk-bg-level-');
        expect(plays).not.toContain('data-league-pct');
    }, 60_000);

    test('splits: a split under the play floor, or with no league distribution, is unshaded', async () => {
        const before = feed.cfb;
        const data = cfb.splits.data.map((s: any) => (s.split === 'red_zone' ? { ...s, plays: 9 } : s));
        feed.cfb = { ...cfb, splits: { ...cfb.splits, data } };
        try {
            const page = await renderPage('cfb', '4433971', 2024);
            const rows = bodyRows(page, 'player-splits-table');
            const rz = rows.find((r) => r.includes('Red zone'))!;
            expect(rz).not.toContain('data-league-pct');
            expect(rz).not.toContain('hulk-bg-level-');
            expect(rows.find((r) => r.includes('Passing downs'))).toContain('data-league-pct');
        } finally {
            feed.cfb = before;
        }
        feed.splitPercentiles = false;
        try {
            const table = (await renderPage('cfb', '4433971', 2024)).split('id="player-splits-table"')[1].split('</table>')[0];
            expect(table).not.toContain('data-league-pct');
            expect(table).not.toContain('hulk-bg-level-');
        } finally {
            feed.splitPercentiles = true;
        }
    }, 60_000);

    test('splits: the NFL tooltip names the league, not the nation', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        expect(splitsCaption(html)).toContain('Percentile among every WR player-season in the league in 2024, min 10 plays in the split');
        expect(feed.splitCalls).toEqual([[2024, 'nfl'], [2024, 'nfl', 'WR']]);
    }, 60_000);

    test("splits: a split the group response lacks reads every player's, for that split only", async () => {
        // the route drops a group split under 30 player-seasons (red zone for a TE group)
        feed.groupSplitMissing = (split: string) => split === 'red_zone';
        try {
            const page = await renderPage('cfb', '4433971', 2024);
            const rows = bodyRows(page, 'player-splits-table');
            const rz = rows.find((r) => r.includes('Red zone'))!;
            const rzRow = cfb.splits.data.find((s: any) => s.split === 'red_zone');
            const epa = (row: string) => [...row.matchAll(/<td[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0])[3];
            // red zone on the all-players ramp (by 3s), with the all-players hover
            expect(epa(rz)).toMatch(new RegExp(`> ${Math.floor(rzRow.epa / 3)}(st|nd|rd|th) %ile</small>`));
            expect(rz).not.toContain('title="Percentile');
            // the other splits keep the group's
            const pd = rows.find((r) => r.includes('Passing downs'))!;
            const pdRow = cfb.splits.data.find((s: any) => s.split === 'passing_downs');
            expect(epa(pd)).toMatch(new RegExp(`> ${Math.floor(pdRow.epa / 6)}(st|nd|rd|th) %ile</small>`));
            expect(splitsCaption(page)).toBe('Percentile among every QB player-season in the nation in 2024, min 10 plays in the split, except Red zone, which rank against every player-season.');
        } finally {
            feed.groupSplitMissing = () => false;
        }
    }, 60_000);

    test('splits: a group 404 widens every split; a group read that FAILS rejects, never widens', async () => {
        const { loadSplitBreaks } = await import('../src/routes/player');
        feed.groupSplitMissing = () => true;   // the route's 404 -> {}
        try {
            const out = await loadSplitBreaks(2024, 'cfb', 'TE');
            expect(Object.values(out.cohorts).every((c) => c === null)).toBe(true);
            expect(out.breaks.all.epa[100]).toBe(300);   // the all-players ramp
        } finally {
            feed.groupSplitMissing = () => false;
        }
        feed.splitThrows = (args: unknown[]) => args[2] === 'TE';
        try {
            await expect(loadSplitBreaks(2024, 'cfb', 'TE')).rejects.toThrow('Data API 503');
        } finally {
            feed.splitThrows = undefined;
        }
    }, 60_000);

    test('splits: a position with no group (OL, defense) reads every player, in one request', async () => {
        const before = feed.cfb;
        feed.cfb = { ...cfb, identity: { ...cfb.identity, position: 'Offensive Lineman' } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            const table = html.split('id="player-splits-table"')[1].split('</table>')[0];
            expect(feed.splitCalls).toEqual([[2024, 'cfb']]);
            expect(table).toContain('data-league-pct');
            expect(splitsCaption(html)).toContain('Percentile among every player-season in the nation in 2024, min 10 plays in the split');
            expect(splitsCaption(html)).not.toMatch(/every [A-Z]{2} player-season/);
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('percentiles shade the season table\'s own cells, on the green to purple ramp', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const block = html.split('id="player-season-passing"')[1].split('</table>')[0];
        const fx = cfb.seasons.data.find((r: any) => r.category === 'passing' && r.season === 2024);
        const shaded = categoryColumns('passing').filter(([k]) => percentileOf(fx, k) !== null);
        expect(shaded.length).toBeGreaterThan(0);
        for (const [k] of shaded) {
            const cls = generateColorRampValue(percentileOf(fx, k), 100);
            if (cls) expect(block, k).toContain(cls);
        }
        // the site's ramp, never green/red: EPA/DB at the 94.7th percentile is level 9
        expect(block).toContain('hulk-bg-level-9');
        expect(html).not.toContain('bg-danger');
        // and there is no separate percentile section any more -- the numbers
        // live where every other table on the site puts them
        expect(html).not.toContain('player-percentiles');
        expect(html).not.toContain('progress-bar');
    }, 60_000);

    test('the season table shades by his position group\'s percentile where it is published', async () => {
        // audit D3: CFB rushing pools QBs with RBs, so `_pct` undersells an RB;
        // the producer's `_pos_pct` ranks him among his own position
        const seasons = cfb.seasons.data.map((r: any) => (r.category === 'passing' && r.season === 2024
            ? { ...r, EPAplay_pct: 50, EPAplay_pos_pct: 99, success_pos_pct: null } : r));
        const before = feed.cfb;
        feed.cfb = { ...cfb, seasons: { ...cfb.seasons, data: seasons } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            const row = bodyRows(html, 'player-season-passing')[0];
            const col = 2 + categoryColumns('passing').findIndex(([k]) => k === 'EPAplay');
            const td = row.match(/<td[^>]*>[\s\S]*?<\/td>/g)![col];
            expect(td).toContain('hulk-bg-level-9');   // 99 within QBs, not 50 overall
            // no `_pos_pct` for success: its `_pct` still shades it
            const fx = seasons.find((r: any) => r.category === 'passing' && r.season === 2024);
            const sr = row.match(/<td[^>]*>[\s\S]*?<\/td>/g)![2 + categoryColumns('passing').findIndex(([k]) => k === 'success')];
            const want = generateColorRampValue(percentileOf(fx, 'success'), 100);
            if (want) expect(sr).toContain(want);
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('team context reuses the team_summaries row the team leaderboards read', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        const rows = bodyRows(html, 'player-team-context-table');
        // the rank rides with the metric, so one row per team and no Rank row
        expect(rows.length).toBe(1);
        expect(cells(rows[0])[0]).toContain('Syracuse');
        expect(cells(rows[0])[1]).toBe('0.21 #7');
        expect(cells(rows[0])[2]).toBe('48.0% #9');
        expect(html).toContain('href="/year/2024/team/183"');
        expect(html).toContain('alt="Syracuse logo"');
        // shaded by the rank as well as labelled by it, the way TeamCard does
        // it -- #7 of 134 is green, #103 purple-ish
        expect(rows[0]).toContain('hulk-bg-level-9');
        expect(rows[0]).toContain('hulk-bg-level-2');
        // and the panel is open on arrival (review on #267)
        expect(html).toContain('<div id="player-team-context" class="collapse show">');
    }, 60_000);

    test("team context ranks colour against the season's own team count", async () => {
        // 122nd of 2014's 128 is the bottom bucket; with no count it reads out of 134
        const sdv = await import('../src/resources/sdv');
        const row = (team_count?: number) => [{ team_id: 183, pos_team: 'Syracuse', EPAplay_off: 0.2, EPAplay_off_rank: 122, team_count }] as any;
        const spy = vi.spyOn(sdv, 'retrieveTeamSummaries');
        try {
            spy.mockResolvedValue(row(128));
            const a = bodyRows(await renderPage('cfb', '4433971', 2024), 'player-team-context-table')[0];
            expect(cells(a)[1]).toContain('#122');
            expect(a.match(/<td[^>]*>[\s\S]*?<\/td>/g)![1]).toContain('hulk-bg-level-0');
            spy.mockResolvedValue(row());
            const b = bodyRows(await renderPage('cfb', '4433971', 2024), 'player-team-context-table')[0];
            expect(b.match(/<td[^>]*>[\s\S]*?<\/td>/g)![1]).toContain('hulk-bg-level-1');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('a position-percentile cell says so in words, not only in colour', async () => {
        const seasons = cfb.seasons.data.map((r: any) => (r.category === 'passing' && r.season === 2024
            ? { ...r, position_group: 'QB', EPAplay_pos_pct: 98.6, success_pos_pct: null } : r));
        const before = feed.cfb;
        feed.cfb = { ...cfb, seasons: { ...cfb.seasons, data: seasons } };
        try {
            const row = bodyRows(await renderPage('cfb', '4433971', 2024), 'player-season-passing')[0];
            const tds = row.match(/<td[^>]*>[\s\S]*?<\/td>/g)!;
            const col = (k: string) => tds[2 + categoryColumns('passing').findIndex(([c]) => c === k)];
            expect(col('EPAplay')).toContain('title="99th percentile among QBs"');
            expect(col('success')).not.toContain('title=');   // no position percentile published: nothing to name
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('a team_summaries column the producer did not publish reads as absent, not zero', async () => {
        const sdv = await import('../src/resources/sdv');
        const spy = vi.spyOn(sdv, 'retrieveTeamSummaries').mockResolvedValue(
            [{ team_id: 183, pos_team: 'Syracuse' }] as any);
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            const row = cells(bodyRows(html, 'player-team-context-table')[0]);
            // absent value AND absent rank: no number, no "#N/A"
            expect(row.slice(1)).toEqual(['—', '—', '—', '—']);
            expect(row).not.toContain('0.0%');
            expect(row).not.toContain('0.00');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);
});

describe('NFL player page', () => {
    test('a traded player gets one season row per team, and the NFL surfaces throughout', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        expect(html).toContain('Davante Adams');
        expect(html).toContain('<title>WR Davante Adams 2024 Stats');
        expect(html).toContain('gameonpaper.com/nfl/players/16800');
        const rows = bodyRows(html, 'player-season-receiving');
        expectFixedTeamLogo(rows[0]);
        expectFixedTeamLogo(rows[1]);
        // LV and NYJ in 2024, then the career roll-up over every season
        expect(cells(rows[0])[1]).toContain('NYJ'); // sorted by plays, 114 > 27
        expect(cells(rows[1])[1]).toContain('LV');
        expect(cells(rows[rows.length - 1])[0]).toBe('Career');
        expect(html).toContain('teamlogos/nfl/500/nyj.png');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html).toContain('f_auto,q_auto,w_150,c_limit/league/tdzluk4xau3arxqk9zsl');
        // no full-size photo or logo loads with the page (the ranks panel's are lazy): each was 40-680 KB for a 20-72px slot, and the photo was a phone's largest paint
        expect(html).not.toMatch(/<img(?![^>]*loading="lazy")[^>]*src="https:\/\/(?:a\.espncdn\.com\/(?:i\/|combiner\/(?![^"]*(?:&|&amp;)w=\d))|static\.www\.nfl\.com\/image\/upload\/f_auto,q_auto\/)/);
        expect(html).toContain('href="/nfl/year/2024/team/20"');
        expect(html).not.toMatch(/href="\/year\/2024\/team\//);
        expect(html).toContain('Rosters from nflverse');
    }, 60_000);

    test('game log rows link through the nflverse-to-ESPN crosswalk, or not at all', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        const rows = logRows(html);
        expect(rows.length).toBe(nfl.games.data.length);
        expectFixedTeamLogo(rows[0]);
        // the one game the mocked crosswalk knows becomes a link to the ESPN id
        expect(html).toContain('href="/nfl/game/401671592"');
        // and no row ever links to a raw nflverse id
        expect(html).not.toContain('/game/2024_');
        nfl.games.data.forEach((g: any, i: number) => {
            const c = logCells(rows[i]);
            expect(c[2]).toBe(String(g.plays));
            expect(c[4]).toBe(roundNumber(g.epa, 2, 2));
            // the nflverse rows name an opponent by ABBREVIATION; every team URL
            // and every dark-mode logo rule is keyed on the ESPN id, so it is
            // resolved before it reaches either
            expect(rows[i], String(g.opponent_id)).not.toContain(`/team/${g.opponent_id}"`);
            expect(rows[i], String(g.opponent_id)).toMatch(/href="\/nfl\/year\/2024\/team\/\d+"/);
        });
    }, 60_000);

    test('percentiles shade the NFL cells too, and a stint below the gate gets none', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        const nyj = nfl.seasons.data.find((r: any) => r.category === 'receiving' && r.season === 2024 && r.pos_team === 'NYJ');
        const lv = nfl.seasons.data.find((r: any) => r.category === 'receiving' && r.season === 2024 && r.pos_team === 'LV');
        expect(percentileOf(nyj, 'EPAplay')).not.toBeNull();
        expect(percentileOf(lv, 'EPAplay')).toBeNull();
        const rows = bodyRows(html, 'player-season-receiving');
        // the qualified row is shaded and carries its rank; the 27-play stint
        // under the gate is neither shaded nor ranked, rather than shaded at 0
        const epaCol = 2 + categoryColumns('receiving').findIndex(([k]) => k === 'EPAplay');
        expect(rows[0]).toContain(generateColorRampValue(percentileOf(nyj, 'EPAplay'), 100) as string);
        expect(cells(rows[0])[epaCol]).toContain('#');
        expect(cells(rows[1])[epaCol]).not.toContain('#');
        expect(html).toContain('hulk-bg-level-');
        // the retired bar component drew every neutral percentile on Bootstrap's
        // blue; an unshaded table cell is the site's own answer to that band
        expect(html).not.toContain('progress-bar');
    }, 60_000);
});

/** An Astro stub that records what the route asked Workers Caching to do. */
const fake = (path: string, params: Record<string, string>) => {
    const cache: any[] = [];
    const headers = new Headers();
    return {
        astro: { params, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any,
            cache: { set: (v: any) => cache.push(v) }, response: { headers } } as any,
        cache, headers,
    };
};

describe('the page tells Workers Caching what to do', () => {
    // Every other data-backed route owns its policy (game.ts, matchup.ts,
    // charts.ts); a header-less 200 sits in Workers Caching on a ~2h heuristic
    // with no way to purge it, so a 404 from one bad upstream minute would
    // freeze a real player's page. Only matters once the flag is 'on' -- which
    // is exactly why it has to be right before it flips.
    test('a rendered page is cacheable per (league, id, season) and purgeable', async () => {
        const { preparePlayer } = await import('../src/routes/player');
        const f = fake('/players/4433971?season=2023', { id: '4433971' });
        await preparePlayer(f.astro, 'cfb');
        // a finished season: three days, like the team pages (playerPageOneRead.test.ts has the other two views)
        expect(f.cache).toEqual([{ maxAge: 60 * 60 * 24 * 3, swr: 60 * 60 * 6, tags: ['player'] }]);
        expect(f.headers.get('Cache-Control')).toBeNull();
        // the key is the URL: league and id in the path, season in the query
        expect(f.astro.url.pathname).toBe('/players/4433971');
        expect(f.astro.url.searchParams.get('season')).toBe('2023');
    }, 60_000);

    test('the tag is one /admin/api/purge-game accepts', async () => {
        const src = readFileSync(new URL('../src/pages/admin/api/purge-game.ts', import.meta.url)).toString();
        const known = src.slice(src.indexOf('const KNOWN_TAGS'), src.indexOf('export const GET'));
        expect(known).toContain("'player'");
    });

    test('every branch that does not render a page is explicitly uncacheable', async () => {
        const { preparePlayer } = await import('../src/routes/player');
        feed.missing.add('99999999999');
        const cases: [string, Record<string, string>, 'cfb' | 'nfl'][] = [
            ['/players/99999999999', { id: '99999999999' }, 'cfb'],   // the API 404s the id
            ['/players/kyle', { id: 'kyle' }, 'cfb'],                  // malformed id
            ['/players/4433971?season=1999', { id: '4433971' }, 'cfb'],// season he never played
            ['/nfl/players/00-0031381', { id: '00-0031381' }, 'nfl'],  // the gsis redirect
            ['/nfl/players/00-0000001', { id: '00-0000001' }, 'nfl'],  // crosswalk miss
        ];
        for (const [path, params, league] of cases) {
            const f = fake(path, params);
            await preparePlayer(f.astro, league);
            expect(f.cache, path).toEqual([false]);
            // set(false) alone emits NO header, which Workers Caching reads as
            // "cache me for two hours" -- the opt-out has to say so
            expect(f.headers.get('Cache-Control'), path).toBe('no-store');
        }
        feed.missing.delete('99999999999');
    }, 60_000);

    test('a page rendered around a failed section read is served, never cached', async () => {
        // CodeRabbit on #267: cached for the TTL, a degraded page would keep saying
        // "unavailable" (or drop its game links) long after the upstream recovered
        const sdv = await import('../src/resources/sdv');
        const { preparePlayer } = await import('../src/routes/player');
        const reads: [keyof typeof sdv, 'cfb' | 'nfl', string, string][] = [
            ['retrievePlayerSeasons', 'cfb', '/players/4433971', '4433971'],
            ['retrievePlayerGames', 'cfb', '/players/4433971?season=2024', '4433971'],
            ['retrievePlayerSplits', 'cfb', '/players/4433971?season=2024', '4433971'],
            ['retrievePlayerGamePercentiles', 'cfb', '/players/4433971?season=2024', '4433971'],
            ['retrievePlayerSplitPercentiles', 'cfb', '/players/4433971?season=2024', '4433971'],
            ['retrieveTeamSummaries', 'cfb', '/players/4433971?season=2024', '4433971'],
            ['retrieveNflEspnGameIds', 'nfl', '/nfl/players/16800?season=2024', '16800'],
        ];
        for (const [fn, league, path, id] of reads) {
            const spy = vi.spyOn(sdv, fn as any).mockRejectedValue(new Error(`${fn} is down`));
            try {
                const f = fake(path, { id });
                const r = await preparePlayer(f.astro, league) as any;
                expect(r.player?.espn_id, fn).toBe(id);   // still a page, not a 503
                expect(f.cache, fn).toEqual([false]);
                expect(f.headers.get('Cache-Control'), fn).toBe('no-store');
            } finally {
                spy.mockRestore();
            }
        }
    }, 60_000);
});

describe('one failing section does not blank the page', () => {
    // The page fans out to four Data API routes plus the team-summaries read.
    // `Promise.all` would have let ONE of them reject the lot, and the reader
    // would have got a 500 for a page whose other three sections were fine.
    const SECTIONS = ['retrievePlayerSeasons', 'retrievePlayerGames', 'retrievePlayerSplits', 'retrieveTeamSummaries'] as const;

    test('every secondary read can fail on its own with the rest still rendered', async () => {
        const sdv = await import('../src/resources/sdv');
        for (const fn of SECTIONS) {
            const spy = vi.spyOn(sdv, fn).mockRejectedValue(new Error(`${fn} is down`));
            try {
                const html = await renderPage('cfb', '4433971', 2024);
                // the page is still a page: identity, canonical, breadcrumbs, and
                // every other panel's data
                expect(html, fn).toContain('Kyle McCord');
                expect(html, fn).toContain('<link rel="canonical" href="https://gameonpaper.com/players/4433971?season=2024">');
                if (fn !== 'retrievePlayerGames') {
                    expect(html, fn).toContain('id="player-game-log"');
                    expect(html, fn).toContain(gameStatLine(cfb.games.data[0], 'cfb'));
                }
                if (fn !== 'retrievePlayerSplits') expect(html, fn).toContain('id="player-splits-table"');
                if (fn !== 'retrievePlayerSeasons') expect(html, fn).toContain('id="player-season-passing"');
            } finally {
                spy.mockRestore();
            }
        }
    }, 120_000);

    test('the failed section says so, rather than claiming there is no data', async () => {
        const sdv = await import('../src/resources/sdv');
        const spy = vi.spyOn(sdv, 'retrievePlayerGames').mockRejectedValue(new Error('games route is down'));
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).toContain('id="player-game-log-unavailable"');
            // "No games for 2024" would be a lie about a player who played 13
            expect(html).not.toContain('No games for 2024');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('a past season whose rows failed names no team, not the identity\'s current one', async () => {
        // CodeRabbit on #267: McCord's identity is Syracuse (2024), but 2023 was
        // Ohio State -- with the season rows down, the header must not guess
        const sdv = await import('../src/resources/sdv');
        expect(await renderPage('cfb', '4433971', 2023)).toContain('season with Ohio State:');
        const spy = vi.spyOn(sdv, 'retrievePlayerSeasons').mockRejectedValue(new Error('seasons route is down'));
        try {
            const html = await renderPage('cfb', '4433971', 2023);
            expect(html).not.toContain('Syracuse');
            expect(html).not.toContain('teamlogos/ncaa/500/183.png');
            // the career view still falls back to the identity, which IS current
            expect(await renderCareer('cfb', '4433971')).toContain('career with Syracuse:');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('an identity read that FAILED is a 503, never a 404', async () => {
        // CodeRabbit on #267: a timeout or a 500 answered as "no such player"
        // tells a crawler the page does not exist and hides the outage from
        // anything watching status codes. Only a genuine miss is a 404.
        const sdv = await import('../src/resources/sdv');
        const { preparePlayer, PLAYER_UNAVAILABLE } = await import('../src/routes/player');
        const spy = vi.spyOn(sdv, 'retrievePlayer').mockRejectedValue(new Error('identity route is down'));
        try {
            const f = fake('/players/4433971', { id: '4433971' });
            expect(await preparePlayer(f.astro, 'cfb')).toEqual({ unavailable: true });
            expect(f.cache).toEqual([false]);
            expect(f.headers.get('Cache-Control')).toBe('no-store');
        } finally {
            spy.mockRestore();
        }
        // the crosswalk read answers the same way, and a gsis id nobody has still 404s
        const crosswalk = vi.spyOn(sdv, 'resolveEspnAthleteId').mockRejectedValue(new Error('crosswalk is down'));
        try {
            const f = fake('/nfl/players/00-0031381', { id: '00-0031381' });
            expect(await preparePlayer(f.astro, 'nfl')).toEqual({ unavailable: true });
            expect(f.headers.get('Cache-Control')).toBe('no-store');
        } finally {
            crosswalk.mockRestore();
        }
        // and the response the pages return is a 503 with no-store, not the 404 page
        const res = PLAYER_UNAVAILABLE();
        expect(res.status).toBe(503);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        for (const p of ['../src/pages/players/[id].astro', '../src/pages/nfl/players/[id].astro']) {
            const src = readFileSync(new URL(p, import.meta.url)).toString();
            expect(src, p).toContain("'unavailable' in r");
            expect(src, p).toContain('PLAYER_UNAVAILABLE()');
        }
    }, 60_000);
});

describe('a player the API does not have', () => {
    test('404s rather than handing the page an identity shell', async () => {
        const { preparePlayer } = await import('../src/routes/player');
        feed.missing.add('99999999999');
        expect(await preparePlayer(fake('/players/99999999999', { id: '99999999999' }).astro, 'cfb')).toEqual({ notFound: true });
        feed.missing.delete('99999999999');
        // and the page file branches on it -- rendering the marker object would
        // ship an "undefined" page as HTTP 200
        const src = readFileSync(new URL('../src/pages/players/[id].astro', import.meta.url)).toString();
        expect(src).toContain("'notFound' in r");
        expect(src).toContain('Astro.rewrite("/404")');
    }, 60_000);

    test('a malformed id never reaches the API, and the NFL gsis form redirects', async () => {
        const { preparePlayer } = await import('../src/routes/player');
        for (const id of ['kyle', '4433971.0', '', '../../etc']) {
            expect(await preparePlayer(fake(`/players/${id}`, { id }).astro, 'cfb'), id).toEqual({ notFound: true });
        }
        expect(await preparePlayer(fake('/nfl/players/00-0031381?season=2024', { id: '00-0031381' }).astro, 'nfl'))
            .toEqual({ redirect: '/nfl/players/16800?season=2024' });
        expect(await preparePlayer(fake('/nfl/players/00-0000001', { id: '00-0000001' }).astro, 'nfl'))
            .toEqual({ notFound: true });
        // the redirect carries the validated season TEXT: parsing first makes
        // `0000` falsy (param dropped) and rewrites `0202` to `202`, and either
        // way the canonical URL would render the latest season, not 404
        for (const y of ['0000', '0202']) {
            expect(await preparePlayer(fake(`/nfl/players/00-0031381?season=${y}`, { id: '00-0031381' }).astro, 'nfl'), y)
                .toEqual({ redirect: `/nfl/players/16800?season=${y}` });
            expect(await preparePlayer(fake(`/players/4433971?season=${y}`, { id: '4433971' }).astro, 'cfb'), y)
                .toEqual({ notFound: true });
        }
        // a season the player has no rows for is a 404, not an empty page
        expect(await preparePlayer(fake('/players/4433971?season=1999', { id: '4433971' }).astro, 'cfb'))
            .toEqual({ notFound: true });
        const ok = await preparePlayer(fake('/players/4433971?season=2023', { id: '4433971' }).astro, 'cfb') as any;
        expect(ok.season).toBe(2023);
        // no ?season is the CAREER view, not "the latest season" (review on #267)
        const career = await preparePlayer(fake('/players/4433971', { id: '4433971' }).astro, 'cfb') as any;
        expect(career.season).toBeNull();
    }, 60_000);
});

describe('the career view is what `?season=` is absent means', () => {
    test('every season summary, and none of the one-season sections', async () => {
        const html = await renderCareer('cfb', '4433971');
        // every season the player has a row for, OLDEST first -- a career reads
        // forwards (review on #267) -- and each one links to that year's page
        const seasons = bodyRows(html, 'player-season-passing')
            .map((r) => cells(r)[0]).filter((s) => /^\d{4}$/.test(s));
        expect(seasons).toEqual([...new Set(cfb.seasons.data
            .filter((r: any) => r.category === 'passing').map((r: any) => String(r.season)))]
            .toSorted());
        for (const y of seasons) expect(html, y).toContain(`/players/4433971?season=${y}`);
        expect(html).toContain('Career Summary');
        // the three season-only sections are absent, not empty
        for (const id of ['player-game-log-panel', 'player-splits-panel', 'player-team-context']) {
            expect(html, id).not.toContain(`id="${id}"`);
        }
        expect(html).not.toContain('id="player-summary-totals"');
        // canonical and the Dataset describe a career, so neither names a year
        expect(html).toContain('<link rel="canonical" href="https://gameonpaper.com/players/4433971">');
        expect(html).not.toContain('"temporalCoverage"');
        expect(html).toContain('Career Stats: EPA per Play &amp; Season Log');
        // and the dropdown's Career option is the selected one
        expect(html.split('id="player-season"')[1].split('</select>')[0])
            .toContain('<option value="/players/4433971" selected');
    }, 60_000);

    test('the season view adds the game log, the splits and the team context', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        for (const id of ['player-game-log-panel', 'player-splits-panel', 'player-team-context']) {
            expect(html, id).toContain(`id="${id}"`);
        }
        // and the season table narrows to that one season
        expect(bodyRows(html, 'player-season-passing').map((r) => cells(r)[0]).filter((s) => /^\d{4}$/.test(s)))
            .toEqual(['2024']);
    }, 60_000);
});

describe('round-4 review (PR #267)', () => {
    test('breadcrumbs name what you are looking at: Players / Name [/ season]', async () => {
        const crumbs = (html: string) => [...html.matchAll(/<li class="breadcrumb-item[^"]*"[^>]*>([\s\S]*?)<\/li>/g)]
            .map((m) => m[1].replace(/<[^>]*>/g, '').trim());
        expect(crumbs(await renderCareer('cfb', '4433971'))).toEqual(['Players', 'Kyle McCord']);
        expect(crumbs(await renderPage('cfb', '4433971', 2024))).toEqual(['Players', 'Kyle McCord', '2024']);
        // and inside a season the player's own crumb links back to his career page
        const cfb = await renderPage('cfb', '4433971', 2024);
        expect(cfb).toContain('<a href="/players/4433971">Kyle McCord</a>');
        // "Players" is the season hub for CFB (a rusher is not on the passing board);
        // the NFL index is its passing board, as /nfl/players redirects
        expect(cfb).toContain('<a href="/year/2024/players">Players</a>');
        expect(await renderPage('nfl', '16800', 2024)).toContain('<a href="/nfl/year/2024/players/passing">Players</a>');
    }, 60_000);

    test('the season selector says what it is', async () => {
        const html = await renderCareer('cfb', '4433971');
        expect(html).toMatch(/<label class="form-label[^>]*for="player-season"[^>]*>Season<\/label>/);
        expect(html).not.toContain('visually-hidden" for="player-season"');
        // Akshay on #267: the picker shares the bio's row, top-aligned with it,
        // label beside it so the SELECT is what lines up with the bio's top
        const row = html.split('id="player-bio-row"')[1].split('</select>')[0];
        // flex with no gutters, so the picker sits flush on the card's right edge (round 6)
        expect(html).toMatch(/<div class="d-flex flex-column flex-md-row align-items-md-start justify-content-md-between gap-2" id="player-bio-row"/);
        expect(row).toContain('id="player-bio"');
        // flex-wrap: Season, its select, Compare and Pro profile overflowed a 390px phone on one line (#540 design review)
        expect(row).toMatch(/<div class="d-flex flex-wrap align-items-center gap-2 ms-md-auto"[^>]*>\s*<label[^>]*mb-0[^>]*for="player-season"/);
        // the subtitle is GenericPage's meta-description FALLBACK and the player page
        // passes its own description, so the string never reaches the document; what
        // the reader sees is the h1, which already says it
        expect(html).not.toContain('Every season, summarised');
        expect(html).toContain('Career Stats: EPA per Play &amp; Season Log');
    }, 60_000);

    test('an NFL bio labels the college, and the meme list reaches it', async () => {
        const identity = { ...nfl.identity, college: 'Georgia; Wyoming', hometown: null };
        const swap = { ...feed.nfl, identity };
        const before = feed.nfl;
        feed.nfl = swap;
        try {
            const bio = (await renderCareer('nfl', '16800')).split('id="player-bio"')[1].split('</p>')[0];
            // Georgia (ESPN 61) is the meme list; Wyoming is not, and both are labelled
            expect(bio).toContain('College: georgia; Wyoming');
        } finally {
            feed.nfl = before;
        }
    }, 60_000);

    test('a meme-list team lowercases the name beside the jersey number too', async () => {
        // the CFB fixture's team is Syracuse (183); rewrite it to Georgia (61)
        const seasons = cfb.seasons.data.map((r: any) => ({ ...r, team_id: 61, pos_team: 'Georgia' }));
        const before = feed.cfb;
        feed.cfb = { ...cfb, seasons: { ...cfb.seasons, data: seasons } };
        try {
            const html = await renderCareer('cfb', '4433971');
            const head = html.split('id="player-bio"')[0];
            expect(head).toMatch(/<h2 class="mb-0"[^>]*>kyle mccord<\/h2>/);
            expect(head).toContain('QB / #6 / georgia');
            // the <title> keeps the real spelling, as utils/seo.ts documents
            expect(html).toContain('Kyle McCord');
            expect(html).toContain('Georgia logo');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('the game log shades against the league as well as the player', async () => {
        const html = await renderPage('cfb', '4433971', 2024);
        expect(html).toContain('data-shade-toggle="player-game-log"');
        expect(html).toContain('data-shade-mode="player"');
        expect(html).toContain('data-shade-mode="league"');
        // the player's own season has the games to rank, so that is what it opens on
        expect(html).toContain('data-shade-mode="player" selected');
        // Akshay's copy on #267: the question the control answers, and the season
        // the league option's distribution is from; college's population is the nation
        expect(html).toContain('<label class="text-muted text-small mb-0" for="player-game-log-shade">Compare performances against:</label>');
        expect(html).toMatch(/data-shade-mode="player"[^>]*>Player Games<\/option>/);
        // and its population: his position group's games of 5+ plays (audit D1)
        expect(html).toMatch(/data-shade-mode="league"[^>]*Percentile among every QB game of 5\+ plays in the nation that season[^>]*>2024 Percentiles<\/option>/);
        expect(feed.pctlCalls[0]).toEqual([2024, 'cfb', 'QB', GAME_PERCENTILE_MIN_PLAYS]);
        const rows = logRows(html);
        const metrics = [...rows[0].matchAll(/<td[^>]*data-shade-player[^>]*>[\s\S]*?<\/td>/g)].map((m) => m[0]);
        expect(metrics).toHaveLength(3);
        // every metric cell carries BOTH shadings, and the league percentile it would
        // show -- hidden, because the log opened on the player's own season
        for (const cell of metrics) {
            expect(cell).toContain('data-shade-league');
            expect(cell).toContain('data-league-pct');
            expect(cell).toContain('d-none');
        }
        // printed small and suffixed the way the Binion box score prints one
        expect(metrics[0]).toMatch(/<small[^>]*data-league-pct[^>]*> \d+(st|nd|rd|th) %ile<\/small>/);
        // plays is a count, not a performance: no shading, no percentile
        expect(html).not.toMatch(/data-shade-player[^>]*>\s*\d+\s*<small/);
    }, 60_000);

    test('the NFL toggle names the league, not the nation', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        expect(html).toMatch(/Percentile among every WR game of 5\+ plays in the league that season[^>]*>2024 Percentiles<\/option>/);
        expect(feed.pctlCalls[0]).toEqual([2024, 'nfl', 'WR', GAME_PERCENTILE_MIN_PLAYS]);
    }, 60_000);

    test('a game under the play floor is not read against the floored ladder', async () => {
        // a 3-play cameo is not on a ladder of 5+-play games, so it gets no league
        // percentile; the rest of the log keeps theirs
        const games = cfb.games.data.map((g: any, i: number) => (i === 0 ? { ...g, plays: 3 } : g));
        const before = feed.cfb;
        feed.cfb = { ...cfb, games: { ...cfb.games, data: games } };
        try {
            const rows = logRows(await renderPage('cfb', '4433971', 2024));
            expect(rows[0]).not.toContain('data-league-pct');
            expect(rows[0]).not.toMatch(/data-shade-league="hulk-/);
            expect(rows[1]).toContain('data-league-pct');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('a log with no game on the ladder opens on the player shading, not an unshaded league view', async () => {
        const two = cfb.games.data.slice(0, 2).map((g: any) => ({ ...g, plays: 2 }));   // too short to rank AND all under the 5-play floor
        const before = feed.cfb;
        feed.cfb = { ...cfb, games: { ...cfb.games, data: two } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).toContain('data-shade-mode="player" selected');
            expect(html).not.toContain('data-shade-mode="league" selected');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('a position with no cohort keeps the all-player ladder', async () => {
        const before = feed.cfb;
        feed.cfb = { ...cfb, identity: { ...cfb.identity, position: 'Linebacker' } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(feed.pctlCalls[0]).toEqual([2024, 'cfb', null, GAME_PERCENTILE_MIN_PLAYS]);
            expect(html).toContain('Percentile among every player game of 5+ plays in the nation that season');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('a position cohort under the API minimum falls back to every player, same floor', async () => {
        // a 404 for the QB cohort used to mean no league toggle at all; the reader gets
        // the all-player ladder at 5+ plays instead, and the hover says so
        feed.cohortMissing = (args: unknown[]) => args[2] !== null;
        feed.pctlCalls = [];
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            // the steps fire together (a 404 is never cached); the first non-empty IN ORDER wins
            expect(feed.pctlCalls).toEqual([[2024, 'cfb', 'QB', GAME_PERCENTILE_MIN_PLAYS], [2024, 'cfb', null, GAME_PERCENTILE_MIN_PLAYS], [2024, 'cfb', null, 0]]);
            expect(html).toContain('data-shade-toggle="player-game-log"');
            expect(html).toContain('Percentile among every player game of 5+ plays in the nation that season');
            expect(logRows(html)[0]).toContain('data-league-pct');
        } finally {
            feed.cohortMissing = () => false;
        }
    }, 60_000);

    test("the ladder read is the season's roster group, and the hover names it", async () => {
        const seasons = cfb.seasons.data.map((r: any) => (r.season === 2024 ? { ...r, position_group: 'RB' } : r));
        const before = feed.cfb;
        feed.cfb = { ...cfb, seasons: { ...cfb.seasons, data: seasons } };   // identity position stays QB
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(feed.pctlCalls[0]).toEqual([2024, 'cfb', 'RB', GAME_PERCENTILE_MIN_PLAYS]);
            expect(html).toContain('Percentile among every RB game of 5+ plays in the nation that season');
        } finally {
            feed.cfb = before;
        }
    }, 60_000);

    test('and when the floored ladder 404s too, to every player-game with no floor', async () => {
        feed.cohortMissing = (args: unknown[]) => args[2] !== null || (args[3] as number) > 0;
        feed.pctlCalls = [];
        const games = cfb.games.data.map((g: any, i: number) => (i === 0 ? { ...g, plays: 3 } : g));
        const before = feed.cfb;
        feed.cfb = { ...cfb, games: { ...cfb.games, data: games } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(feed.pctlCalls).toEqual([
                [2024, 'cfb', 'QB', GAME_PERCENTILE_MIN_PLAYS], [2024, 'cfb', null, GAME_PERCENTILE_MIN_PLAYS], [2024, 'cfb', null, 0]]);
            expect(html).toContain('data-shade-toggle="player-game-log"');
            expect(html).toContain('Percentile among every player game in the nation that season');
            // no floor on that ladder, so a 3-play game is on it and is read against it
            expect(logRows(html)[0]).toContain('data-league-pct');
        } finally {
            feed.cohortMissing = () => false;
            feed.cfb = before;
        }
    }, 60_000);

    test('with no league distribution there is no toggle, only the player shading', async () => {
        feed.percentiles = false;
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).not.toContain('data-shade-toggle');
            // the game log's own cells, that is: the splits table reads its own distribution
            expect(html.split('id="player-game-log"')[1].split('</table>')[0]).not.toContain('data-league-pct');
            expect(html).toContain('id="player-game-log"');
        } finally {
            feed.percentiles = true;
        }
    }, 60_000);

    test('a season too short to rank opens on the league instead', async () => {
        const two = cfb.games.data.slice(0, 2);
        const before = feed.cfb;
        feed.cfb = { ...cfb, games: { ...cfb.games, data: two } };
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).toContain('data-shade-mode="league" selected');
            // and the percentile text is the one on show
            const rows = logRows(html);
            expect(rows[0]).toContain('data-league-pct');
            expect(rows[0]).not.toMatch(/<small[^>]*d-none[^>]*data-league-pct/);
        } finally {
            feed.cfb = before;
        }
    }, 60_000);
});

describe('nearby ranks on the player page', () => {
    test('CFB passer: four lists, marked once each, only when the flag admits the viewer', async () => {
        rankedRowsCalls = 0;
        const html = await renderPage('cfb', '4433971', 2024);
        expect(rankedRowsCalls).toBe(1);
        const block = html.split('data-neighbor-ranks')[1] ?? '';
        expect((block.match(/data-nb-metric=/g) ?? []).length).toBe(4);
        expect((block.match(/class="table-secondary"/g) ?? []).length).toBe(4);
        expect(block).toContain('Kyle McCord');
        // Akshay on #296: the Team column as PlayerLeaderboardTable renders it (logo + team, linked)
        expect(block).toMatch(/<th class="text-left" colspan="1">Team<\/th>/);
        expect(block).toMatch(/<a href="\/year\/2024\/team\/\d+"><img class="team-logo-\d+ me-2"[^>]*teamlogos\/ncaa\/500\/\d+\.png/);
        // ...and below md one table plus a metric picker: every column but the first is d-none d-md-block
        expect((block.match(/<option value=/g) ?? []).length).toBe(4);
        expect((block.match(/class="col-md-6 mb-3 d-none d-md-block"/g) ?? []).length).toBe(3);
        const { default: Page } = await import('../src/pages/players/[id].astro');
        rankedRowsCalls = 0;
        const off = await container.renderToString(Page, {
            params: { id: '4433971' }, request: new Request('https://gameonpaper.com/players/4433971?season=2024'),
            locals: renderLocals({ preview: true, flagOverrides: { 'rank-neighbors': false } }),
        });
        expect(off).not.toContain('data-neighbor-ranks');
        // program risk #3: the flag-off gate has to stop the read, not just hide
        // the panel around it -- remove the gate at routes/player.ts and this goes red
        expect(rankedRowsCalls).toBe(0);
    }, 60_000);

    test('a failed nearby-ranks read says so, not that there is no ranked row', async () => {
        const sdv = await import('../src/resources/sdv');
        const spy = vi.spyOn(sdv, 'retrieveRankedRows').mockRejectedValue(new Error('ranked rows route is down'));
        try {
            const html = await renderPage('cfb', '4433971', 2024);
            expect(html).toContain('id="player-neighbor-ranks-unavailable"');
            expect(html).not.toContain('data-neighbor-ranks');
        } finally {
            spy.mockRestore();
        }
    }, 60_000);

    test('NFL traded receiver: the lists come from his ranked NYJ row', async () => {
        const html = await renderPage('nfl', '16800', 2024);
        const block = html.split('data-neighbor-ranks')[1] ?? '';
        expect((block.match(/data-nb-metric=/g) ?? []).length).toBe(4);
        expect(block).toContain('data-nb-key="00-0031381"');
    }, 60_000);
});

describe('the Game on Paper Pro link (behind the pro flag)', () => {
    // The free page is public and cached: with 'pro' off it must render exactly what it
    // rendered before the link existed, so the flag has to be the ONLY difference.
    const renderWith = async (locals: Record<string, unknown>, league: 'cfb' | 'nfl' = 'cfb') => {
        const { default: Page } = await import(
            league === 'nfl' ? '../src/pages/nfl/players/[id].astro' : '../src/pages/players/[id].astro');
        const id = league === 'nfl' ? '16800' : '4433971';
        return container.renderToString(Page, {
            params: { id },
            request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/players/${id}?season=2024`),
            locals: { league, ...locals } as any,
        });
    };
    // Astro islands carry a random uid per render; nothing else may differ
    const stable = (html: string) => html.replace(/uid="[^"]*"/g, '');
    const cta = /<a class="btn btn-sm btn-outline-secondary text-nowrap" href="\/pro\/players\/4433971" id="player-pro-cta"[^>]*>Pro profile<\/a>/;
    // the override makes 'pro' public for the request, so the Header's Pro entry shows too
    const headerEntry = '<li><a href="/pro" class="dropdown-item">Game on Paper Pro</a></li>';

    test('flag off: no link, and the page is the flag-on page minus that one element', async () => {
        const off = await renderWith({});
        expect(off).not.toContain('player-pro-cta');
        expect(off).not.toContain('href="/pro');
        const on = await renderWith({ flagOverrides: { pro: true } });
        expect(on).toMatch(cta);
        expect(on).toContain(headerEntry);
        expect(stable(on.replace(cta, '').replace(headerEntry, ''))).toBe(stable(off));
    }, 60_000);

    test('a preview viewer gets the link but not the Header entry, which waits for the flag to be public', async () => {
        const preview = await renderWith({ preview: true });
        expect(preview).toMatch(cta);
        expect(preview).not.toContain(headerEntry);
    }, 60_000);

    test('the NFL twin never gets it: Pro is college only', async () => {
        expect(await renderWith({ preview: true }, 'nfl')).not.toContain('player-pro-cta');
    }, 60_000);
});
