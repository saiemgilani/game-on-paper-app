import { renderLocals } from './helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { METRIC_YEAR } from '../src/utils/constants';

// The all-time boards (S17) rendered with real rows: the top 5 qualified passer-seasons
// by total EPA in each league, from the Data API (fixtures/all-time-passing.json).
// The SDV client is mocked; this pins the RENDER contract: the stated span, the season
// board's table with a Season column, and links into each row's own season.
const fx = JSON.parse(readFileSync(new URL('./fixtures/all-time-passing.json', import.meta.url)).toString());
let failed = false;
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    sdvIngestStamp: async () => undefined,
    retrievePlayerSummaries: async () => fx.cfb_passing,
    // the page files read through routes/allTime.ts loadAllTime
    retrieveAllTimePlayerSeasons: async ({ league }: { league: string }) => (failed ? null : league === 'nfl' ? fx.nfl_passing : fx.cfb_passing),
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

async function render(lg: 'cfb' | 'nfl', metric = 'TEPA') {
    const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
    return container.renderToString(Page, {
        props: { category: 'passing', metric, rows: failed ? null : lg === 'nfl' ? fx.nfl_passing : fx.cfb_passing, stamp: null },
        request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/all-time/players/passing`),
        locals: { league: lg, preview: true } as App.Locals,
    });
}

// the board's rows only: each opens with its Rk cell (the page also carries other tables, e.g. a legend)
const bodyRows = (html: string) => html.split('<tr').filter((r) => r.startsWith('><td class="text-right'));

describe('all-time passing, cfb', () => {
    test('states its span, first season to METRIC_YEAR', async () => {
        const html = await render('cfb');
        expect(html).toContain(`<title>All-Time College Football Passing Leaders, 2004 to ${METRIC_YEAR} | Game on Paper</title>`);
        expect(html).toContain(`<strong>Seasons covered:</strong> 2004 to ${METRIC_YEAR}`);
        expect(html).toContain('All-Time Passing Leaders');
        // the qualifying note states our minimums, with no outside-site credit
        expect(html).toContain('To qualify, min. 14 dropbacks per team-game.');
        expect(html).not.toContain('pro-football-reference');
    }, 60_000);

    test('each row links the player and team in its own season, with a Season column and the all-time position', async () => {
        const html = await render('cfb');
        const rows = bodyRows(html);
        expect(rows).toHaveLength(5);
        expect(html).toContain('href="/players/3917315?season=2018"'); // Kyler Murray
        expect(html).toContain('href="/players/3915511?season=2019"'); // Joe Burrow
        expect(html).toContain('href="/year/2018/team/201"');
        expect(html).toContain('>Season</th>');
        expect(rows[0]).toContain('<td class="text-center numeral" colspan="1">2018</td>');
        // Rk is the position on this board, not the row's rank within its own season (every row is 1st there)
        expect(rows.map((r) => r.match(/<td class="text-right numeral(?: text-nowrap)?" colspan="1">(\d+)<\/td>/)?.[1])).toEqual(['1', '2', '3', '4', '5']);
        // the season board's shading: each row's percentile within its own season
        expect(rows[0]).toContain('hulk-bg-level');
    }, 60_000);

    test('the dropdown offers All-Time, selected', async () => {
        const html = await render('cfb');
        expect(html).toMatch(/<option value="all-time" selected[^>]*>All-Time<\/option>/);
    }, 60_000);
});

describe('a failed read', () => {
    test('says the board is unavailable instead of rendering an empty table', async () => {
        failed = true;
        try {
            const html = await render('cfb');
            expect(html).toContain('id="all-time-unavailable"');
            expect(bodyRows(html)).toHaveLength(0);
            expect(html).not.toContain('>Season</th>');
        } finally { failed = false; }
    }, 60_000);
});

describe('the page files', () => {
    test('read through the loader, in both leagues, and render its rows or the unavailable note', async () => {
        for (const [lg, file, path, link] of [
            ['cfb', '../src/pages/all-time/players/[category].astro', '/all-time/players/passing', 'href="/players/3917315?season=2018"'],
            ['nfl', '../src/pages/nfl/all-time/players/[category].astro', '/nfl/all-time/players/passing', 'href="/nfl/players/00-0010346?season=2013"'],
        ] as const) {
            const { default: Page } = await import(/* @vite-ignore */ file);
            const at = () => container.renderToString(Page, {
                params: { category: 'passing' }, request: new Request(`https://gameonpaper.com${path}`), locals: { preview: true } as any,
            });
            expect(await at(), lg).toContain(link);
            failed = true;
            try { expect(await at(), lg).toContain('id="all-time-unavailable"'); } finally { failed = false; }
        }
    }, 60_000);
});

