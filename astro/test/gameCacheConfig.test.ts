// getGameCacheConfig's tiers (utils/config): a final a year, a scheduled game an hour inside 24 h of kickoff and a day
// beyond it, anything else (live) the season's refresh. The 24 h cut was dead before: a unitless luxon diff is milliseconds
// only, so `.days` was always 0 and every scheduled game took the hour.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CURRENT_SEASON_CONFIG, getGameCacheConfig } from '../src/utils/config';

const NOW = new Date('2026-12-05T14:00:00Z');
const at = (hours: number) => new Date(NOW.getTime() + hours * 60 * 60 * 1000).toISOString().replace(/:\d\d\.\d{3}Z$/, 'Z'); // ESPN's "YYYY-MM-DDTHH:mmZ"
const status = (name: string, completed = false) => ({ type: { name, completed } }) as any;
const SCHEDULED = status('STATUS_SCHEDULED');

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

describe('getGameCacheConfig', () => {
    test.each([[25], [72], [24 * 30]])('scheduled %i h out: a day', (h) => {
        expect(getGameCacheConfig(at(h), SCHEDULED)).toEqual({ maxAge: 60 * 60 * 24, tags: ['game-scheduled-future', 'favorites-enabled'] });
    });
    test.each([[23], [1]])('scheduled %i h out: an hour', (h) => {
        expect(getGameCacheConfig(at(h), SCHEDULED)).toEqual({ maxAge: 60 * 60, tags: ['game-scheduled-today'] });
    });
    test.each([[0.5, 30 * 60], [0.25, 15 * 60], [0.01, 60], [-2, 60]])('scheduled %f h out: held until kickoff, a minute at least (%i s)', (h, maxAge) => {
        // nothing purges a pregame page at kickoff, so an hour's hold would show it into the game. -2: past kickoff but ESPN
        // still says scheduled (a delayed start) is a minute
        expect(getGameCacheConfig(new Date(NOW.getTime() + h * 60 * 60 * 1000).toISOString(), SCHEDULED)).toEqual({ maxAge, tags: ['game-scheduled-today'] });
    });
    test('in progress: the season refresh with stale-while-revalidate', () => {
        expect(getGameCacheConfig(at(-1), status('STATUS_IN_PROGRESS'))).toEqual({
            maxAge: CURRENT_SEASON_CONFIG.liveGameRefreshRate,
            swr: CURRENT_SEASON_CONFIG.liveGameRefreshRate * 2,
            tags: ['game-in-progress', 'favorites-enabled'],
        });
    });
    test('final: a year, whatever the date', () => {
        expect(getGameCacheConfig(at(-72), status('STATUS_FINAL', true))).toEqual({ maxAge: 60 * 60 * 24 * 7 * 52, tags: ['game-completed', 'favorites-enabled'] });
    });
});
