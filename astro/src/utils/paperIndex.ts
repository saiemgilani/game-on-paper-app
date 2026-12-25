import type { ProcessedGame } from '../resources/footballGame';
import type { League } from './league';

type PaperIndex = NonNullable<ProcessedGame['paperIndex']>;

/**
 * The Paper Index weights the processor scores with, copied from python/paper_index.py (test/paperIndexRescore.test.ts reads
 * that file and fails when the two differ). They are here because a settled final's payload is kept in R2 for good
 * (resources/python.ts), so after a refit its page would go on showing the old weights' Deserved Win % beside season
 * pages built with the new ones.
 */
export const PAPER_INDEX_WEIGHTS: Record<'cfb' | 'nfl', Record<string, number>> = {
    cfb: {
        success: 22.7221, explosive: 3.3119, explosive_epa: 2.7242, opp_conversion: 3.3665,
        pts_per_opp: 0.2147, field_position: 4.1075, havoc: 5.8943, turnovers: 0.6146,
    },
    nfl: {
        success: 8.0168, explosive: 1.3517, explosive_epa: 1.7687, opp_conversion: 1.9426,
        pts_per_opp: 0.3468, field_position: 2.5097, havoc: 5.7830, turnovers: 0.4545,
    },
};

export const PAPER_INDEX_IMPORTANCE: Record<'cfb' | 'nfl', Record<string, number>> = {
    cfb: {
        success: 2.7260, explosive: 0.1432, explosive_epa: 0.9803, opp_conversion: 1.1181,
        pts_per_opp: 0.5300, field_position: 1.5357, havoc: 0.4403, turnovers: 1.0723,
    },
    nfl: {
        success: 0.7734, explosive: 0.0524, explosive_epa: 0.4561, opp_conversion: 0.6040,
        pts_per_opp: 0.6887, field_position: 0.8294, havoc: 0.4280, turnovers: 0.8587,
    },
};

/** share and impact from one set of margins, as share_from_inputs does; null when a margin a weight needs is missing */
function score(margins: Record<string, number>, weights: Record<string, number>): { homeShare: number, impact: Record<string, number> } | null {
    const impact: Record<string, number> = {};
    let z = 0;
    for (const [name, weight] of Object.entries(weights)) {
        const margin = margins[name];
        if (typeof margin !== 'number' || !Number.isFinite(margin)) return null;
        impact[name] = weight * margin;
        z += impact[name];
    }
    return { homeShare: 1 / (1 + Math.exp(-z)), impact };
}

/**
 * A game's Paper Index under today's weights, from the margins its payload already carries. A payload the current
 * processor wrote comes back as it was, the same object.
 *
 * Only the weights are brought up to date. The margins are the saved ones, so a change to expected points still needs the
 * game processed again (packs-backfill), as does the league average a team with no scoring chance stands in for: the
 * December 14 refit moved that by 0.008 points, at most 0.05 of a point on the share.
 */
export function currentPaperIndex(saved: PaperIndex, league: League): PaperIndex {
    if (league !== 'cfb' && league !== 'nfl') return saved;
    const weights = PAPER_INDEX_WEIGHTS[league];
    const now = score(saved.margins, weights);
    if (!now || Math.abs(now.homeShare - saved.homeShare) < 1e-9) return saved;
    return {
        ...saved,
        ...now,
        importance: { ...PAPER_INDEX_IMPORTANCE[league] },
        byPeriod: Object.fromEntries(Object.entries(saved.byPeriod ?? {})
            .map(([period, part]) => [period, { ...part, ...score(part.margins, weights) }])),
    };
}