test('only an authenticated admin carries review overrides into the player dropdown', async () => {
    const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
    const board = (adminAuthed: boolean) => container.renderToString(Page, {
        props: { category: 'passing', metric: 'TEPA', rows: fx.nfl_passing, stamp: null },
        request: new Request('https://gameonpaper.com/preview/nfl/all-time/players/passing?admin_view=preview&flags=pro:off&unrelated=drop'),
        locals: { league: 'nfl', preview: true, adminAuthed } as App.Locals,
    });
    const island = (html: string) => html.match(/<astro-island[^>]*PlayerMetricDropdown[^>]*>/)?.[0];
    expect(island(await board(true))).toContain('&quot;keepSearch&quot;:[0,&quot;&amp;admin_view=preview&amp;flags=pro%3Aoff&quot;]');
    expect(island(await board(false))).not.toContain('keepSearch');
});

describe('the season board', () => {
    test('offers the All-Time option to the public viewer; the flag-off override drops it', async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const at = (on: boolean) => container.renderToString(Page, {
            props: { season: 2025, category: 'passing', metric: 'TEPA' },
            request: new Request('https://gameonpaper.com/year/2025/players/passing'),
            locals: (on ? { league: 'cfb' } : { league: 'cfb', flagOverrides: { 'all-time-leaderboards': false } }) as App.Locals,
        });
        expect(await at(false)).not.toContain('value="all-time"');
        expect(await at(true)).toMatch(/<option value="all-time"[^>]*>All-Time<\/option>/);
        expect(await at(true)).not.toMatch(/<option value="all-time" selected/);
    }, 60_000);
    test('flag off (override), the island props carry no allTime key (the page stays byte-identical to the pre-flag one)', async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const html = await container.renderToString(Page, {
            props: { season: 2025, category: 'passing', metric: 'TEPA' },
            request: new Request('https://gameonpaper.com/year/2025/players/passing'),
            locals: renderLocals({ league: 'cfb', flagOverrides: { 'all-time-leaderboards': false } }),
        });
        expect(html).toContain('<astro-island');
        expect(html).not.toContain('allTime');
    }, 60_000);
});

