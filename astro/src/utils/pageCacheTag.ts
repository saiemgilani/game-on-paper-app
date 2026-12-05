/**
 * The cache tag every cached HTML page carries (middleware.ts withPageCacheTag). The Header is on each page, and a
 * page keeps the Header it was rendered with for as long as it stays cached (a final game page for a year), so a
 * league flip, or any flag that changes the Header, has to clear them all: purge-game's `league-flip` preset
 * purges this tag.
 */
export const PAGE_CACHE_TAG = 'html';
