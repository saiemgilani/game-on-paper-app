import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coherentPartial, edgeLabel, isRateEdge, momentSwing, momentText, MOMENT_MAX_CHARS, MOMENT_MIN_SWING, storyFromRows, storyMatchesHeader, storyView, marginEdges, STORY_EDGES, type GameStory, type GameStoryRows } from '../src/utils/gameStory';

// Real games, written by python/game_story.py from sportsdataverse-py's game story (python/tests/fixtures/game_story):
// a college overtime game, an NFL tie (GB 40, DAL 40) and an NBA game.
const load = (name: string): GameStory => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8'));
const cfb = load('game-story-cfb-401628333.json');
const tie = load('game-story-nfl-401772921.json');
const nba = load('game-story-nba-401810169.json');

describe('storyView', () => {
    it('lists the three largest edges in rank order, the winner first', () => {
        const v = storyView(cfb, true)!;
        expect(v.decided).toBe(true);
        expect(v.edges).toHaveLength(STORY_EDGES);
        expect(v.edges.map((e) => e.rank)).toEqual([1, 2, 3]);
        expect(v.edges[0].points_worth).toBeGreaterThan(0);
        expect(v.winnerId).toBe(cfb.summary.winner_team_id);
        expect(v.runs[0].team_id).toBe(v.winnerId);
        expect(v.performers[0].team_id).toBe(v.winnerId);
        expect(v.unitLabel).toBe('EPA');
        expect(v.moment?.rule).toBe('max_abs_wpa');
    });

    // NM-0172: the NFL page's Margin table lists success rate and turnovers already
    it('leaves out the edges the page lists elsewhere, the next largest taking their places', () => {
        const listed = marginEdges({ success: 0.02, turnovers: 0, havoc: 0.1 });
        expect(listed).toEqual(['success_rate', 'turnovers']);
        expect(marginEdges({ success: 0.02, turnovers: null })).toEqual(['success_rate']);
        expect(marginEdges(undefined)).toEqual([]);
        expect(storyView(tie, true)!.edges.map((e) => e.edge)).toEqual(['passing', 'red_zone', 'success_rate']);
        expect(storyView(tie, true, null, listed)!.edges.map((e) => e.edge)).toEqual(['passing', 'red_zone', 'other']);
        // a story with nothing else keeps what it has: the panel does not vanish
        const only = { ...tie, edges: tie.edges.filter((e) => listed.includes(e.edge)) };
        expect(storyView(only, true, null, listed)!.edges.map((e) => e.edge)).toEqual(['success_rate', 'turnovers']);
    });

    it('reads a tie from the home side, with no winner', () => {
        const v = storyView(tie, true)!;
        expect(v.decided).toBe(false);
        expect(v.winnerId).toBeNull();
        expect(v.margin).toBe(0);
        expect(v.performers[0].team_id).toBe(tie.summary.home_team_id);
    });

    it('keeps basketball in points, and the four-factor parts add up to the margin', () => {
        const v = storyView(nba, false)!;
        expect(v.unitLabel).toBe('Pts');
        const acct = nba.edges.filter((e) => e.kind === 'accounting').reduce((s, e) => s + (e.points_worth ?? 0), 0);
        expect(acct).toBeCloseTo(nba.summary.margin, 9);
    });

    it("shows a story only when it agrees with the page's header: both teams, both scores", () => {
        const s = cfb.summary;
        const header = { homeId: s.home_team_id, awayId: s.away_team_id, homeScore: s.home_score, awayScore: s.away_score };
        expect(storyMatchesHeader(s, header)).toBe(true);
        expect(storyView(cfb, true, header)).toEqual(storyView(cfb, true));
        // the header's fields are strings on ESPN's payload; no header is no check
        expect(storyView(cfb, true, { homeId: String(s.home_team_id), awayId: String(s.away_team_id), homeScore: String(s.home_score), awayScore: String(s.away_score) })).not.toBeNull();
        expect(storyView(cfb, true, null)).not.toBeNull();
        for (const bad of [
            { ...header, homeScore: s.home_score + 1 }, // a play feed that missed a score
            { ...header, awayScore: s.away_score - 1 },
            { ...header, homeId: s.away_team_id, awayId: s.home_team_id }, // sides swapped
            { ...header, homeId: 999999 }, // another game's team
            { ...header, homeScore: '' }, // no score to check against
        ]) {
            expect(storyMatchesHeader(s, bad), JSON.stringify(bad)).toBe(false);
            expect(storyView(cfb, true, bad), JSON.stringify(bad)).toBeNull();
        }
    });

    it("marks a partial play-by-play, checked against the header on the schedule's final", () => {
        // UAB 31, Florida Atlantic 32 (2010): the plays stop in the 3rd at 28-26; sportsdataverse-py tells it on the
        // cfb_schedules final with pbp_partial (ACC-2026-0304)
        const partial = load('game-story-cfb-partial-302450005.json');
        const s = partial.summary;
        const header = { homeId: s.home_team_id, awayId: s.away_team_id, homeScore: 31, awayScore: 32 };
        const v = storyView(partial, true, header)!;
        expect(v.partial).toBe(true);
        expect(v.lastPeriodLabel).toBe('Q3');
        // A period table refreshed separately from its summary may be
        // truncated, duplicate a quarter or carry another cut's score.
        const [first, second, third] = partial.periods;
        for (const periods of [[first, second], [first, second, second],
            [first, second, { ...third, game_id: cfb.summary.game_id }],
            [first, second, { ...third, home_cum: s.home_score }],
            [first, second, { ...third, period_label: 'Q4' }]]) {
            expect(storyView({ ...partial, periods }, true, header)).toBeNull();
        }
        expect(v.winnerId).toBe(2226);
        // the header guard still holds: the last running score (28-26) is not the final
        expect(storyView(partial, true, { ...header, homeScore: 28, awayScore: 26 })).toBeNull();
        // a row without the column (built before the API served it) is read from its periods: Q3 and short of the final
        const { pbp_partial: _p, ...old } = s;
        expect(storyView({ ...partial, summary: old }, true)!.partial).toBe(true);
        // an explicit false, a whole game, and basketball are not partial
        expect(storyView({ ...partial, summary: { ...s, pbp_partial: false } }, true)!.partial).toBe(false);
        expect(storyView(cfb, true)!.partial).toBe(false);
        expect(storyView(tie, true)!.partial).toBe(false);
        expect(storyView(nba, false)!.partial).toBe(false);
        expect(storyView({ ...nba, summary: { ...nba.summary, periods_agree: false, n_periods: 2 } }, false)!.partial).toBe(false);
    });

    it('reconciles every historical partial while preserving early finals and the overtime control', () => {
        const file = new URL('../../python/tests/fixtures/cfb_rebuild.json.gz', import.meta.url);
        const capture: { summary: GameStory['summary'][]; periods: (GameStory['periods'][number] & { game_id: number })[] }
            = JSON.parse(gunzipSync(readFileSync(file)).toString());
        expect(capture.summary).toHaveLength(50);
        expect(capture.summary.filter(s => s.pbp_partial)).toHaveLength(42);
        for (const summary of capture.summary) {
            const periods = capture.periods.filter(r => r.game_id === summary.game_id).sort((a, b) => a.period - b.period);
            expect(coherentPartial(summary, periods), String(summary.game_id)).toBe(summary.pbp_partial);
        }
    });

    it('shows nothing without a story or a priced edge', () => {
        expect(storyView(null, true)).toBeNull();
        expect(storyView(undefined, false)).toBeNull();
        expect(storyView({ ...nba, edges: nba.edges.map((e) => ({ ...e, points_worth: null })) }, false)).toBeNull();
    });
});