// Display-trust review of the PR build: the all-time cells must read as the season board's do,
// counts as whole numbers, and equal values share a rank as the season boards print one ("T-4").
describe('all-time cells and ranks', () => {
    // Jayden Daniels' 2023 row as the Data API answers it (cfb/rushing?season=2023&player_id=4426348, 2026-12-01)
    const daniels = { team_id: 99, pos_team: 'LSU', season: 2023, player_id: 4426348, rusher_player_name: 'Jayden Daniels', games: 11, plays: 108, yards: 1174, TEPA: 87.21484377980232, EPAplay: 0.8075448498129845, yardsplay: 10.87037037037037, success: 0.7129629629629629, TEPA_rank: 1, EPAplay_rank: 1, yards_rank: 21, yardsplay_rank: 1, success_rank: 1 };
    const row = (player_id: number, yards: number, season: number) => ({ ...daniels, player_id, yards, TEPA: yards / 10, season, rusher_player_name: `Player ${player_id}` });
    const rows = [row(1, 1500, 2019), daniels, row(2, 1174, 2015), row(3, 900, 2010)];

    async function table(allTime: boolean, metric: string) {
        const { default: Table } = await import('../src/components/leaderboards/PlayerLeaderboardTable.astro');
        return container.renderToString(Table, {
            props: allTime ? { category: 'rushing', metric, rows, allTime: true } : { category: 'rushing', metric, rows: [daniels], season: 2023 },
            request: new Request('https://gameonpaper.com/all-time/players/rushing'),
            locals: { league: 'cfb', preview: true } as App.Locals,
        });
    }
    const rk = (r: string) => r.match(/<td class="text-right numeral(?: text-nowrap)?" colspan="1">([^<]+)<\/td>/)?.[1];
    // the cells md and up show: the phone-only copy of the sorted metric (d-md-none) is left out
    const danielsCells = (html: string) => bodyRows(html).find((r) => r.includes('Jayden Daniels'))!.match(/<td class="text-center(?![^"]*\bd-md-none\b)[^"]*" colspan="1">([^<]*)<\/td>/g)!.map((c) => c.replace(/<[^>]+>/g, '').trim());

    test('tied values share a rank, "T-<n>", and the next value takes its position', async () => {
        expect(bodyRows(await table(true, 'yards')).map(rk)).toEqual(['1', 'T-2', 'T-2', '4']);
        // no tie, no T: the position
        expect(bodyRows(await table(true, 'TEPA')).map(rk)).toEqual(['1', '2', '3', '4']);
    }, 60_000);

    test('yards are a whole count, and each cell reads exactly as the season board renders it', async () => {
        const allTime = danielsCells(await table(true, 'EPAplay'));
        const season = danielsCells(await table(false, 'EPAplay'));
        // all-time: Season, Games, Carries, Yards, EPA, Yards/Rush, EPA/Rush, Rush SR%; the season board has no Season column
        // (a preview render: 'football-count-grouping' groups the yards on both boards, and the Season stays a year)
        expect(allTime).toEqual(['2023', '11', '108', '1,174', '87.21', '10.87', '0.81', '71.3%']);
        expect(allTime.slice(1)).toEqual(season);
    }, 60_000);

    // design review 2026-12-01 §5: at 390 px the sorted metric (EPA/Rush, the 9th column) was off-screen
    test('phones: the sorted metric is the cell right after Player, the same cell the desktop column renders', async () => {
        for (const allTime of [true, false]) {
            const html = await table(allTime, 'EPAplay');
            const r = bodyRows(html).find((x) => x.includes('Jayden Daniels'))!;
            const cells = [...r.matchAll(/<td class="([^"]*)" colspan="1">([\s\S]*?)<\/td>/g)].map((m) => ({ cls: m[1], text: m[2].replace(/<[^>]+>/g, '').trim() }));
            // Rk, Player, then the phone copy
            expect(cells[1].text).toBe('Jayden Daniels');
            expect(cells[2]).toEqual({ cls: expect.stringMatching(/\bd-md-none\b/), text: '0.81' });
            // the desktop column is hidden below md, and is the copy's twin (value and shading)
            const twin = cells.filter((c) => /\bd-none d-md-table-cell\b/.test(c.cls));
            expect(twin).toHaveLength(1);
            expect(twin[0].text).toBe('0.81');
            expect(twin[0].cls.replace('d-none d-md-table-cell', '').trim()).toBe(cells[2].cls.replace('d-md-none', '').trim());
            expect(cells.filter((c) => /\bd-md-none\b/.test(c.cls))).toHaveLength(1);
            // its head sits after Player too, named for the metric
            const head = html.slice(html.indexOf('<thead'), html.indexOf('</thead>'));
            // (a preview render draws the metric-help "?" above the title, 'metric-help-above'; the title stays first)
            expect(head).toMatch(/>Player<\/th>\s*<th class="text-center d-md-none"[^>]*><span class="metric-help-above[^"]*"><span>EPA\/Rush/);
        }
    }, 60_000);

    test('phones: the methodology intro folds behind a disclosure, rendered open so md and up are unchanged', async () => {
        const html = await render('cfb');
        expect(html).toMatch(/<details class="leaderboard-intro" open data-phone-fold>\s*<summary class="d-md-none[^"]*">About this data<\/summary>\s*<p(?: data-intro)? class="m-0 mb-2 text-muted text-small">The top 100 player-seasons/);
        // the span line and the table stay outside the fold
        expect(html.indexOf('<strong>Seasons covered:</strong>')).toBeLessThan(html.indexOf('<details class="leaderboard-intro"'));
        expect(html).toContain("window.matchMedia('(max-width: 767.98px)')");
    }, 60_000);
});

