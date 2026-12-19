// In-development features, hidden behind admin preview mode.
//
//   'off'      -> rendered for nobody (parked work)
//   'preview'  -> rendered only when the viewer holds a valid preview cookie
//                 (toggled from /admin; see utils/preview.ts)
//   'on'       -> rendered for everyone
//
// Ship a feature as 'preview', eyeball it on production data via the admin
// panel's Preview toggle, then PROMOTE it with a one-line 'preview' -> 'on'
// change -- promotion stays a reviewed commit, and the public path costs
// nothing (no store reads; the cookie check happens once in middleware).
//
// Usage in a component or page:
//   import { isFeatureEnabled } from '../utils/features';
//   { isFeatureEnabled('my-flag', Astro.locals) && <NewThing /> }
//
// An authenticated admin can override the resolved state for ONE request from
// the query string (?admin_view=live|preview, ?flags=name:on,name:off -- see
// utils/adminView.ts). That is an admin tool, not a flag state: the middleware
// reads those parameters only on a request carrying a valid admin session
// cookie, so nothing about a public request changes.

// Add flags in features/flags/states/<owner>.ts. Evidence is loaded separately.
export type { FeatureState } from '../features/flags/types';
export { FLAGS, PREVIEW_FLAG_NAMES, isFlagName, type FlagName, type FlagOwner } from '../features/flags/registry';
export * from '../features/flags/resolve';
