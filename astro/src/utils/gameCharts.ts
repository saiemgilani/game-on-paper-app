import type { ProcessedGame, ProcessedPlay } from '../resources/python';
import { isFeatureEnabled } from './features';
import type { League } from './league';
import { pickGameColors, pickNflGameColors } from './misc';

/** What the win probability and expected points charts plot, for the game page and the chart's own page ('chart-embeds'). */
const charted = (plays: ProcessedGame['plays']) => plays.filter((p) => p.scrimmage_play == true);

type PricedPlay = ProcessedPlay & { winProbability: { before: number } };
/** The plays the WP chart draws, in order: an overtime try with no WP (footballResponse.ts) is left out, not drawn at 0%. */
export const wpCharted = (plays: ProcessedGame['plays']) => charted(plays).filter((p): p is PricedPlay => p.winProbability?.before != null);

export const wpChartPlays = (plays: ProcessedGame['plays']) => wpCharted(plays).map((p) => ({
    pos_team: p.pos_team,
    period: p.period,
    winProbability: p.winProbability,
    gameSpreadAvailable: p.gameSpreadAvailable,
}));

export const epChartPlays = (plays: ProcessedGame['plays']) => charted(plays).map((p) => ({ pos_team: p.pos_team, expectedPoints: p.expectedPoints }));

/**
 * One colour decision for every chart of a game ('game-colours'): a light and a dark pair, and a chart paints the one for
 * the theme in effect. Undefined with the flag off: each chart keeps its own legacy colours.
 * 'nfl-team-colors': the NFL picks of ACC-2026-0378 (Denver orange, Philadelphia kelly, two darks further apart)
 */
export function gameChartColors(game: ProcessedGame, league: League, locals: Parameters<typeof isFeatureEnabled>[1]) {
    if (!isFeatureEnabled('game-colours', locals)) return undefined;
    const pick = league === 'nfl' && isFeatureEnabled('nfl-team-colors', locals) ? pickNflGameColors : pickGameColors;
    return pick(game.teamInfo.home, game.teamInfo.away);
}