describe('all-time passing, nfl', () => {
    test('the nfl span and per-season links, the same player twice', async () => {
        const html = await render('nfl');
        expect(html).toContain(`<strong>Seasons covered:</strong> 2002 to ${METRIC_YEAR}`);
        expect(html).toContain('href="/nfl/players/00-0010346?season=2013"');
        expect(html).toContain('href="/nfl/players/00-0010346?season=2004"');
        expect(html).toContain('href="/nfl/year/2004/team/11"');
        expect(html).not.toContain('teamlogos/ncaa/');
        expect(html).not.toContain('FBS');
    }, 60_000);
});

// Nov 17 decisions on #361: a rate board states its sample floor, and the NFL board hides Catch %.
describe('the decisions on #361', () => {
    async function board(lg: 'cfb' | 'nfl', category: string, metric: string) {
        const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
        return container.renderToString(Page, {
            props: { category, metric, rows: [], stamp: null },
            request: new Request(`https://gameonpaper.com${lg === 'nfl' ? '/nfl' : ''}/all-time/players/${category}`),
            locals: { league: lg, preview: true } as App.Locals,
        });
    }

    test('a rate metric states the cross-season sample floor; a total does not', async () => {
        expect(await board('cfb', 'passing', 'EPAplay')).toContain('<span id="all-time-min-sample">150 dropbacks</span>');
        expect(await board('nfl', 'rushing', 'yardsplay')).toContain('<span id="all-time-min-sample">75 carries</span>');
        expect(await board('cfb', 'receiving', 'catchpct')).toContain('<span id="all-time-min-sample">40 targets</span>');
        expect(await board('cfb', 'passing', 'TEPA')).not.toContain('all-time-min-sample');
    }, 60_000);

    test('the NFL all-time receiving board has no Catch % column or option; the cfb one keeps it', async () => {
        const nfl = await board('nfl', 'receiving', 'TEPA');
        expect(nfl).not.toContain('Catch %');
        expect(nfl).not.toContain('value="catchpct"');
        const cfb = await board('cfb', 'receiving', 'TEPA');
        expect(cfb).toContain('>Catch %');
        expect(cfb).toContain('value="catchpct"');
    }, 60_000);

    test('the NFL season receiving board keeps Catch %', async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const html = await container.renderToString(Page, {
            props: { season: 2025, category: 'receiving', metric: 'TEPA' },
            request: new Request('https://gameonpaper.com/nfl/year/2025/players/receiving'),
            locals: { league: 'nfl', preview: true } as App.Locals,
        });
        expect(html).toContain('value="catchpct"');
    }, 60_000);
});

test('the guest boundary keeps the full-board tie without revealing the sixth receiver', async () => {
    // Sort the six top TEPA qualifiers in this capture by targets. Diggs
    // and Williams each have 102. This is a ranking control, not a full NFL year.
    const capture = JSON.parse(readFileSync(new URL('./fixtures/nfl-player-consistency-2025.json', import.meta.url)).toString());
    const rows = capture.receiving.slice(0, 6).sort((a: { targets: number }, b: { targets: number }) => b.targets - a.targets);
    const { default: Page } = await import('../src/components/leaderboards/AllTimePage.astro');
    const board = (plusTeaser: boolean) => container.renderToString(Page, {
        props: { category: 'receiving', metric: 'targets', rows, stamp: null },
        request: new Request('https://gameonpaper.com/nfl/all-time/players/receiving?sort=targets'),
        locals: { league: 'nfl', preview: true, plusTeaser } as App.Locals,
    });
    const preview = await board(true);
    const full = bodyRows(await board(false)), guest = bodyRows(preview);
    expect(full).toHaveLength(6);
    expect(guest).toHaveLength(5);
    expect(full[5]).toContain('J.Williams');
    expect(full[5]).toContain('>T-5</td>');
    expect(guest[4]).toContain('S.Diggs');
    expect(guest[4]).toContain('>T-5</td>');
    expect(preview).not.toContain('J.Williams');
    expect(preview).not.toContain('00-0037240');
});
