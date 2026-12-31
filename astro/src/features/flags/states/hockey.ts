import type { FeatureState } from '../types';

/** The NHL pages: one flag for all five, read by middleware.ts. */
export const hockey = {
    // /nhl and its skater, goalie, team and game pages, from our own release files. Visitors see them only on the owner's yes.
    'nhl': 'preview',
} as const satisfies Record<string, FeatureState>;
