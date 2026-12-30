/**
 * Puts every public basketball flag back to 'preview' for one test file, before anything else in it loads (and again after a
 * vi.resetModules()). Import it FIRST:
 *
 *     import './helpers/basketballPreview';
 *
 * For a file whose subject is the state before the sections opened: a byte-identity capture taken then, or a feature's own
 * gate ("off: today's page, no read"), which needs a viewer the flag is off for. What a visitor sees once they are open is
 * tested without it. While the flags are in preview it changes nothing. 'wnba-current-impact' stays: it was 'on' before them.
 */
import { vi } from 'vitest';

vi.mock('../../src/features/flags/states/basketball', async (orig) => {
    const { basketball } = await orig<typeof import('../../src/features/flags/states/basketball')>();
    return { basketball: Object.fromEntries(Object.entries(basketball).map(([flag, state]) => [flag, flag !== 'wnba-current-impact' && (state as string) === 'on' ? 'preview' : state])) };
});
