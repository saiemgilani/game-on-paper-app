import { football } from './states/football';
import { basketball } from './states/basketball';
import { subscriptions } from './states/subscriptions';
import { hockey } from './states/hockey';
import { platform } from './states/platform';
import { combine, type FeatureState } from './types';

// scripts/flag-audit.mjs reads these groups through Vite SSR.
export const flagGroups = { football, basketball, hockey, subscriptions, platform };
type FlagOwner = keyof typeof flagGroups;
export type FlagName = { [K in FlagOwner]: keyof typeof flagGroups[K] }[FlagOwner];

// Keep the mutable view used by the preview harness. Declarations retain literal keys.
export const FLAGS = combine<FeatureState>(flagGroups);

export function isFlagName(name: string): name is FlagName {
    return Object.hasOwn(FLAGS, name);
}

export const PREVIEW_FLAG_NAMES = Object.keys(FLAGS).filter(isFlagName).filter(name => FLAGS[name] === 'preview');

/** Historical cards may refer to flags no longer present in this checkout. */
export function flagStatePath(name: string): string {
    const owner = Object.entries(flagGroups).find(([, states]) => Object.hasOwn(states, name))?.[0];
    return owner ? `astro/src/features/flags/states/${owner}.ts` : 'astro/src/features/flags/states/';
}
