import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, expect, test, vi } from 'vitest';
import { gunzipSync } from 'node:zlib';
import BasketballCoachesRoute from '../src/components/routes/BasketballCoachesRoute.astro';
import PlayerValue from '../src/components/nba/PlayerValue.astro';
import type { CoachRow } from '../src/utils/coaches';

vi.mock('../src/resources/sdv', async orig => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: vi.fn().mockResolvedValue([]),
}));

function captured(file: string) {
    return JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + file + '.json.gz', import.meta.url))).toString());
}
const pro = captured('bball-coaches-2025');
const college = captured('bball-college-coaches-2025');
const players = captured('player-war');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

async function coachRows(league: 'mbb' | 'wbb' | 'wnba', season: number, rows: CoachRow[]) {
    const page = await container.renderToString(BasketballCoachesRoute, {
        props: { data: { league, seasons: [2026, season], season, board: 'ratings', sort: 'net_rtg', rows } },
        request: new Request(`https://gameonpaper.com/preview/${league}/coaches?season=${season}&admin_view=preview`),
        locals: { league, preview: true } as App.Locals,
    });
    return page.split('<tbody>')[1].split('</tbody>')[0].split('</tr>');
}

test('each 2025 WNBA assignment links its own franchise and season in preview', async () => {
    const assignments = pro.wnba.seasons;
    expect(assignments).toHaveLength(9);
    const rows = await coachRows('wnba', 2025, assignments);
    for (const { coach, team_id } of assignments) {
        const row = rows.find(r => r.includes(`<strong>${coach}</strong>`));
        expect(row, coach).toContain(`href="/preview/wnba/team/${team_id}?season=2025&amp;admin_view=preview"`);
    }
});

test.each(['mbb', 'wbb'] as const)('%s coach links start at the first team dashboard season', async league => {
    // Reuse a captured Duke row to isolate the view year, not to infer who coached in 2018 or 2019.
    const duke = college[league].seasons.filter((r: CoachRow) => r.team_id === 150);
    expect(duke).toHaveLength(1);
    const before = (await coachRows(league, 2018, duke)).join('');
    expect(before).toContain('team-logo-150');
    expect(before).not.toContain('/team/');
    const first = (await coachRows(league, 2019, duke)).join('');
    expect(first).toContain(`href="/preview/${league}/team/150?season=2019&amp;admin_view=preview"`);
});

test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s player value survives each independent read failure', async league => {
    const locals = { league } as App.Locals;
    const proof = players.epvProof.find((r: { league: string }) => r.league === league);
    const epv = await container.renderToString(PlayerValue, {
        props: { season: proof.season, name: String(proof.player_id), war: null, epv: proof.season_row }, locals,
    });
    expect(epv).toContain('id="value-unavailable"');
    expect(epv).toContain('id="value-epv-own"');
    expect(epv).toContain(`in ${proof.season_row[0].games} games`);
    expect(epv).not.toContain('id="value-table"');

    // The college captures cover different players. Keep their readings separate.
    const row = players[league === 'mbb' || league === 'wbb' ? league + 'Team' : league][0];
    const war = await container.renderToString(PlayerValue, {
        props: { season: row.season, name: String(row.player_id), war: [row], epv: null }, locals,
    });
    expect(war).toContain('id="value-epv-unavailable"');
    expect(war).toContain('id="value-war-interval"');
    expect(war).toContain(`>${row.war.toFixed(1)}</td>`);
    expect(war).not.toContain('id="value-epv-own"');
});
