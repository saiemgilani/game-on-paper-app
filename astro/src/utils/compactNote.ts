import { isFeatureEnabled } from './features';

/** 'compact-view': the `data-intro` of a note on a public page. No attribute with the flag off, so the page stays as it was. Kept apart from
 *  utils/compactView.ts, which runs in the browser and must not carry the flag list there. */
export const compactNote = (locals: App.Locals): '' | undefined => (isFeatureEnabled('compact-view', locals) ? '' : undefined);
