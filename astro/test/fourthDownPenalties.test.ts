/**
 * 'decision-summary' counts only the fourth-down snap that stands (fourthDownDecision), on real processed plays:
 * fixtures/fourth-down-penalties-nfl-2025.json (the Python API's own play rows, see fixtures/README.md), the punt
 * of fixtures/game-401772944-nfl.json.gz and fixtures/fourth-down-kick-penalties-nfl-2025.json (Data API rows).
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { fourthDownActual, fourthDownDecision, fourthDownSummary } from '../src/utils/fourthDown';

const rows = JSON.parse(readFileSync(new URL('./fixtures/fourth-down-penalties-nfl-2025.json', import.meta.url), 'utf8'));
const play = (game: string, id: string) => rows[game].plays.find((p: any) => String(p.id) === id);
const kicks = JSON.parse(readFileSync(new URL('./fixtures/fourth-down-kick-penalties-nfl-2025.json', import.meta.url), 'utf8'));
const nfl944 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/game-401772944-nfl.json.gz', import.meta.url))).toString());

// BAL at BUF 2025 wk 1: 4th & 2, Allen's incompletion, defensive holding on Baltimore -- a first down.
const PENALTY_GO = play('401772918', '4017729182338');
// PHI at MIN 2025 wk 7: Wentz's 4th-down touchdown wiped out by an offensive foul (replayed), Philadelphia's
// delay of game before a field goal try, and Hurts's kneel at 0:02.
const WIPED_OUT = play('401772862', '4017728621400');
const DELAY = play('401772862', '4017728624041');
const KNEEL = play('401772862', '4017728624065');
// LV at DEN 2025 wk 10: a Las Vegas punt with a Denver foul on the return.
const PUNT_FOUL = nfl944.plays.find((p: any) => String(p.id) === '4017729443338');
// DEN 2025: a 60-yard field goal try, no good, with a Leverage foul (a first down, no replay); BUF 2025: a punt with
// Roughing the Kicker (a first down, no replay; the bot said go).
const FG_FIRST_DOWN = kicks['401772729'].plays[0];
const PUNT_FIRST_DOWN = kicks['401772937'].plays[0];

describe('fourthDownDecision', () => {
    test('a run or pass the defense fouled into a first down is a go', () => {
        expect([PENALTY_GO.type.text, PENALTY_GO.first_down_penalty, PENALTY_GO.fourth_down_recommendation]).toEqual(['Penalty', true, 'go']);
        expect(fourthDownDecision(PENALTY_GO)).toBe('go');
        const [buf] = fourthDownSummary([PENALTY_GO], ['2']);
        expect([buf.decisions, buf.agreed]).toEqual([1, 1]);
    });

    test('a punt that stood is a kick, whatever was flagged on the return', () => {
        expect([PUNT_FOUL.punt, PUNT_FOUL.penalty_flag, PUNT_FOUL.penalty_no_play]).toEqual([true, true, false]);
        expect(fourthDownActual(PUNT_FOUL)).toBe('punt');
        expect(fourthDownDecision(PUNT_FOUL)).toBe('punt');
        const [lv] = fourthDownSummary([PUNT_FOUL], ['13']);
        expect([lv.decisions, lv.agreed]).toEqual([1, 1]);
    });

    test("a kick the defense's foul made a first down counts as the kick it was", () => {
        expect([FG_FIRST_DOWN.fg_attempt, FG_FIRST_DOWN.penalty_no_play, FG_FIRST_DOWN.first_down_penalty]).toEqual([true, true, true]);
        expect([PUNT_FIRST_DOWN.punt, PUNT_FIRST_DOWN.punt_play, PUNT_FIRST_DOWN.penalty_no_play, PUNT_FIRST_DOWN.first_down_penalty]).toEqual([false, true, true, true]);
        expect(fourthDownDecision(FG_FIRST_DOWN)).toBe('field_goal');
        expect(fourthDownDecision(PUNT_FIRST_DOWN)).toBe('punt');
        const [den, buf] = fourthDownSummary([FG_FIRST_DOWN, PUNT_FIRST_DOWN], ['11', '2']);
        expect([den.decisions, den.agreed, buf.decisions, buf.agreed]).toEqual([1, 1, 1, 0]);
        expect(buf.wpLost).toBeCloseTo(PUNT_FIRST_DOWN.go_wp - PUNT_FIRST_DOWN.punt_wp, 12);
    });

    test('a pre-snap foul or a snap wiped out and replayed is skipped', () => {
        expect(DELAY.penalty_detail).toBe('Delay of Game');
        expect([WIPED_OUT.pass, WIPED_OUT.penalty_no_play, WIPED_OUT.first_down_penalty]).toEqual([true, true, false]);
        expect(fourthDownActual(WIPED_OUT)).toBe('go');
        expect(fourthDownDecision(WIPED_OUT)).toBeNull();
        expect(fourthDownDecision(DELAY)).toBeNull();
        const [min, phi] = fourthDownSummary([WIPED_OUT, DELAY], ['16', '21']);
        expect([min.decisions, phi.decisions]).toEqual([0, 0]);
    });

    test('a kneel is no decision', () => {
        expect([KNEEL.kneel_down, KNEEL.rush, KNEEL.fourth_down_recommendation]).toEqual([true, true, 'field_goal']);
        expect(fourthDownActual(KNEEL)).toBe('go');
        expect(fourthDownDecision(KNEEL)).toBeNull();
        const [phi] = fourthDownSummary([KNEEL], ['21']);
        expect([phi.decisions, phi.wpLost]).toEqual([0, 0]);
    });
});
