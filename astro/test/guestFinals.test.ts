import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { replayGuestScoring } from '../scripts/lib/guest-scoring';

const capture = (file: string) => JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/' + file + '.json.gz', import.meta.url))).toString());

describe.each([['cfb', '401729745'], ['nfl', '401873094']])('%s captured final', (league, id) => {
    function load() {
        const game = capture('game-' + id + (league === 'nfl' ? '-nfl' : ''));
        const replay = () => replayGuestScoring(league, id, JSON.stringify(game));
        const competition = game.header.competitions[0];
        return { game, competition, sides: competition.competitors, replay };
    }

    test('one matching header and one competitor per side, independent of order', () => {
        const { game, competition, sides, replay } = load();
        const score = replay();
        sides.reverse();
        expect(replay()).toEqual(score);
        sides.push(sides[0]);
        expect(replay).toThrow('competitors');
        sides.pop();
        game.header.competitions.push(competition);
        expect(replay).toThrow('competition');
        game.header.competitions.pop();
        game.header.id = league === 'nfl' ? '401729745' : '401873094';
        expect(replay).toThrow('competition');
    });

    test('a foreign non-scoring play invalidates an otherwise matching final', () => {
        const { game, replay } = load();
        const other = capture(league === 'nfl' ? 'game-401729745' : 'game-401873094-nfl').plays[0];
        const first = game.plays[0];
        expect(replay).not.toThrow();
        for (const key of ['id', 'game_id']) {
            game.plays[0] = { ...first, [key]: other[key] };
            expect(replay).toThrow('play identity');
        }
    });

    test('duplicate or reversed non-scoring rows fail even when the final is unchanged', () => {
        const { game, replay } = load();
        const first = game.plays[0];
        game.plays.splice(1, 0, first);
        expect(replay).toThrow('play order');
        game.plays.splice(0, 3, game.plays[2], first);
        expect(replay).toThrow('play order');
    });

    test('both winner markers must agree with the replay, even when final points match', () => {
        const { sides, replay } = load();
        for (const team of sides) {
            team.winner = !team.winner;
            expect(replay).toThrow('winner');
            team.winner = !team.winner;
        }
    });

    test('a scoreless extra quarter or a shorter play feed cannot pass on total points', () => {
        const { game, sides, replay } = load();
        const zero = capture('game-401873094-nfl').header.competitions[0].competitors[0].linescores[0];
        expect(zero.displayValue).toBe('0');
        sides[0].linescores.push(zero);
        expect(replay).toThrow('period count');
        sides[0].linescores.pop();
        if (league === 'nfl') {
            const quarter = sides[0].linescores[0];
            quarter.displayValue = '';
            expect(replay).toThrow('period score');
            quarter.displayValue = '0';
        }
        game.plays = game.plays.filter((p: { period: number }) => p.period < 4);
        expect(replay).toThrow('period count');
    });

    test('scoring clocks may repeat, never run backwards within a period or disagree with the display clock', () => {
        const { game, replay } = load();
        const plays = game.scoringPlays.filter((p: { period: { number: number } }) => p.period.number === 2);
        const [first, second] = plays;
        const earlier = first.clock;
        first.clock = second.clock;
        expect(replay).not.toThrow();
        second.clock = earlier;
        expect(replay).toThrow('scoring clock');
        first.clock = { ...earlier, displayValue: first.clock.displayValue };
        expect(replay).toThrow('scoring clock');
    });
});

test.each([['nba', '401909088'], ['wnba', '401856902']])('%s cannot play itself even if both flow rows echo the same mapping', (scope, id) => {
    const game = capture('game-flow-' + scope + '-' + id);
    const replay = () => replayGuestScoring(scope, id, JSON.stringify(game));
    expect(replay).not.toThrow();
    const mapping = game.resolve[0];
    for (const away of [mapping[scope + '_home_team_id'], null, '']) {
        mapping[scope + '_away_team_id'] = away;
        for (const row of game.flow) {
            if (row.is_home) row.opp_team_id = away;
            else row.team_id = away;
        }
        expect(replay).toThrow('mapped teams');
    }
});
