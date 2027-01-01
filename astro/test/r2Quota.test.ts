import { describe, expect, test } from 'vitest';
import { wholeObject } from '../src/utils/r2Quota';

describe('R2 complete-object accounting', () => {
    test('workerd can expose an unset suffix on a complete, explicit range', () => {
        const range = { offset: 0, length: 24, get suffix() { return undefined; } };
        expect(wholeObject({ size: 24, range })).toBe(true);
    });

    test('partial, ambiguous and suffix reads cannot confirm an export counter', () => {
        for (const range of [
            { offset: 1, length: 24 }, { offset: 0, length: 23 },
            { suffix: 24 }, { offset: 0, length: 24, suffix: 0 },
            { offset: 0, length: 24, suffix: 24 },
        ]) {
            expect(wholeObject({ size: 24, range })).toBe(false);
        }
    });
});
