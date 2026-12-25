// The season outlook ('bball-odds-history', ACC-2026-0529) on Boston's real 2025-26 simulations (fixtures/README.md: odds-history-bos-2026.json).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeEach, expect, test, vi } from 'vitest';

const DAYS = JSON.parse(readFileSync(new URL('./fixtures/odds-history-bos-2026.json', import.meta.url)).toString());
const SIMS = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/win-spread-sims.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRows: (...a: unknown[]) => sdv.rows(...a) }));
import { retrieveLatestSim, retrieveTeamSims } from '../src/resources/bracketology';
import { dayNumber, dayOf, monthTicks, oddsLines, series, winColumns } from '../src/utils/oddsHistory';
import OddsHistory from '../src/components/nba/OddsHistory.astro';

beforeEach(() => { sdv.rows.mockReset().mockResolvedValue(DAYS); });
const render = async (data: unknown, league = 'nba', odds = true, today?: unknown) => (await AstroContainer.create()).renderToString(OddsHistory, { props: { data, league, label: '2025-26', teamName: 'Boston Celtics', odds, today } as any });

test('a point a day in order, and the months between the first and the last', () => {
    const wins = series([...DAYS].reverse(), 'proj_wins');
    expect(wins.map((p) => dayOf(p.x))).toEqual(DAYS.map((d: any) => d.as_of_date));
    expect(series([{ as_of_date: '2025-10-21', proj_wins: null }, ...DAYS.slice(1)], 'proj_wins')).toHaveLength(DAYS.length - 1);
    expect(monthTicks(dayNumber('2025-10-21'), dayNumber('2026-04-12')).map(dayOf)).toEqual(['2025-11-01', '2025-12-01', '2026-01-01', '2026-02-01', '2026-03-01', '2026-04-01']);
});
test('the section: the wins with their band, a line for each chance, and today\'s numbers', async () => {
    const html = await render(DAYS), last = DAYS.at(-1);
    expect(html).toContain(`Projected wins: ${last.proj_wins.toFixed(1)}`);
    expect(html).toContain('<polygon');
    expect(html.match(/data-odds="/g)).toHaveLength(3);
    expect(html).toContain('latest April 12, 2026');
    expect(html).not.toMatch(/>[^<]*(NaN|undefined)|="[^"\/]*NaN/);
    expect(await render(DAYS, 'nba', false)).not.toContain('data-odds=');
    expect(await render(null)).toContain('temporarily unavailable');
    expect(await render(DAYS.slice(0, 1))).toContain('No 2025-26 projections');
});
test('the read asks for one team\'s season and only the columns drawn', async () => {
    await retrieveTeamSims('mbb', 2026, 150, [...winColumns('mbb'), ...oddsLines('mbb').map((o) => o.key)]);
    expect(sdv.rows.mock.calls[0].slice(0, 3)).toEqual(['mbb', 'season_sims', { season: '2026', team_id: '150', select: 'as_of_date,proj_wins,bid_prob,reg_season_title_prob,conf_tourney_title_prob', order: 'as_of_date', limit: '1000' }]);
});
test('today\'s chances: a bar and a table row for every win total and place worth drawing, in words for the likeliest', async () => {
    const day = SIMS.find((d: any) => d.as_of_date === '2026-02-01'), team = day.teams.find((t: any) => t.team_id === 1610612738), html = await render(DAYS, 'nba', true, { as_of_date: day.as_of_date, ...team });
    const wins = html.split('id="win-spread"')[1].split('id="place-spread"')[0], place = html.split('id="place-spread"')[1];
    // the simulated seasons' own likeliest total, give or take one
    const real = team.wins + team.seasons.indexOf(Math.max(...team.seasons)), said = Number(/win total: (\d+) is the likeliest/.exec(wins)![1]);
    expect(Math.abs(said - real)).toBeLessThanOrEqual(1);
    expect(wins.match(/data-at="/g)!.length).toBe(wins.match(/<tr><th scope="row"/g)!.length);
    const best = Array.from({ length: 15 }, (_, i) => team[`p_seed_${i + 1}`]).reduce((b, p, i, a) => (p > a[b] ? i : b), 0) + 1;
    expect(place).toMatch(new RegExp(`Chance of each place in the East: ${best}(st|nd|rd|th) is the likeliest`));
    expect(html).not.toMatch(/>[^<]*(NaN|undefined)|="[^"\/]*NaN/);
    // settled, missing or failed: nothing drawn, and only the failure is said
    const over = await render(DAYS, 'nba', true, { as_of_date: '2026-04-12', wins: 56, games_remaining: 0, proj_wins: 56, proj_wins_sd: 0, p_seed_2: 1 });
    expect(over).not.toMatch(/id="(win|place)-spread/);
    expect(await render(DAYS)).not.toMatch(/id="(win|place)-spread/);
    expect(await render(DAYS, 'nba', true, null)).toContain('id="win-spread-unavailable"');
    await retrieveLatestSim('nba', 2026, 1610612738, ['wins']);
    expect(sdv.rows.mock.calls[0].slice(0, 3)).toEqual(['nba', 'season_sims', { season: '2026', team_id: '1610612738', select: 'as_of_date,wins', order: '-as_of_date', limit: '1' }]);
});
