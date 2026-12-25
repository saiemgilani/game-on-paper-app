// test/nba/team.render.test.ts
import { renderLocals } from '../helpers/renderLocals';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
// BB-G15's points over expected reads the Data API with 'bball-poe' on (preview): never from a test
// BB-G51's Shot profile reads the Data API with 'bball-shot-profile' on (preview): never from a test
vi.mock('../../src/resources/shotZones', async (orig) => ({ ...(await orig<typeof import('../../src/resources/shotZones')>()), retrievePlayerShotZones: async () => [], retrieveTeamPlayerShotZones: async () => [], retrieveTeamShotZones: async () => ({ zones: null, rates: [] }), retrieveSeasonFt: async () => null }));
vi.mock('../../src/resources/shotQuality', () => ({ retrieveGameShotQuality: async () => [], retrieveTeamShotQuality: async () => [], retrievePlayerShotQuality: async () => [] }));
// BB-G17's play-style chips read the Data API with 'bball-play-styles' on (preview): never from a test (no row: no chip)
vi.mock('../../src/resources/playStyles', async (orig) => ({ ...(await orig<typeof import('../../src/resources/playStyles')>()), retrievePlayerPlayStyle: async () => [], retrieveTeamPlayStyle: async () => [] }));
import { parseTable, text } from '../helpers/tables';
import { canonicalOf, ldOfType } from '../helpers/jsonLd';
import { apiSeasonPlayerRows } from './rows';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/nba/${name}.json`, import.meta.url)).toString());
const oracle = read('league_context');
// the league's exact 2.5 ft squares (real 2025-26 rows), read by 'bball-shot-views' only
const squares = read('league_context_squares_2026').filter((r: any) => r.kind === 'square');
const shots = read('shots') as any[];
// BB-G52's lineup shot chart reads the Data API with 'bball-lineup-shotchart' on (preview): never from a test
// the real rows of three Nets games (fixtures/lineup-shots.json.gz), by side
vi.mock('../../src/resources/lineupShots', async () => {
    const { gunzipSync } = await import('node:zlib');
    const fx = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/lineup-shots.json.gz', import.meta.url))).toString()).nba;
    return {
        retrieveLineupShotRows: async (_s: number, teamId: number, side: string) => fx.rows.filter((r: any) => (side === 'offense' ? r.team_id : r.opp_team_id) === teamId),
        retrieveLineupCrosswalk: async () => [],
    };
});
// BB-G12's nearby ranks read the Data API with 'bball-rank-neighbors' on (preview): never from a test
vi.mock('../../src/resources/bballNeighbors', async (orig) => ({ ...(await orig<typeof import('../../src/resources/bballNeighbors')>()), retrieveTeamRankRows: async () => [] }));
// BB-G5's season block reads the Data API with 'bball-team-season' on (preview): never from a test
vi.mock('../../src/resources/teamSeason', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/teamSeason')>()),
    retrieveTeamSeason: async () => ({ rates: [], strength: null, games: [], gameRates: [] }),
}));
// BB-G3's Lineups tab reads the Data API with 'bball-lineups' on (preview): never from a test
vi.mock('../../src/resources/lineups', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/lineups')>()),
    retrieveLineups: async () => ({ units: [], names: [], pairs: [] }),
}));
// BB-G4's On/Off section reads the Data API with 'bball-on-off' on (preview): never from a test
vi.mock('../../src/resources/onOff', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/onOff')>()),
    retrieveOnOff: async () => ({ players: [], pairs: [], names: [] }),
}));
// BB-G25's Situations section reads the Data API with 'bball-situational' on (preview): never from a test
vi.mock('../../src/resources/situational', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/situational')>()),
    retrieveSituational: async () => ({ team: [], players: [], units: [], names: [] }),
}));
vi.mock('../../src/resources/nbaShots', async (orig) => ({
    ...(await orig<typeof import('../../src/resources/nbaShots')>()),
    retrieveSeasonPlayerRows: async () => apiSeasonPlayerRows(),
    retrieveLeagueContextRows: async () => [
        ...oracle.hexes.map((h: any) => ({ season: 2026, kind: 'hex', key1: h.i, key2: h.j, attempts: h.attempts, makes: h.makes, fg3a: 0, fg3m: 0 })),
        { season: 2026, kind: 'total', key1: null, key2: null, attempts: 2000, makes: 890, fg3a: 0, fg3m: 0 },
        ...squares,
    ],
    retrieveTeamShots: async (_s: number, teamId: number) => shots.filter((s) => s.team_id === teamId).map((s) => ({ game_id: s.game_id, x_legacy: s.x_legacy, y_legacy: s.y_legacy, shot_distance: s.shot_distance, shot_value: s.shot_value, shot_result: s.shot_result })),
}));

import { NETS_TEAM_ID } from '../../src/nba/data/teams';
import { withoutRoot } from '../helpers/astroRoot';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
// the table tag carries the id, so the slice must start at its opening tag
const tableFrom = (html: string) => html.slice(html.lastIndexOf('<table', html.indexOf('id="nba-roster"')));
async function render(id: string, query = '') {
    const { default: Page } = await import('../../src/pages/nba/team/[id].astro');
    return container.renderToString(Page, { params: { id }, request: new Request(`https://gameonpaper.com/nba/team/${id}${query}`), locals: { preview: true } as App.Locals });
}

