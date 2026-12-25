// test/nba/player.render.test.ts
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
// BB-G15's points over expected reads the Data API with 'bball-poe' on (preview): never from a test
// BB-G51's Shot profile reads the Data API with 'bball-shot-profile' on (preview): never from a test
vi.mock('../../src/resources/shotZones', async (orig) => ({ ...(await orig<typeof import('../../src/resources/shotZones')>()), retrievePlayerShotZones: async () => [], retrieveTeamPlayerShotZones: async () => [], retrieveTeamShotZones: async () => ({ zones: null, rates: [] }), retrieveSeasonFt: async () => null }));
vi.mock('../../src/resources/shotQuality', () => ({ retrieveGameShotQuality: async () => [], retrieveTeamShotQuality: async () => [], retrievePlayerShotQuality: async () => [] }));
// BB-G6's Impact panel reads the Data API with 'bball-impact' on (preview): never from a test
vi.mock('../../src/resources/playerImpact', () => ({ retrievePlayerImpact: async () => [] }));
// BB-G7's On/Off section reads the Data API with 'bball-player-on-off' on (preview): never from a test
vi.mock('../../src/resources/playerOnOff', () => ({ retrievePlayerOnOff: async () => ({ teams: [], pairs: [] }) }));
// BB-G17's play-style chips read the Data API with 'bball-play-styles' on (preview): never from a test (no row: no chip)
vi.mock('../../src/resources/playStyles', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playStyles')>()), retrievePlayerPlayStyle: async () => [], retrieveTeamPlayStyle: async () => [] }));
// BB-G27's Value panel reads the Data API with 'bball-war' on (preview): never from a test
vi.mock('../../src/resources/playerWar', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playerWar')>()), retrievePlayerWar: async () => [], retrievePlayerEpv: async () => [] }));
// BB-G19's Play types and Defense panels read the Data API with 'bball-play-types' on (preview): never from a test
vi.mock('../../src/resources/playerPlayTypes', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playerPlayTypes')>()), retrievePlayerSynergy: async () => [], retrievePlayerHustle: async () => [], retrievePlayerMatchupRollup: async () => [], retrievePlayerTopMatchups: async () => [] }));
// BB-G54's Career panel reads the Data API with 'bball-career' on (preview): never from a test
vi.mock('../../src/resources/playerCareer', () => ({ retrievePlayerWarCareer: async () => [], retrievePlayerImpactCareer: async () => [] }));
// BB-G56's Season impact / Current impact rows read the Data API with 'bball-current-impact' on (preview): never from a test
vi.mock('../../src/resources/currentImpact', async (orig) => ({ ...(await orig<typeof import('../../src/resources/currentImpact')>()), retrieveCurrentImpact: async () => [] }));
import { readFileSync } from 'node:fs';
import { text } from '../helpers/tables';
import { canonicalOf, ldOfType } from '../helpers/jsonLd';
import { withoutRoot } from '../helpers/astroRoot';
import { renderLocals } from '../helpers/renderLocals';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/nba/${name}.json`, import.meta.url)).toString());
const players = read('season_players');
const shots = read('shots');
const playerGames = read('player_games');
const oracle = read('league_context');
// the league's exact 2.5 ft squares (real 2025-26 rows), read by 'bball-shot-views' only
const squares = read('league_context_squares_2026').filter((r: any) => r.kind === 'square');
const PID = Number(Object.keys(playerGames)[0]);
const me = players.find((p: any) => p.person_id === PID);
const state = { nullDates: false };
// BB-G25's player Situations section reads the Data API with 'bball-situational' on (preview): never from a test
const psit = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('../../src/resources/situational', async (orig) => ({ ...(await orig<typeof import('../../src/resources/situational')>()), retrievePlayerSituational: async (...a: unknown[]) => { psit.calls.push(a); return []; } }));
// BB-G12's nearby ranks read the Data API with 'bball-rank-neighbors' on (preview): never from a test
vi.mock('../../src/resources/bballNeighbors', async (orig) => ({ ...(await orig<typeof import('../../src/resources/bballNeighbors')>()), retrieveTeamRankRows: async () => [] }));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveLeagueContextRows: async () => [
        ...oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })),
        { season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 },
        ...squares,
    ],
    retrieveSeasonPlayerRows: async () => players.map((p: any) => ({
        season: 2026, person_id: p.person_id, player_name: p.player_name, team_id: p.team_id, team_tricode: p.team_tricode,
        attempts: p.attempts, makes: p.makes, fg3a: p.fg3a, fg3m: p.fg3m, ra_attempts: 0, ra_makes: 0, mid_attempts: 0, mid_makes: 0,
        is_primary: true, n_teams: 1, has_stats: false, gp: null, min_pg: null, fga_total: null, fg_pct: null, efg_pct: null, ts_pct: null,
        usg_pct: null, pie: null, pts_pg: null, fga_pg: null, min_total: null, headshot_href: null,
    })),
    retrievePlayerShots: async (_s: number, id: number) => shots.filter((s: any) => s.person_id === id),
    retrievePlayerGameRows: async () => playerGames[PID].map((g: any) => ({
        season: 2026, person_id: PID, game_id: g.game_id, team_id: g.team_id, team_tricode: 'BKN', attempts: g.attempts, makes: g.makes,
        fg3a: g.fg3a, fg3m: g.fg3m, game_date: state.nullDates ? null : g.date, opponent_id: g.opponent_id, opponent: g.opponent, venue: g.venue, win: g.win,
    })),
    retrievePlayerSeasons: async () => [2025, 2026],
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function render(id: string, season = '') {
    const { default: Page } = await import('../../src/pages/nba/players/[id].astro');
    return container.renderToString(Page, { params: { id }, request: new Request(`https://gameonpaper.com/nba/players/${id}${season}`), locals: { preview: true } as App.Locals });
}

describe('/nba/players/[id]', () => {
    test('renders the header line, the ranks, the explorer island and the season picker', async () => {
        const html = await render(String(PID));
        const mine = shots.filter((s: any) => s.person_id === PID);
        const makes = mine.filter((s: any) => s.shot_result === 'Made').length;
        expect(text(html.split('id="nba-line"')[1].split('</p>')[0])).toContain(`${makes}/${mine.length} FG`);
        expect(html).toContain(me.player_name);
        expect(html).toContain('id="ranks"');
        expect(html).toContain('id="nba-games-panel"');
        expect(html).toContain('id="nba-hex-panel"');
        expect(html).toContain('2024-25');
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
        expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
        // BB-G25 (preview on): the Situations section reads his rows with his team and sits in the page nav
        expect(psit.calls.at(-1)).toEqual(['nba', expect.any(Number), PID, me.team_id]); // the season is today's current one
        expect(html).toContain('id="situations"');
        expect(html).toContain('href="#situations"');
    });
    test("'bball-shot-views' (preview): the shot charts' island gets the league's exact squares, packed; off, none", async () => {
        const packed = squares.map((r: any) => `${r.key1},${r.key2},${r.attempts},${r.makes}`).join(';');
        const html = await render(String(PID), '?season=2026');
        expect(html).toContain(packed);
        const { default: Page } = await import('../../src/pages/nba/players/[id].astro');
        const off = await container.renderToString(Page, { params: { id: String(PID) }, request: new Request(`https://gameonpaper.com/nba/players/${PID}?season=2026`), locals: renderLocals({ preview: true, flagOverrides: { 'bball-shot-views': false } }) });
        expect(off).toContain('nba-hex-panel');
        expect(off).not.toContain(packed.slice(0, 60));
    });
    test('null game dates: the six charts render and the per-game views say unavailable', async () => {
        state.nullDates = true;
        const html = await render(String(PID));
        state.nullDates = false;
        expect(html).toContain('Game-by-game views are unavailable');
        expect(html).toContain('id="nba-hex-panel"');
        expect(html).not.toContain('id="nba-games-panel"');
    });
});

describe('/nba/players/[id] structured data', () => {
    test('a Person on his team, at the canonical URL, subject of the season Dataset', async () => {
        const html = await render(String(PID), '?season=2025');
        const canonical = canonicalOf(html)!;
        expect(canonical).toBe(`https://gameonpaper.com/nba/players/${PID}?season=2025`);
        const person = ldOfType(html, 'Person');
        expect(person.name).toBe(me.player_name);
        // the entity is the player across seasons; url is this season's page
        expect(person['@id']).toBe(`https://gameonpaper.com/nba/players/${PID}#person`);
        expect(person.url).toBe(canonical);
        expect(person.memberOf).toMatchObject({ '@type': 'SportsTeam', sport: 'Basketball', memberOf: { '@type': 'SportsOrganization', name: 'NBA' } });
        expect(person.memberOf.name).toBeTruthy();
        expect(person.memberOf.url).toBe(`https://gameonpaper.com/nba/team/${me.team_id}?season=2025`);
        expect(person.memberOf['@id']).toBe(`https://gameonpaper.com/nba/team/${me.team_id}#team`);
        expect(person.subjectOf.temporalCoverage).toBe('2024/2025');
        expect(person.subjectOf).toMatchObject({ '@type': 'Dataset', url: canonical, isAccessibleForFree: true });
        expect(person.subjectOf.name).toBe(`${me.player_name} 2024-25 shooting`);
        // Google's Dataset needs a description of at least 50 characters
        expect(person.subjectOf.description.length).toBeGreaterThanOrEqual(50);
        // the breadcrumb trail stays beside it
        expect(ldOfType(html, 'BreadcrumbList').itemListElement.length).toBe(2); // the league and its index; the page itself is the active crumb
    });
    test("the current season's page: url and canonical are the bare URL", async () => {
        const html = await render(String(PID));
        const canonical = canonicalOf(html)!;
        expect(canonical).toBe(`https://gameonpaper.com/nba/players/${PID}`);
        expect(ldOfType(html, 'Person').url).toBe(canonical);
        expect(ldOfType(html, 'Person').subjectOf.url).toBe(canonical);
    });
});

describe('/nba/players/[id] thin seasons', () => {
    // utils/seo isThinPlayerSeason: a PAST season under 10 field-goal attempts is noindex (and the player sitemap leaves it out)
    const robots = async (id: number, season = '?season=2025') => {
        const { default: Page } = await import('../../src/pages/nba/players/[id].astro');
        const res = await container.renderToResponse(Page, { params: { id: String(id) }, request: new Request(`https://gameonpaper.com/nba/players/${id}${season}`), locals: { preview: true } as App.Locals });
        expect(res.status).toBe(200);
        return res.headers.get('X-Robots-Tag');
    };
    test('a past season: 9 attempts is noindex; 12 is indexed; a full season is indexed', async () => {
        expect(players.find((p: any) => p.person_id === 1642849).attempts).toBe(9);
        expect(players.find((p: any) => p.person_id === 1630604).attempts).toBe(12);
        expect(await robots(1642849)).toBe('noindex');
        expect(await robots(1630604)).toBeNull();
        expect(await robots(PID)).toBeNull();
    });
    test("the current season's bare URL is never noindex, however few his shots so far", async () => {
        expect(await robots(1642849, '')).toBeNull();
    });
});
