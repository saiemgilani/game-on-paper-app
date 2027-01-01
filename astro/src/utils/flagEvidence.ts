// The evidence manifest for every 'preview' flag in the registry: what each one reads, where it renders, and what
// stands between it and 'on'. The nightly evidence job turns each entry into a card (Data API support, a live check
// at phone and desktop width, Lighthouse, tests, screenshots, PRs, gates); test/flagEvidence.test.ts keeps the
// manifest in step with FLAGS. An entry leaves when its flag goes 'on'.
//
// Every fact here is read from the code (the flag's comment in the registry and the resources/routes it reads
// through). A data source the code does not name is UNKNOWN, with a `todo`, so the Data API check fails it visibly
// rather than passing on a guess.

import { football } from '../features/flags/evidence/football';
import { basketball } from '../features/flags/evidence/basketball';
import { subscriptions } from '../features/flags/evidence/subscriptions';
import { hockey } from '../features/flags/evidence/hockey';
import { platform } from '../features/flags/evidence/platform';
import { combine } from '../features/flags/types';
import type { FlagEvidence } from '../features/flags/evidence/shared';

export { UNKNOWN, type FlagEvidence } from '../features/flags/evidence/shared';
export const FLAG_EVIDENCE = combine<FlagEvidence>({ football, basketball, hockey, subscriptions, platform });
