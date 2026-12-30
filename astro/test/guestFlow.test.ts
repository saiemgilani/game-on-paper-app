import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { replayGuestScoring } from '../scripts/lib/guest-scoring';

describe.each([
    ['nba', '401909088', 2880], ['wnba', '401856902', 2400], ['mbb', '401823353', 2400], ['wbb', '401812873', 3300],
] as const)('%s guest game flow', (league, id, seconds) => {
    const raw = gunzipSync(readFileSync(new URL('./fixtures/game-flow-' + league + '-' + id + '.json.gz', import.meta.url))).toString();
    const load = () => {
        const game = JSON.parse(raw);
        const replay = () => replayGuestScoring(league, id, JSON.stringify(game));
        return { game, replay };
    };

    test('the game clock counts down within each period, including the three WBB overtime resets', () => {
        const { game, replay } = load();
        expect(replay).not.toThrow();
        if (league === 'wbb') expect(game.pbp.at(-1).period_number).toBe(7);
        const index = game.pbp.findIndex((p: { start_game_seconds_remaining: number }) => p.start_game_seconds_remaining < game.pbp[0].start_game_seconds_remaining);
        const later = game.pbp[index + 1];
        const old = later.clock_display_value;
        later.clock_display_value = game.pbp[0].clock_display_value;
        expect(replay).toThrow('clock');
        later.start_game_seconds_remaining = game.pbp[0].start_game_seconds_remaining;
        expect(replay).toThrow('clock');
        later.clock_display_value = old;
        expect(replay).toThrow('clock');
    });

    test('both sides cover the actual duration even if the same wrong duration appears twice', () => {
        const { game, replay } = load();
        for (const row of game.flow) {
            expect(row.game_seconds).toBe(seconds);
            row.game_seconds += 300;
        }
        expect(replay).toThrow('duration');
    });

    test('a numeric team identifier cannot double as its opponent in string form', () => {
        const { game, replay } = load();
        const [final] = game.schedule;
        const away = final.away_id;
        final.away_id = String(final.home_id);
        for (const play of game.pbp) if (play.team_id === away) play.team_id = final.away_id;
        if (league === 'mbb' || league === 'wbb') {
            for (const row of game.flow) {
                if (row.is_home) row.opp_team_id = final.away_id;
                else row.team_id = final.away_id;
            }
        }
        expect(replay).toThrow('scoring sides');
    });

    test('the scoring timeline independently determines each lead time and average margin', () => {
        const { game, replay } = load();
        const [home, away] = game.flow;
        // Both rows still agree with each other and sum to the final duration.
        home.lead_sec++;
        away.trail_sec++;
        home.trail_sec--;
        away.lead_sec--;
        expect(replay).toThrow('lead time');
        const second = load();
        second.game.flow[0].avg_margin++;
        second.game.flow[1].avg_margin--;
        expect(second.replay).toThrow('average margin');
    });

    test('scoreless plays still belong to this matchup and reach the final buzzer', () => {
        const { game, replay } = load();
        const end = game.pbp.at(-1);
        expect(end.scoring_play).toBe(false);
        end.team_id = Number(id);
        expect(replay).toThrow('play team');
        end.team_id = null;
        while (game.pbp.at(-1).start_game_seconds_remaining === 0) game.pbp.pop();
        expect(replay).toThrow('final buzzer');
    });
});
