import { expect, test } from 'vitest';
import { storyBoxLines, storyFromRows, storyView, visibleStory } from '../src/utils/gameStory';

const box = [{ team_id: 1, category: 'rushing', athlete_id: '11', athlete: 'Example', rushingAttempts: 2, rushingYards: 30 }];

function rows() {
    const summary: Record<string, unknown> = {
        game_id: 1001, home_team_id: 1, away_team_id: 2, home_score: 17, away_score: 7,
        decided: true, winner_team_id: 1, loser_team_id: 2, margin: 10,
        n_periods: 2, periods_agree: false, overtime: false,
    };
    const periods = [1, 2].map(period => ({
        game_id: 1001, period, period_label: 'Q' + period, is_overtime: false,
        home_pts: 7, away_pts: 0, home_cum: period * 7, away_cum: 0,
    }));
    return { summary: [summary], periods, moment: [], performers: [{ game_id: 1001, team_id: 1, player_id: 11, player_name: "Example", metric: "epa", value: 2 }], runs: [],
        edges: [{ game_id: 1001, rank: 1, points_worth: 2, edge: 'passing' }] };
}

test.each([true, 'True', undefined])('partial final stays behind the preview switch (%s)', flag => {
    const data = rows();
    if (flag !== undefined) data.summary[0].pbp_partial = flag;
    const view = storyView(storyFromRows(data), true);
    expect(view).toMatchObject({ partial: true, lastPeriodLabel: 'Q2' });
    expect(visibleStory(view, false)).toBeNull();
    expect(visibleStory(view, true)).toBe(view);
    expect(storyBoxLines(view!, box)).toEqual({});
});

test('rejects a malformed flag, mixed game IDs and inconsistent scores', () => {
    const data = rows();
    data.summary[0].pbp_partial = 'maybe';
    expect(storyFromRows(data)).toBeNull();
    data.summary[0].pbp_partial = true;
    data.periods[1].game_id = 2002;
    expect(storyFromRows(data)).toBeNull();
    data.periods[1].game_id = 1001;
    data.periods[1].home_cum++;
    expect(storyView(storyFromRows(data), true)).toBeNull();
});

test('a complete final remains visible without preview', () => {
    const data = rows();
    Object.assign(data.summary[0], { pbp_partial: false, periods_agree: true, n_periods: 4 });
    data.periods.push(
        { ...data.periods[1], period: 3, period_label: 'Q3', home_pts: 3, home_cum: 17 },
        { ...data.periods[1], period: 4, period_label: 'Q4', home_pts: 0, home_cum: 17, away_pts: 7, away_cum: 7 },
    );
    const view = visibleStory(storyView(storyFromRows(data), true), false);
    expect(view).toMatchObject({ partial: false });
    expect(storyBoxLines(view!, box)['1']).toBeTruthy();
});
