/** /pro/plays, behind its own flag inside 'pro'. On its own, so the middleware loads none of the finder. */
export const isPlayFinderPath = (path: string): boolean => /^\/pro\/plays(\/|$)/.test(path);
