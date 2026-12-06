import { describe, expect, it } from 'vitest';
import { nextUptime } from '../src/resources/uptime';

describe('nextUptime (the API probe, resources/uptime.ts)', () => {
    it('stays quiet while up, and writes nothing', () => {
        expect(nextUptime(null, true, 0)).toEqual({ state: { down: false, fails: 0 }, alert: null, write: false });
    });
    it('one failed probe is not a page; the second in a row is', () => {
        const one = nextUptime(null, false, 1);
        expect(one).toEqual({ state: { down: false, fails: 1 }, alert: null, write: true });
        expect(nextUptime(one.state, false, 2)).toEqual({ state: { down: true, fails: 2, since: 2 }, alert: 'down', write: true });
    });
    it('a pass after one failure clears it without an alert', () => {
        expect(nextUptime({ down: false, fails: 1 }, true, 3)).toEqual({ state: { down: false, fails: 0 }, alert: null, write: true });
    });
    it('alerts once while down, then once when back', () => {
        const down = { down: true, fails: 2, since: 2 };
        expect(nextUptime(down, false, 3)).toEqual({ state: down, alert: null, write: false });
        expect(nextUptime(down, true, 4)).toEqual({ state: { down: false, fails: 0 }, alert: 'up', write: true });
    });
});
