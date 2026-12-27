import { renderLocals } from './helpers/renderLocals';
import { gunzipSync } from 'node:zlib';
import { readFileSync, writeFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { readPregameTalent } from '../src/routes/pregameTalent';

// PreGamePage, both leagues, from real ESPN pregame payloads. The NFL game page
// test next door uses a FINAL game, so PreGamePage never rendered in the suite
// and every college-football default on it (the summary endpoint, the NCAA logo
// path, the 134-team colour ramp) shipped unnoticed on /nfl.
const FIXTURES = {
    nfl: { id: 401872933, file: 'pregame-401872933-nfl.json.gz', home: '1', away: '29' },   // CAR @ ATL, 2026 week 3
    cfb: { id: 401858458, file: 'pregame-401858458-cfb.json.gz', home: '26', away: '2509' }, // PUR @ UCLA, 2026 week 4
} as const;

const payloads = Object.fromEntries(Object.entries(FIXTURES).map(([league, f]) => [
    league,
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${f.file}`, import.meta.url))).toString()),
])) as Record<string, { playbyplay: any; summary: any }>;

// every rank is 24th: on the league's own scale that is hulk-bg-level-3 for the
// NFL (24/32) and hulk-bg-level-8 for cfb (24/134) -- the ramp bug in one class name
const RANK = 24;
// the NFL projection tests set these: the summaries' season and valid_games (served only when the select asks for it)
const proj = vi.hoisted(() => ({ season: 2025, validGames: 10, awayGames: null as number | null }));
const summaryRow = (teamId: string, select: string[] = []) => {
    const row: Record<string, any> = { team_id: Number(teamId), pos_team: `Team ${teamId}`, season: proj.season, net_adj_epa: 0.11, adj_off_epa: 0.2, adj_def_epa: -0.09 };
    if (select.includes('valid_games')) row.valid_games = teamId === '29' && proj.awayGames != null ? proj.awayGames : proj.validGames;
    for (const k of ['net_adj_epa', 'EPAplay_margin', 'yardsplay_margin', 'available_yards_pct_margin', 'success_margin']) {
        row[k] = row[k] ?? 0.05;
        row[`${k}_rank`] = RANK;
    }
    return row;
};

// Real ATL/CAR rows from nfl.espn_schedule: two completed 2025 meetings (division
// rivals play twice) and a SCHEDULED 2026 one. The schedule table carries the
// whole season, so the unplayed game is what leaked into "Previous Meetings".
const MATCHUP_ROWS = [
    { game_id: 401772838, season: 2025, week: 3, season_type: 'regular', start_date: '2025-09-21T17:00:00.000Z', completed: true,
      away_id: 1, away_team: 'Atlanta Falcons', away_abbreviation: 'ATL', away_points: 0,
      home_id: 29, home_team: 'Carolina Panthers', home_abbreviation: 'CAR', home_points: 30 },
    { game_id: 401772882, season: 2025, week: 11, season_type: 'regular', start_date: '2025-11-16T18:00:00.000Z', completed: true,
      away_id: 29, away_team: 'Carolina Panthers', away_abbreviation: 'CAR', away_points: 30,
      home_id: 1, home_team: 'Atlanta Falcons', home_abbreviation: 'ATL', home_points: 27 },
    { game_id: 401873172, season: 2026, week: 18, season_type: 'regular', start_date: '2027-01-10T18:00:00.000Z', completed: false,
      away_id: 1, away_team: 'Atlanta Falcons', away_abbreviation: 'ATL', away_points: null,
      home_id: 29, home_team: 'Carolina Panthers', home_abbreviation: 'CAR', home_points: null },
];

const NAME_KEY: Record<string, string> = { passing: 'passer_player_name', rushing: 'rusher_player_name', receiving: 'receiver_player_name' };
const playerRow = (table: string, teamId: string) => ({
    [NAME_KEY[table]]: `${table} leader ${teamId}`, player_id: `${table}-${teamId}`, team_id: Number(teamId),
    position_group: { passing: 'QB', rushing: 'RB', receiving: 'WR' }[table], TEPA_rank: 1,
    TEPA: 30, EPAplay: 0.25, plays: 120, yards: 900, comppct: 0.66, passing_td: 8, rushing_td: 6,
});

// 'pregame-talent': the body the team_talent read answers (null: no rows, as every other unmocked table), or its failure
type TalentRow = { team_id: number, talent_composite: number, blue_chip_ratio: number };
const talent = vi.hoisted(() => ({ body: null as { data: unknown[], next: string | null } | null, fails: false, signals: [] as unknown[] }));
const TALENT_2026 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/cfb-team-talent-2026.json.gz', import.meta.url))).toString()) as { data: TalentRow[], next: null };

const fetched: string[] = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => {
        const u = String(url);
        fetched.push(u);
        if (u.includes('/team_talent?')) talent.signals.push(init?.signal);
        const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        const summary = u.match(/football\/(college-football|nfl)\/summary\?event=(\d+)/);
        if (summary) {
            const league = summary[1] === 'nfl' ? 'nfl' : 'cfb';
            if (String(FIXTURES[league].id) !== summary[2]) throw new Error(`summary for the wrong league: ${u}`);
            return json(payloads[league].summary);
        }
        const sdv = u.match(/data\.sportsdataverse\.org\/v1\/(cfb|nfl)\/([a-z_]+)\?(.*)$/);
        if (sdv) {
            const [, league, table, query] = sdv;
            const params = new URLSearchParams(query);
            const teamId = params.get('team_id');
            if (table === 'team_summaries' && teamId) return json({ data: [summaryRow(teamId, (params.get('select') ?? '').split(','))] });
            if (['passing', 'rushing', 'receiving'].includes(table) && teamId) return json({ data: [playerRow(table, teamId)] });
            if (table === 'team_talent' && talent.fails) return new Response('{"detail":"no"}', { status: 400 });
            if (table === 'team_talent' && talent.body) return json(talent.body);
            // the matchup-history read: both sides pinned, one orientation per call
            const [homeId, awayId] = [params.get('home_id'), params.get('away_id')];
            if (league === 'nfl' && homeId && awayId) {
                return json({ data: MATCHUP_ROWS.filter(g => String(g.home_id) === homeId && String(g.away_id) === awayId) });
            }
            return json({ data: [] });
        }
        throw new Error(`unexpected fetch in test: ${u}`);
    },
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const render = async (league: 'cfb' | 'nfl', flagOverrides: Record<string, boolean> = {}, preview = true) => {
    const { id } = FIXTURES[league];
    const { default: PreGamePage } = await import('../src/components/game/PreGamePage.astro');
    const locals = renderLocals({ league, preview, flagOverrides });
    const { season, competitions } = payloads[league].playbyplay.gamepackageJSON.header;
    // read by the route (routes/game.ts), which pregameModels.test.ts drives whole
    const teamTalent = await readPregameTalent(league, locals as App.Locals, season.year, competitions[0].competitors.map((c: any) => c.team.id));
    const html = await container.renderToString(PreGamePage, {
        props: { id, espnGame: payloads[league].playbyplay, league, teamTalent },
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/game/${id}`),
        locals,
    });
    if (process.env.DUMP_HTML) writeFileSync(`${process.env.DUMP_HTML}.${league}.html`, html);
    return html;
};

