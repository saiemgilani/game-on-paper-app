import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { edgeLabel, isRateEdge, storyFromRows, storyView, STORY_EDGES, type GameStory, type GameStoryRows } from '../src/utils/gameStory';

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
        expect(storyView(storyFromRows({ ...r, moment: [] }), true)!.moment).toBeNull();
    });
});