describe('/nba/team/[id]', () => {
    test('one h1, the header line from the shots, the six-chart dashboard, the roster table', async () => {
        const html = await render(String(NETS_TEAM_ID), '?season=2026');
        expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
        expect(html).toMatch(/<h1[^>]*>Brooklyn Nets<\/h1>/); // the name once, no tricode: the breadcrumb carries that
        expect(html).toMatch(/<li class="breadcrumb-item active"[^>]*>BKN<\/li>/);
        expect(html).toContain('Brooklyn Nets');
        const mine = shots.filter((s) => s.team_id === NETS_TEAM_ID);
        const makes = mine.filter((s) => s.shot_result === 'Made').length;
        expect(text(html.split('id="nba-line"')[1].split('</p>')[0])).toContain(`${makes}/${mine.length.toLocaleString('en-US')} FG`);
        expect(html).toContain('id="nba-hex-panel"');
        expect(html).toContain('Team'); // Dashboard subjectLabel
        const table = parseTable(tableFrom(html));
        // two header rows (column groups, then the columns), then one row per player
        expect(table.rows.slice(2).length).toBe(apiSeasonPlayerRows().filter((x) => x.team_id === NETS_TEAM_ID).length);
        expect(html).toContain('aria-sort="descending"');
        expect(html.match(/aria-sort=/g)).toHaveLength(1); // the sorted header only
        expect(html).toContain('/assets/css/sticky-table.css');
        expect(html).toContain('id="nba-season"');
        expect(withoutRoot(html)).not.toContain('undefined');
        expect(withoutRoot(html)).not.toContain('NaN');
    });
    test('?mode=pergame relabels the volume columns and the toggle links carry the other mode', async () => {
        const html = await render(String(NETS_TEAM_ID), '?mode=pergame'); // no ?season=: the Totals link must be the bare canonical URL whatever LAST_KNOWN_SEASON is
        expect(html).toContain('MIN/g');
        expect(html).toContain('FGA/g');
        expect(html).toContain(`href="/nba/team/${NETS_TEAM_ID}"`); // Totals: the default
        expect(html).not.toContain('mode=totals');
        expect(html).toMatch(/\?sort=\w+&amp;mode=pergame|\?mode=pergame&amp;sort=\w+/); // sort links keep the mode
        expect(html).toContain('aria-current="true"');
    });
    test('a traded player on the roster carries the across-teams marker', async () => {
        // the shots fixture holds Nets shots only, and the Nets have traded players in the 2026 rows
        const traded = apiSeasonPlayerRows().find((r) => r.team_id === NETS_TEAM_ID && r.n_teams > 1 && r.has_stats)!;
        const html = await render(String(NETS_TEAM_ID), '?season=2026');
        const row = html.split('id="nba-roster"')[1].split('<tbody>')[1].split('</tr>').find((tr) => tr.includes(`/nba/players/${traded.person_id}`))!;
        expect(row).toContain('season totals across teams');
    });
    test("'bball-shot-views' (preview): the shot charts' island gets the league's exact squares, packed; off, none", async () => {
        const packed = squares.map((r: any) => `${r.key1},${r.key2},${r.attempts},${r.makes}`).join(';');
        const html = await render(String(NETS_TEAM_ID), '?season=2026');
        expect(html).toContain(packed);
        const { default: Page } = await import('../../src/pages/nba/team/[id].astro');
        const off = await container.renderToString(Page, { params: { id: String(NETS_TEAM_ID) }, request: new Request(`https://gameonpaper.com/nba/team/${NETS_TEAM_ID}?season=2026`), locals: renderLocals({ preview: true, flagOverrides: { 'bball-shot-views': false } }) });
        expect(off).toContain('nba-roster');
        expect(off).not.toContain(packed.slice(0, 60));
    });
    test('BB-G52: the lineup shot chart (preview): form, line and chart; ?p=&s=off filters it; flag off renders none', async () => {
        const all = await render(String(NETS_TEAM_ID), '?season=2026');
        expect(all).toContain('id="lineup-shots"');
        expect(all).toContain('href="#lineup-shots"');
        // beside the lineup tables it filters: after On/Off (or Lineups) and ahead of the page's own shot charts, on the page and in its nav
        const order = (ids: string[], at: (id: string) => string) => ids.map((id) => all.indexOf(at(id)));
        for (const at of [(id: string) => `id="${id}"`, (id: string) => `href="#${id}"`]) {
            const seen = order(['lineups', 'on-off', 'lineup-shots', 'charts'], at);
            expect(Math.min(...seen)).toBeGreaterThan(-1);
            expect(seen).toEqual([...seen].sort((a, b) => a - b));
        }
        expect(all).toContain('id="lineup-shots-form"');
        expect(all.match(/name="p"/g)).toHaveLength(5);
        expect(all).not.toContain('name="op"'); // the opponent rows are the defense view's
        expect(all).toContain('<input type="hidden" name="season" value="2026"');
        expect(text(all.split('id="lineup-shots-line"')[1].split('</p>')[0])).toContain('Every lineup: ');
        expect(all).toContain('id="lineup-shots-chart"');
        const id = all.split('id="lineup-p1"')[1].split('<option value="')[2].split('"')[0];
        const off = await render(String(NETS_TEAM_ID), `?season=2026&side=defense&p=${id}&s=off`);
        const line = text(off.split('id="lineup-shots-line"')[1].split('</p>')[0]);
        expect(line).toMatch(/ off: /);
        expect(line).toContain('opponent shots');
        expect(off).toMatch(new RegExp(`<option value="${id}" selected`));
        expect(off.match(/name="op"/g)).toHaveLength(5);
        // defense: an opponent player ON (?op=&os=on) narrows the opponent shots, and the line names it
        const y = off.split('id="lineup-op1"')[1].split('<option value="')[2].split('"')[0];
        const opp = await render(String(NETS_TEAM_ID), `?season=2026&side=defense&op=${y}&os=on`);
        const oppLine = text(opp.split('id="lineup-shots-line"')[1].split('</p>')[0]);
        expect(oppLine).toMatch(/^>\s*opponent .+ on: \d/);
        expect(opp).toMatch(new RegExp(`<option value="${y}" selected`));
        expect(opp).toContain('Opponent player 1');
        expect(withoutRoot(all)).not.toContain('undefined');
        expect(withoutRoot(all)).not.toContain('NaN');
        expect(withoutRoot(off)).not.toContain('undefined');
        expect(withoutRoot(off)).not.toContain('NaN');
        expect(withoutRoot(opp)).not.toContain('undefined');
        expect(withoutRoot(opp)).not.toContain('NaN');
        const { default: Page } = await import('../../src/pages/nba/team/[id].astro');
        const flagOff = await container.renderToString(Page, { params: { id: String(NETS_TEAM_ID) }, request: new Request(`https://gameonpaper.com/nba/team/${NETS_TEAM_ID}?season=2026`), locals: renderLocals({ preview: true, flagOverrides: { 'bball-lineup-shotchart': false } }) });
        expect(flagOff).not.toContain('lineup-shots');
    });
});

describe('/nba/team/[id] structured data', () => {
    test('a SportsTeam in the NBA, at the canonical URL, subject of the season Dataset', async () => {
        const html = await render(String(NETS_TEAM_ID), '?season=2025');
        const canonical = canonicalOf(html)!;
        expect(canonical).toBe(`https://gameonpaper.com/nba/team/${NETS_TEAM_ID}?season=2025`);
        const team = ldOfType(html, 'SportsTeam');
        expect(team).toMatchObject({ '@id': `https://gameonpaper.com/nba/team/${NETS_TEAM_ID}#team`, url: canonical, name: 'Brooklyn Nets', sport: 'Basketball', memberOf: { '@type': 'SportsOrganization', name: 'NBA' } });
        expect(team.subjectOf).toMatchObject({ '@type': 'Dataset', name: 'Brooklyn Nets 2024-25 shooting', url: canonical, temporalCoverage: '2024/2025' });
        expect(team.subjectOf.description.length).toBeGreaterThanOrEqual(50);
        expect(team.subjectOf.variableMeasured.length).toBeGreaterThan(0);
        expect(ldOfType(html, 'BreadcrumbList').itemListElement.length).toBe(2); // the league and its index; the page itself is the active crumb
    });
});
