import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { dataChecks, isCheckSummary, problemLabel, summaryUrl, type CheckedLeague, type CheckSummary } from '../src/utils/dataChecks';
import { retrieveDataChecks } from '../src/resources/dataChecks';
import cfb from './fixtures/dataChecks/cfb.json';
import failed from './fixtures/dataChecks/failed.json';
import nfl from './fixtures/dataChecks/nfl.json';

// ACC-2026-0487: the published check results on /data-sources, read from the captured 2026 summaries and held to the
// per-game results they summarize (fixtures/dataChecks/README.md).
const SUMMARY = { cfb, nfl } as unknown as Record<CheckedLeague, CheckSummary>;
const LEAGUES: CheckedLeague[] = ['cfb', 'nfl'];

describe('the numbers match the per-game results', () => {
    test.each(LEAGUES)('%s: games, games that passed, and every labelled rule', (league) => {
        const s = SUMMARY[league], truth = failed[league];
        expect([s.games, s.games_error_free]).toEqual([truth.games, truth.passed]);
        // a labelled rule's count is the games it FAILED; one that only warns has no label, or its warnings would read as failures
        const labelled = Object.fromEntries(Object.entries(s.counts_by_rule).filter(([rule, n]) => n && problemLabel(league, rule)));
        expect(labelled).toEqual(truth.failed);
        // the summary does hold warnings, so the comparison above means something
        expect(Object.keys(s.counts_by_rule).length).toBeGreaterThan(Object.keys(truth.failed).length);
    });

    test('college 2026: the five problems found in the most games', () => {
        expect(dataChecks(SUMMARY.cfb)).toEqual({
            season: 2026, games: 941, passed: 724, passedPct: 76,
            checkedAt: { iso: '2026-12-24T09:55:11Z', text: 'Dec 24, 2026, 9:55 AM UTC' },
            problems: [
                { label: 'A sack was counted as a pass attempt', games: 95, pct: '10.1%' },
                { label: 'One play changed the score by an impossible amount', games: 46, pct: '4.9%' },
                { label: "A team's score went down from one play to the next", games: 40, pct: '4.3%' },
                { label: "The last win probability didn't match the result", games: 25, pct: '2.7%' },
                { label: "The receiving team didn't have the ball after a kickoff", games: 14, pct: '1.5%' },
            ],
            resultsUrl: 'https://github.com/sportsdataverse/sportsdataverse-data/releases/tag/espn_cfb_qa',
        });
    });

    test('a rule that fails one league and warns in the other is a problem only where it fails', () => {
        expect(problemLabel('cfb', 'ytg.td_start_eq_yards_gained')).toBeDefined();
        expect(problemLabel('nfl', 'ytg.td_start_eq_yards_gained')).toBeUndefined();
        expect(problemLabel('nfl', 'ytg.start_matches_down_distance_text')).toBeDefined();
        expect(problemLabel('cfb', 'ytg.start_matches_down_distance_text')).toBeUndefined();
        expect(problemLabel('cfb', 'constructor')).toBeUndefined();
    });

    test('a share is rounded down: 100% only when every game passed', () => {
        const s = { ...SUMMARY.nfl, games: 1000 };
        expect(dataChecks({ ...s, games_error_free: 999 })!.passedPct).toBe(99);
        expect(dataChecks({ ...s, games_error_free: 1000 })!.passedPct).toBe(100);
        expect(dataChecks({ ...s, games: 0, games_error_free: 0 })).toBeNull();
    });
});

test('only a whole summary of the league and season asked for is read', () => {
    expect(isCheckSummary(cfb, 'cfb', 2026)).toBe(true);
    expect(isCheckSummary(cfb, 'nfl', 2026)).toBe(false);
    expect(isCheckSummary(cfb, 'cfb', 2025)).toBe(false);
    for (const bad of [null, 'Not Found', { ...cfb, games: '941' }, { ...cfb, games_error_free: 942 }, { ...cfb, counts_by_rule: null },
        { ...cfb, counts_by_rule: { 'score.monotone': '<b>1</b>' } }, { ...cfb, built_at: undefined }])
        expect(isCheckSummary(bad, 'cfb', 2026)).toBe(false);
});

describe('retrieveDataChecks', () => {
    let asked: string[];
    const answer = (by: Record<string, () => Response>) => vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url);
        return by[url]?.() ?? new Response('Not Found', { status: 404 });
    });
    beforeEach(() => { asked = []; vi.spyOn(console, 'error').mockImplementation(() => {}); });
    afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
    const LAST = summaryUrl('cfb', 2025), THIS = summaryUrl('cfb', 2026), NEXT = summaryUrl('cfb', 2027);

    test("this season's file, and one read", async () => {
        answer({ [THIS]: () => Response.json(cfb) });
        expect((await retrieveDataChecks('cfb', 2026))!.games).toBe(941);
        expect(asked).toEqual([THIS]);
    });
    test('a season with no file yet, or no games yet, shows the last one under its own year', async () => {
        answer({ [THIS]: () => Response.json(cfb) });
        expect((await retrieveDataChecks('cfb', 2027))!.season).toBe(2026);
        expect(asked).toEqual([NEXT, THIS]);
        answer({ [THIS]: () => Response.json(cfb), [NEXT]: () => Response.json({ ...cfb, season: 2027, games: 0, games_error_free: 0, counts_by_rule: {} }) });
        expect((await retrieveDataChecks('cfb', 2027))!.season).toBe(2026);
    });
    test("a failed read or a file that is not a summary falls back to last season's, then to nothing, and never throws", async () => {
        for (const bad of [() => new Response('down', { status: 503 }), () => new Response('<html>'), () => Response.json({ games: 1 })]) {
            asked = [];
            answer({ [THIS]: bad });
            expect(await retrieveDataChecks('cfb', 2026)).toBeNull();
            expect(asked).toEqual([THIS, LAST]);
            answer({ [THIS]: () => Response.json(cfb), [NEXT]: bad });
            expect((await retrieveDataChecks('cfb', 2027))!.season).toBe(2026);
        }
        vi.stubGlobal('fetch', async () => { throw new DOMException('timed out', 'TimeoutError'); });
        expect(await retrieveDataChecks('cfb', 2026)).toBeNull();
        expect(console.error).toHaveBeenCalledTimes(8); // two per bad file, and both reads of the last call
    });
});
