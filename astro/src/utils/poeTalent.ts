import type { ShotQualityRow } from '../resources/shotQuality';
import type { BasketballLeague } from './league';

// Attempt-weighted variance of the underlying PoE per 100 FGA around the
// league benchmark (zero). Fitted on 2022–24 stints by scripts/fit-poe-talent.mjs.
const priorVariance: Record<BasketballLeague, number> = {
    nba: 55.258846, wnba: 70.721693, mbb: 58.789760, wbb: 97.237774,
};

function positiveCount(value: number | null | undefined): value is number {
    return value != null && Number.isSafeInteger(value) && value > 0;
}

/**
 * Empirical Bayes estimate for a single player/team season. This shrinks
 * noisy shooting rates toward zero, including any unobserved shot context.
 * Keep team totals, single games and seasons outside the fit's scope raw.
 */
export function poeTalent(league: BasketballLeague, row: ShotQualityRow): number | null {
    const { season, attempts, poe, poe_se: sd } = row;
    if (row.level !== 'player' || row.game_id != null || !positiveCount(row.person_id) || !positiveCount(row.team_id)) return null;
    if (!positiveCount(season) || season < 2025 || season > 2027) return null;
    if (!positiveCount(attempts) || !positiveCount(row.games) || row.games > attempts) return null;
    if (poe == null || !Number.isFinite(poe) || sd == null || !Number.isFinite(sd) || sd <= 0) return null;

    const prior = priorVariance[league];
    const noise = (sd * 100 / attempts) ** 2;
    const estimate = (poe * 100 / attempts) * prior / (prior + noise);
    return Number.isFinite(noise) && Number.isFinite(estimate) ? estimate : null;
}