describe('labels', () => {
    it('names every edge the game story emits', () => {
        for (const e of [...cfb.edges, ...nba.edges]) expect(edgeLabel(e.edge)).not.toContain('_');
        expect(edgeLabel('success_rate')).toBe('Success Rate');
        expect(isRateEdge('success_rate')).toBe(true);
        expect(isRateEdge('passing')).toBe(false);
    });
});

// The same real games twice: sdv-db's game_story_* rows as a local Data API returned them, and the processor-shaped
// payload (python/game_story.py `_payload`) of the frames that sdv-db build told (test/fixtures/README.md).
describe('storyFromRows', () => {
    const rows = (name: string): GameStoryRows => JSON.parse(readFileSync(join(__dirname, 'fixtures', `game-story-api-${name}.json`), 'utf8'));
    const payload = (name: string): GameStory => load(`game-story-payload-${name}.json`);
    const drop = (o: Record<string, any>) => { const { season: _s, ...rest } = o; return rest; };
    const strip = (s: GameStory) => ({
        summary: drop(s.summary), edges: s.edges.map(drop), moment: s.moment ? drop(s.moment) : null,
        periods: s.periods.map(drop), runs: s.runs.map(drop), performers: s.performers.map(drop),
    });

    it.each(['nba-401910042', 'cfb-401856874'])('reassembles %s exactly as the processor passes it', (name) => {
        expect(strip(storyFromRows(rows(name))!)).toEqual(payload(name));
    });

    it('orders edges by rank and periods by period whatever order the rows arrive in', () => {
        const r = rows('nba-401910042');
        const s = storyFromRows({ ...r, edges: [...r.edges].reverse(), periods: [...r.periods].reverse() })!;
        expect(s.edges.map((e) => e.rank)).toEqual([...s.edges.map((e) => e.rank)].sort((a, b) => a - b));
        expect(s.periods.map((p) => p.period)).toEqual([1, 2, 3, 4, 5]);
    });

    it('reads a string boolean as the warehouse can send it, and gives null without a summary row', () => {
        const r = rows('cfb-401856874');
        expect(storyFromRows({ ...r, summary: [{ ...r.summary[0], decided: 'True', overtime: 'false' }] })!.summary.decided).toBe(true);
        expect(storyFromRows({ ...r, summary: [] })).toBeNull();
        const another = rows('nba-401910042');
        for (const frame of ['moment', 'performers', 'runs', 'edges', 'periods'] as const) {
            expect(storyFromRows({ ...r, [frame]: another[frame] }), frame).toBeNull();
        }
        expect(storyFromRows({ ...r, summary: [...r.summary, ...r.summary] })).toBeNull();
        expect(storyFromRows({ ...r, summary: [{ ...r.summary[0], pbp_partial: 'unknown' }] })).toBeNull();
        // pbp_partial: read as a boolean where the row has it, left out where it does not
        expect(storyFromRows({ ...r, summary: [{ ...r.summary[0], pbp_partial: 'True' }] })!.summary.pbp_partial).toBe(true);
        expect(storyFromRows({ ...r, summary: [{ ...r.summary[0], pbp_partial: 'False' }] })!.summary.pbp_partial).toBe(false);
        expect(storyFromRows({ ...r, summary: [{ ...r.summary[0], pbp_partial: false }] })!.summary.pbp_partial).toBe(false);
        expect('pbp_partial' in storyFromRows(r)!.summary).toBe(false);
        expect(storyView(storyFromRows({ ...r, moment: [] }), true)!.moment).toBeNull();
    });
});

