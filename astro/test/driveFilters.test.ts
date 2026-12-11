// G23 'game-drive-filters': the Drives bar's choices and order (utils/driveFilters.ts), which the markup writes and the
// page script reads back.
import { describe, expect, test } from 'vitest';
import { compareDrives, driveDataAttributes, driveGroup, driveVisible, periodMatches, readFacts, resultOptions, type DriveFacts } from '../src/utils/driveFilters';

const drive = (o: Partial<DriveFacts>): DriveFacts => ({ team: '1', period: 1, result: 'Punt', group: '', sr: 0.4, epa: 0, epaPlay: 0, order: 0, ...o });
const none = { team: '', period: '', result: '', sort: '' };

describe('drive filters', () => {
    test('a period choice is a quarter, a half or overtime (any OT period)', () => {
        expect([1, 2, 3, 4, 5, 6].filter((p) => periodMatches('h1', p))).toEqual([1, 2]);
        expect([1, 2, 3, 4, 5, 6].filter((p) => periodMatches('h2', p))).toEqual([3, 4]);
        expect([1, 2, 3, 4, 5, 6].filter((p) => periodMatches('ot', p))).toEqual([5, 6]);
        expect([1, 2, 3, 4, 5, 6].filter((p) => periodMatches('q3', p))).toEqual([3]);
        expect([1, 5].every((p) => periodMatches('', p))).toBe(true);
    });

    test('the groups are the shading guide\'s red and green', () => {
        expect(['TD', 'FG'].map(driveGroup)).toEqual(['score', 'score']);
        expect(['INT', 'FUMBLE', 'DOWNS', 'MISSED FG', 'SAFETY', 'TURNOVER'].map(driveGroup).every((g) => g === 'turnover')).toBe(true);
        expect(['PUNT', 'END OF HALF', undefined].map(driveGroup)).toEqual(['', '', '']);
    });

    test('result choices: the two groups, then each printed result, most common first, no blank', () => {
        expect(resultOptions(['Punt', 'Touchdown', 'Punt', '', 'Field Goal']).map(([v]) => v))
            .toEqual(['g:score', 'g:turnover', 'r:Punt', 'r:Field Goal', 'r:Touchdown']);
    });

    test('every choice must hold for a drive to show', () => {
        const d = drive({ team: '7', period: 3, result: 'Touchdown', group: 'score' });
        expect(driveVisible(none, d)).toBe(true);
        expect(driveVisible({ ...none, team: '7', period: 'h2', result: 'g:score' }, d)).toBe(true);
        expect(driveVisible({ ...none, result: 'r:Touchdown' }, d)).toBe(true);
        expect(driveVisible({ ...none, team: '8' }, d)).toBe(false);
        expect(driveVisible({ ...none, period: 'q4' }, d)).toBe(false);
        expect(driveVisible({ ...none, result: 'g:turnover' }, d)).toBe(false);
        expect(driveVisible({ ...none, result: 'r:Punt' }, d)).toBe(false);
    });

    test('a metric sorts best first with game order breaking ties; no sort is game order', () => {
        const ds = [drive({ order: 0, sr: 0.2, epa: 3 }), drive({ order: 1, sr: 0.6, epa: -1 }), drive({ order: 2, sr: 0.6, epa: 5 })];
        const by = (s: string) => ds.toSorted((a, b) => compareDrives(s, a, b)).map((d) => d.order);
        expect(by('sr')).toEqual([1, 2, 0]);
        expect(by('epa')).toEqual([2, 0, 1]);
        expect(by('')).toEqual([0, 1, 2]);
        expect([...ds].reverse().toSorted((a, b) => compareDrives('', a, b)).map((d) => d.order)).toEqual([0, 1, 2]);
    });

    test('the row attributes read back as the same facts', () => {
        const d = drive({ team: '2633', period: 5, result: 'Missed FG', group: 'turnover', sr: 1 / 3, epa: -2.25, epaPlay: -0.75, order: 11 });
        const attrs = driveDataAttributes(d);
        expect(readFacts({ getAttribute: (k: string) => attrs[k] ?? null })).toEqual(d);
    });
});
