/**
 * flagOverrides that turn off the football features made public from 2026-12-22 to 2026-12-24. Spread it into the overrides of a
 * capture written before they were public, so the capture still compares against the page it was taken from. The season finders
 * are here too: their entries in the Header's Tools menu are in every preview render. So are 'hide-columns' and 'print-export',
 * which every leaderboard has above its table.
 */
export const FOOTBALL_DEC22_OFF: Record<string, boolean> = {
    'task-navigation': false, // Historical preview captures predate the task directory.
    'scoreboard-pins': false, // Historical preview scoreboards predate game pins.
    'nfl-leaderboard-division-filter': false,
    'football-count-grouping': false,
    'cfb-matchup-builder-v2': false,
    'game-drive-summary': false,
    'penalty-breakdown': false,
    'cfb-fourth-downs': false,
    'player-box-columns': false,
    'champions': false,
    'leaderboards-v2': false,
    'cfb-luck': false,
    'league-multiples': false,
    'pregame-talent': false,
    'pregame-models': false,
    'season-finder-v2': false,
    'team-season-finder': false,
    'season-finder-ask': false,
    'season-finder-answers': false,
    'season-finder-ai-read': false,
    'hide-columns': false,
    'print-export': false,
    'cfb-portal-totals': false,
    'cfb-availability': false, // a line in every college page's menu
    'compact-view': false, // a button at the foot of every football page
    'data-error-report': false, // a line in every page's footer
    'legal-pages': false, // another one
    'chart-embeds': false, // a copy button under the game page's charts
    'cfb-follow-conferences': false, // a panel over the college scoreboard and standings
    'cfb-movers-cards': false, // a strip under the college scoreboard and week pages
};

/** Runs `fn` with them back at 'preview' in FLAGS, for what reads FLAGS directly (the sitemap, the glossary). */
export async function withFootballDec22Preview<T>(fn: () => Promise<T>): Promise<T> {
    const { FLAGS } = await import('../../src/utils/features');
    const names = Object.keys(FOOTBALL_DEC22_OFF);
    const was = names.map((f) => FLAGS[f]);
    names.forEach((f) => { FLAGS[f] = 'preview'; });
    try { return await fn(); } finally { names.forEach((f, i) => { FLAGS[f] = was[i]; }); }
}