describe('the moment, readable', () => {
    it('names the side the swing moved toward, in points of win probability', () => {
        // a college overtime game: the winner's view reads -29%, so the play moved the game toward the loser
        expect(momentSwing(storyView(cfb, true)!)).toEqual({ teamId: cfb.summary.loser_team_id, points: 29 });
        // the NBA winner's three: +22% toward the winner
        expect(momentSwing(storyView(nba, false)!)).toEqual({ teamId: nba.summary.winner_team_id, points: 22 });
        // a tie has no winner: the home side's view, +52% toward the home side
        expect(momentSwing(storyView(tie, true)!)).toEqual({ teamId: tie.summary.home_team_id, points: 52 });
    });

    it('names no moment when no play moved the win probability MOMENT_MIN_SWING', () => {
        const flat = { ...cfb, moment: { ...cfb.moment!, wpa: 0.02, winner_wpa: 0.02 } };
        expect(MOMENT_MIN_SWING).toBe(0.03);
        expect(momentSwing(storyView(flat, true)!)).toBeNull();
        expect(momentSwing(storyView({ ...cfb, moment: null }, true)!)).toBeNull();
    });

    it("strips the feed's clock stamp, formation, kicking credits and jersey numbers", () => {
        // real moment texts from sdv-db's football game-story tables (2026-12-02 audit)
        expect(momentText('#97 J.Baggett field goal attempt from 30 yards NO GOOD (H: #33 C.Brown, LS: #49 N.Crawford), clock 05:17'))
            .toBe('J.Baggett field goal attempt from 30 yards NO GOOD');
        expect(momentText('(04:48) No Huddle-Shotgun #16 R.Tisdale Jr. pass intercepted by #11 P.Woodland at LSU45 broken up by #6 P.Payton, End Of Play'))
            .toBe('R.Tisdale Jr. pass intercepted by P.Woodland at LSU45 broken up by P.Payton');
        expect(momentText('(Shotgun) R.Tannehill pass short middle to N.Westbrook-Ikhine for 4 yards, TOUCHDOWN.N.Folk extra point is GOOD, Center-M.Cox, Holder-R.Stonehouse.'))
            .toBe('R.Tannehill pass short middle to N.Westbrook-Ikhine for 4 yards, TOUCHDOWN. N.Folk extra point is GOOD');
        expect(momentText('(9:31) C.Santos 51 yard field goal is GOOD, Center-P.Scales, Holder-T.Gill.')).toBe('C.Santos 51 yard field goal is GOOD');
        expect(momentText('(No Huddle, Shotgun) M.Stafford pass short right to P.Nacua to LA 31 for 9 yards (P.Werner).'))
            .toBe('M.Stafford pass short right to P.Nacua to LA 31 for 9 yards (P.Werner).');
    });

    it('leaves a clean text alone and cuts a long one at a word', () => {
        expect(momentText(nba.moment!.text)).toBe(nba.moment!.text);
        expect(momentText(cfb.moment!.text)).toBe(cfb.moment!.text);
        expect(momentText(null)).toBe('');
        const long = 'word '.repeat(60).trim();
        const cut = momentText(long);
        expect(cut.length).toBeLessThanOrEqual(MOMENT_MAX_CHARS);
        expect(cut.endsWith('word…')).toBe(true);
        // no space to cut at: cut at the limit
        expect(momentText('x'.repeat(400))).toHaveLength(MOMENT_MAX_CHARS);
    });

    it('strips a No Huddle tag on its own', () => {
        expect(momentText('(No Huddle) J.Allen pass deep left to K.Coleman for 30 yards')).toBe('J.Allen pass deep left to K.Coleman for 30 yards');
        expect(momentText('No Huddle-J.Allen pass short middle')).toBe('J.Allen pass short middle');
    });
});