test.each(['cfb', 'nfl'] as const)('[%s] the public pregame includes the venue and recent form', async (league) => {
    const html = await render(league, {}, false);
    // Both stadium names also appear in the JSON-LD. Check the rendered paragraph.
    const venue = league === 'cfb' ? 'Rose Bowl' : 'Mercedes-Benz Stadium';
    expect(html).toContain(`>${venue}</p>`);
    expect(html).toContain('>Recent Form</h2>');
}, 60_000);

describe('PreGamePage renders a scheduled NFL game as an NFL page', () => {
    let html = '';
    beforeAll(async () => { fetched.length = 0; html = await render('nfl'); }, 60_000);

    test('the whole document arrives with both teams', () => {
        expect(html).toContain('</html>');
        expect(html).toContain('Falcons');
        expect(html).toContain('Panthers');
    });

    test('the ESPN summary is read from the NFL endpoint, so venue and recent form render', () => {
        expect(fetched.some(u => u.includes('football/nfl/summary?event=401872933'))).toBe(true);
        expect(fetched.some(u => u.includes('college-football/summary'))).toBe(false);
        expect(html).toContain('>Mercedes-Benz Stadium</p>');   // gameInfo.venue, summary-only
        expect(html).toContain('Recent Form');             // lastFiveGames, summary-only
    });

    test('every team logo is an NFL logo', () => {
        expect(html).toContain('teamlogos/nfl/500/atl.png');
        expect(html).toContain('teamlogos/nfl/500/car.png');
        expect(html).not.toContain('teamlogos/ncaa/');
    });

    test('rank cells use the 32-team ramp and links stay in the league', () => {
        expect(html).toContain('hulk-bg-level-3');
        expect(html).not.toContain('hulk-bg-level-8');
        expect(html).toContain('href="/nfl/team/1"');
        expect(html).not.toMatch(/href="\/team\/\d+"/);
    });

    test('the schedule reads the league-configured table', () => {
        expect(fetched.some(u => u.includes('/v1/nfl/espn_schedule?'))).toBe(true);
        expect(fetched.some(u => u.includes('/v1/nfl/schedule?'))).toBe(false);
    });

    test('players to watch read the NFL summaries, and recent-form links stay in the league', () => {
        expect(fetched.some(u => u.includes('/v1/nfl/passing?'))).toBe(true);
        expect(fetched.some(u => u.includes('/v1/cfb/passing?'))).toBe(false);
        expect(html).toContain('rushing leader 1');
        expect(html).not.toMatch(/href="\/game\/\d+"/);
    });

    test('previous meetings list every completed game and no scheduled one', () => {
        expect(html).toContain('Previous Meetings');
        // both 2025 meetings, whichever side hosted
        expect(html).toContain('href="/nfl/game/401772838"');
        expect(html).toContain('href="/nfl/game/401772882"');
        // the 2026 game has not been played: it is not history
        expect(html).not.toContain('401873172');
    });

    test('the radar island is told which league it is drawing', () => {
        expect(html).toContain('MatchupRadarChart');
        expect(html).toMatch(/league&quot;:\[0,&quot;nfl&quot;\]/);
    });

    test('game-colours: the radar island gets the per-theme pair with the flag on, and no colours prop without it', async () => {
        const on = await render('nfl', { 'game-colours': true });
        expect(on).toMatch(/colors&quot;:\[0,\{&quot;light&quot;/);
        const off = await render('nfl', { 'game-colours': false });
        expect(off).not.toContain('colors&quot;');
        expect(off).not.toContain('light&quot;');
    }, 120_000);
});

// 'nfl-pregame-projection' (on): the NFL game's projection. Both teams rate 0.11, so the margin is home field alone,
// ATL by 2.1 at 57% (Phi(2.1231 / 12.7683) = 0.566); the fixture is a 2026 game, so a 2025 summary is last season's.
describe('PreGamePage: nfl-pregame-projection', () => {
    const ROOT = 'data-flag="nfl-pregame-projection"';
    const at = async (season: number, validGames: number, flagOverrides: Record<string, boolean> = {}, awayGames: number | null = null) => {
        proj.season = season; proj.validGames = validGames; proj.awayGames = awayGames;
        try { return await render('nfl', flagOverrides); } finally { proj.season = 2025; proj.validGames = 10; proj.awayGames = null; }
    };
    const readsGames = () => fetched.some(u => /\/v1\/nfl\/team_summaries\?.*select=[^&]*valid_games/.test(decodeURIComponent(u)));

    test('flag on, this season, both teams on 4+ games: the projection, from the NFL fit', async () => {
        fetched.length = 0;
        const html = await at(2026, 10);
        expect(html).toContain(ROOT);
        expect(html).toContain('<span>ATL by 2.1</span>');
        expect(html).toContain('57% by Net Adj EPA/play, 2026');
        expect(fetched.some(u => /\/v1\/nfl\/team_summaries\?.*select=[^&]*valid_games/.test(decodeURIComponent(u)))).toBe(true);
    }, 60_000);

    test('flag off: no NFL projection, and no valid_games read or rendered, as before', async () => {
        fetched.length = 0;
        const html = await at(2026, 10, { 'nfl-pregame-projection': false });
        expect(html).not.toContain(ROOT);
        expect(html).not.toContain('by Net Adj EPA/play');
        expect(html).not.toContain('valid_games');
        expect(readsGames()).toBe(false);
    }, 60_000);

    test("'on': a public viewer gets it too", async () => {
        fetched.length = 0;
        const { id } = FIXTURES.nfl;
        const { default: PreGamePage } = await import('../src/components/game/PreGamePage.astro');
        proj.season = 2026;
        try {
            const html = await container.renderToString(PreGamePage, {
                props: { id, espnGame: payloads.nfl.playbyplay, league: 'nfl' },
                request: new Request(`https://gameonpaper.com/nfl/game/${id}`),
                locals: renderLocals({ league: 'nfl', preview: false, flagOverrides: {} }),
            });
            expect(html).toContain(ROOT);
            expect(html).toContain('<span>ATL by 2.1</span>');
            expect(readsGames()).toBe(true);
        } finally { proj.season = 2025; }
    }, 60_000);

    test('the weaker team sets the gate: home on 10 games, away on 3, gets none', async () => {
        const html = await at(2026, 10, {}, 3);
        expect(html).not.toContain(ROOT);
        expect(html).not.toContain('by Net Adj EPA/play');
    }, 60_000);

    test("last season's ratings, or under 4 games: none", async () => {
        for (const html of [await at(2025, 10), await at(2026, 3)]) {
            expect(html).not.toContain(ROOT);
            expect(html).not.toContain('by Net Adj EPA/play');
        }
    }, 120_000);

    test('a college game: the CFB projection, no NFL flag root, and no valid_games read', async () => {
        fetched.length = 0;
        const html = await render('cfb');
        expect(html).toContain('by Net Adj EPA/play');
        expect(html).not.toContain(ROOT);
        expect(fetched.filter(u => u.includes('/v1/cfb/team_summaries?')).some(u => decodeURIComponent(u).includes('valid_games'))).toBe(false);
    }, 60_000);
});

describe('PreGamePage still renders a college game as a college page', () => {
    let html = '';
    beforeAll(async () => { fetched.length = 0; html = await render('cfb'); }, 60_000);

    test('the college-football summary endpoint and the NCAA logos are unchanged', () => {
        expect(fetched.some(u => u.includes('football/college-football/summary?event=401858458'))).toBe(true);
        expect(html).toContain('>Rose Bowl</p>');
        expect(html).toContain('teamlogos/ncaa/500/26.png');
        expect(html).toContain('teamlogos/ncaa/500/2509.png');
        expect(html).not.toContain('teamlogos/nfl/500/');
    });

    test('rank cells keep the 134-team ramp and links keep no prefix', () => {
        expect(html).toContain('hulk-bg-level-8');
        expect(html).not.toContain('hulk-bg-level-3');
        expect(html).toContain('href="/team/26"');
        expect(html).not.toContain('href="/nfl/');
    });

    test('the schedule still reads the cfb `schedule` table', () => {
        expect(fetched.some(u => u.includes('/v1/cfb/schedule?'))).toBe(true);
        expect(fetched.some(u => u.includes('espn_schedule'))).toBe(false);
    });

    test("the radar gets the game's light and dark pairs ('game-colours', previewed here)", async () => {
        // team_info is empty in this mock, so the decision falls back to ESPN's header colours
        const { pickGameColors } = await import('../src/utils/misc');
        const [home, away] = payloads.cfb.playbyplay.gamepackageJSON.header.competitions[0].competitors.map((c: any) => c.team);
        const { light, dark } = pickGameColors(home, away);
        const pair = (p: { home: string, away: string }) => `[0,{&quot;home&quot;:[0,&quot;${p.home}&quot;],&quot;away&quot;:[0,&quot;${p.away}&quot;]}]`;
        expect(html).toMatch(/MatchupRadarChart/);
        expect(html).toContain(`colors&quot;:[0,{&quot;light&quot;:${pair(light)},&quot;dark&quot;:${pair(dark)}}]`);
    });
});

// the captures under test/ still link the four sheets, so the one-sheet page is held to them here
test.each(['nfl', 'cfb'] as const)("'lean-site-css', %s: site-lean.css where the four stylesheets were, and nothing else moves", async (league) => {
    const plain = (h: string) => h.replace(/uid="[^"]*"/g, '');
    const [on, off] = [plain(await render(league)), plain(await render(league, { 'lean-site-css': false }))];
    const four = /<link href="\/assets\/css\/bootstrap\.min\.css"[^>]*>\s*<link href="\/assets\/css\/base\.css"[^>]*>\s*<link href="\/assets\/css\/nav-header\.css"[^>]*>\s*<link href="\/assets\/css\/dark-game\.css"[^>]*>/;
    expect(off).toMatch(four);
    expect(on).toBe(off.replace(four, '<link href="/assets/css/site-lean.css" rel="stylesheet">'));
}, 60_000);

describe('radar percentiles scale to the league', () => {
    test('a 24th-place rank is mid-pack in the NFL and near-elite in cfb', async () => {
        const { generateRadarPercentiles } = await import('../src/utils/radar');
        const pct = (league: 'cfb' | 'nfl') => {
            const axis = generateRadarPercentiles({ EPAplay_off_rank: RANK }, 'Offensive', league)
                .find(p => p.title === 'EPA/Play');
            return axis!.percentile;
        };
        expect(pct('nfl')).toBe(25);  // (32 - 24) / 32
        expect(pct('cfb')).toBe(82);  // (134 - 24) / 134
        // the worst team in the league plots at the bottom of the chart, not at 76
        expect(generateRadarPercentiles({ EPAplay_off_rank: 32 }, 'Offensive', 'nfl').find(p => p.title === 'EPA/Play')!.percentile).toBe(0);
    });
});

// 'championship-gold-contrast' (on) on a scheduled title game: championship.css loads, and with the flag on the body
// carries gold-aa and the flag root so the sheet darkens its gold text in light mode (championshipGoldGamePage.render.test.ts
// covers a finished game's page). The CFB fixture is a regular-season game, so its note is set to a playoff game's.
describe('PreGamePage: championship-gold-contrast on a title game', () => {
    const page = async (gameNote: string, flagOverrides: Record<string, boolean>, preview = true) => {
        const espnGame = structuredClone(payloads.cfb.playbyplay);
        espnGame.gamepackageJSON.header.gameNote = gameNote;
        const { default: PreGamePage } = await import('../src/components/game/PreGamePage.astro');
        return container.renderToString(PreGamePage, {
            props: { id: FIXTURES.cfb.id, espnGame, league: 'cfb' },
            request: new Request(`https://gameonpaper.com/game/${FIXTURES.cfb.id}`),
            locals: renderLocals({ league: 'cfb', preview, flagOverrides }),
        });
    };
    const body = (html: string) => html.match(/<body[^>]*>/)?.[0];
    const TITLE = 'College Football Playoff Semifinal at the Cotton Bowl';

    test('flag on: championship.css loads and the body carries gold-aa and the flag root', async () => {
        const html = await page(TITLE, {});
        expect(html).toContain('<link href="/assets/css/championship.css" rel="stylesheet">');
        expect(body(html)).toBe('<body class="gold-aa" data-flag="championship-gold-contrast">');
        expect(html.split('gold-aa').length - 1).toBe(1);
    }, 60_000);

    test("'on': a public viewer gets it too", async () => {
        expect(body(await page(TITLE, {}, false))).toBe('<body class="gold-aa" data-flag="championship-gold-contrast">');
    }, 60_000);

    test('flag off (the override, for a preview or a public viewer): the body is bare', async () => {
        for (const html of [await page(TITLE, { 'championship-gold-contrast': false }), await page(TITLE, { 'championship-gold-contrast': false }, false)]) {
            expect(html).toContain('championship.css');
            expect(body(html)).toBe('<body>');
            expect(html).not.toContain('gold-aa');
        }
    }, 120_000);

    test('a game that is not a title game: no championship.css and a bare body, flag on', async () => {
        const html = await page('', {});
        expect(html).not.toContain('championship.css');
        expect(body(html)).toBe('<body>');
    }, 60_000);
});


// 'pregame-talent' (S16): the Roster Talent table, from a real 2026 read of cfb.team_talent. Purdue (2509) is away at UCLA (26).
describe('PreGamePage: pregame-talent', () => {
    const at = async (state: Partial<typeof talent>, flagOverrides: Record<string, boolean> = {}, league: 'cfb' | 'nfl' = 'cfb') => {
        fetched.length = 0;
        Object.assign(talent, state);
        try { return await render(league, flagOverrides); } finally { talent.body = null; talent.fails = false; }
    };
    const reads = () => fetched.filter((u) => u.includes('/team_talent?'));
    /** the table's rows as their cells' text, or null without the table */
    const rows = (html: string) => {
        const block = html.match(/<div data-flag="pregame-talent">[\s\S]*?<\/table>/)?.[0];
        return block ? [...block.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => c[1].trim())) : null;
    };
    const withRows = (edit: (r: TalentRow) => TalentRow | null) => ({ body: { data: TALENT_2026.data.map((r) => edit({ ...r })).filter((r) => r !== null), next: null } });

    test("flag on: both teams' values and ranks, away first, from one read of the game's season", async () => {
        const html = await at({ body: TALENT_2026 });
        expect(rows(html)).toEqual([
            ['#66', '799.8', 'Talent Composite', '811.0', '#61'],
            ['#63', '5.4%', 'Blue-Chip Ratio', '8.2%', '#54'],
        ]);
        expect(reads()).toHaveLength(1);
        // bounded: a stalled read times out and the page goes without the table
        expect(talent.signals.at(-1)).toBeInstanceOf(AbortSignal);
        expect(new URL(reads()[0]).searchParams.get('season')).toBe('2026');
        expect(html).toContain("2026 ranks, among all divisions' teams.");
    }, 60_000);

    test('a value other teams share prints a tied rank, counted from the teams above it', async () => {
        // the 12 real teams at composite 0 sit under 300 others (the table's dense rank says 278)
        const html = await at(withRows((r) => r.team_id === 2509 ? { ...r, talent_composite: 0, blue_chip_ratio: 0 } : r));
        const above = (key: 'talent_composite' | 'blue_chip_ratio') => TALENT_2026.data.filter((r) => r.team_id !== 2509 && r[key] > 0).length;
        expect(above('talent_composite')).toBe(299);
        expect(rows(html)!.map((r) => r.slice(0, 2))).toEqual([['T-#300', '0.0'], [`T-#${above('blue_chip_ratio') + 1}`, '0.0%']]);
    }, 60_000);

    test('a team with no row shows dashes; neither team: no table', async () => {
        const one = rows(await at(withRows((r) => r.team_id === 2509 ? null : r)))!;
        expect(one.map((r) => r.slice(0, 2))).toEqual([['—', '—'], ['—', '—']]);
        expect(one[0].slice(3)).toEqual(['811.0', '#61']);
        const none = await at(withRows((r) => [26, 2509].includes(r.team_id) ? null : r));
        expect(rows(none)).toBeNull();
        expect(none).toContain('</html>');
    }, 120_000);

    test('a failed read, or one that fills its limit, renders the page without the table', async () => {
        // the API cuts at the limit and still answers next: null
        const full = Array.from({ length: 1000 }, (_, i) => TALENT_2026.data[i] ?? { ...TALENT_2026.data[0], team_id: 900_000 + i });
        for (const state of [{ fails: true }, { body: { data: full, next: null } }, { body: { ...TALENT_2026, next: 'more' } }]) {
            const html = await at(state);
            expect(reads().length).toBeGreaterThan(0);
            expect(rows(html)).toBeNull();
            expect(html).toContain('</html>');
        }
    }, 120_000);

    test('flag off, or an NFL game: no table and no read', async () => {
        for (const [flags, league] of [[{ 'pregame-talent': false }, 'cfb'], [{}, 'nfl']] as const) {
            const html = await at({ body: TALENT_2026 }, flags, league); // inside the loop: each render clears the reads
            expect(html).not.toContain('Roster Talent');
            expect(html).not.toContain('pregame-talent');
            expect(reads()).toHaveLength(0);
        }
    }, 120_000);
});
