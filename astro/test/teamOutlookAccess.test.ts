import { expect, test, vi } from 'vitest';
import { inspect, samples } from '../src/admin/accessPolicy';
import { readOutlook } from '../src/routes/basketball/team';

const rows = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRows: rows,
}));

// Run the route's real query builder through the season_sims transport boundary.
// No simulation values are needed to check a reader's requested columns.
for (const league of ['mbb', 'wbb'] as const) {
    const sample = samples.find(s => s.basketballSection?.kind === 'outlook' && s.basketballSection.league === league)!;
    const url = new URL(sample.path, 'https://gameonpaper.com');
    const team = url.pathname.split('/').at(-1)!;
    const season = url.searchParams.get('season')!;
    test.each(['guest', 'plus'] as const)('%s gets only permitted ' + league + ' columns at launch', async tier => {
        const { locals, access } = inspect(sample, { surface: 'launch', tier, addons: [] });
        expect(access).toBe('Open');
        rows.mockReset().mockResolvedValue([]);
        const result = await readOutlook(league, Number(season), Number(team), locals);
        expect(result).toEqual({ odds: tier === 'plus', rows: [] });
        const select = tier === 'guest' ? 'as_of_date,proj_wins'
            : 'as_of_date,proj_wins,bid_prob,reg_season_title_prob,conf_tourney_title_prob';
        expect(rows).toHaveBeenCalledTimes(1);
        expect(rows.mock.calls[0].slice(0, 3)).toEqual([league, 'season_sims', expect.objectContaining({ team_id: team, season, select })]);
    });
    test(league + ' outlook failures retain the no-cache signal', async () => {
        const { locals } = inspect(sample, { surface: 'launch', tier: 'guest', addons: [] });
        rows.mockReset().mockRejectedValue(new Error('unavailable'));
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            expect(await readOutlook(league, Number(season), Number(team), locals)).toEqual({ rows: null, odds: false });
        } finally {
            log.mockRestore();
        }
    });
}
