// The lineup unit sizes of basketball's pages (team Lineups tab, lineups leaderboard, lineup finder). No imports: the modules a page's script or a
// test reads must not pull in the Data API client.
const UNIT_SIZES = [5, 4, 3, 2] as const;
export type UnitSize = (typeof UNIT_SIZES)[number];
/** The unit sizes offered: four-man units only where the season's table has them (`fours`, hasFours). */
export const unitSizes = (fours = false): readonly UnitSize[] => UNIT_SIZES.filter((u) => u !== 4 || fours);
