import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, test } from 'vitest';
import BandBar from '../src/components/pro/BandBar.astro';

describe('Pro BandBar', () => {
    test('an unbanded percentile prints as an ordinal (21st, not 21th)', async () => {
        const container = await AstroContainer.create();
        const label = async (mid: number) => (await container.renderToString(BandBar, { props: { mid } })).match(/aria-label="([^"]+)"/)?.[1];
        expect(await label(21)).toBe('21st percentile');
        expect(await label(12.4)).toBe('12th percentile');
        expect(await label(2.6)).toBe('3rd percentile');
    });
});
