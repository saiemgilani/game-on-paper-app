// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { drawsGei, fromDataApi } from '../src/resources/nbaGame';
import { applyRender, type LivePair } from '../src/utils/liveRefresh';
import { travelBoard, travelGames } from '../src/utils/travel';

test('an updated game reads the rebuilt excitement value and never keeps a prior value', () => {
    const read = (gei: number | null, completed = true) => fromDataApi({
        schedule: [{ game_id: 888, season: 2031, home_id: 111, away_id: 222 }],
        pbp: [], team_box: [], player_box: [], play_wp: [], game_team_rates: [], game_player_rates: [],
        game_excitement: [{ gei, completed, lead_changes: 5, max_swing_pts: 11 }],
    }, 'nba').excitement;
    expect(read(8.13)?.gei).toBe(8.13);
    expect(read(6.14)?.gei).toBe(6.14);
    expect(drawsGei(read(6.14))).toBe(true);
    expect(drawsGei(read(6.14, false))).toBe(false);
    expect(drawsGei(read(null))).toBe(false);
});

test('two refreshes advance the play log while preserving the reader’s panel', () => {
    const page = (n: number) => new DOMParser().parseFromString(
        '<details><summary>Plays</summary><ol>' + Array.from({ length: n }, (_, i) => '<li>Play ' + (i + 1) + '</li>').join('') + '</ol></details>', 'text/html');
    const base = page(1).body;
    document.body.innerHTML = base.innerHTML;
    const pair: LivePair = { base, live: new WeakMap() };
    function link(a: Node, b: Node) {
        pair.live.set(a, b);
        a.childNodes.forEach((child, i) => link(child, b.childNodes[i]));
    }
    link(base, document.body);
    try {
        const panel = document.querySelector('details')!;
        panel.open = true;
        for (const count of [2, 3]) {
            expect(applyRender(document, pair, page(count))).toBeGreaterThan(0);
            expect(document.querySelector('details')).toBe(panel);
            expect(panel.open).toBe(true);
            expect(panel.querySelector('li:last-child')?.textContent).toBe('Play ' + count);
        }
    } finally {
        document.body.replaceChildren();
    }
});

test('the travel board keeps ambiguous miles separate and rejects bad opponents', () => {
    const location = { game_id: 1, team_id: 2, opponent_id: 1, is_home: false, dist_from_home_km: 1000, tz_shift_from_home: -2, rest_days: 5 };
    const game = {
        game_id: 1, season_type: 'regular', start_date: '2031-09-20T09:00Z', start_time_tbd: false, completed: false, neutral_site: false,
        venue: null, home_id: 1, home_team: 'Orange', home_division: 'fbs', home_points: null, away_id: 2, away_team: 'Blue',
        away_division: 'fbs', away_points: null,
    };
    const games = travelGames([location, { ...location, game_id: 2, dist_from_home_km: null, rest_days: null }],
        [{ ...game, game_id: 2, start_date: '2031-09-26T09:00Z', start_time_tbd: true }, game], [{ team_id: 2, timezone: 'UTC' }]);
    const [row] = travelBoard(games, 'miles');
    expect(row).toMatchObject({ team: 2, games: 2, trips: 2, early: 1, shortWeeks: 1, backToBack: 1, unknown: 1, zones: 4 });
    expect(row.miles).toBeCloseTo(621.371);
    expect(() => travelGames([location, location], [game], [])).toThrow('duplicate');
    expect(() => travelGames([{ ...location, opponent_id: 3 }], [game], [])).toThrow('disagrees');
});
