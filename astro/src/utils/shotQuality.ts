/**
 * Points over expected's pure steps (BB-G15): pick a game's two team rows, split a team-season into its team row and its
 * shooters, and the one model note every surface shows. Rates and z-scores use unrounded producer values (BB-D9).
 */
import { roundNumber } from './numberDisplay';
import { BASKETBALL } from '../basketball/config';
import type { ShotQualityRow } from '../resources/shotQuality';
import type { BasketballLeague } from './league';

/** What xPTS is, and is not: sdv-db #195's cell, in page copy. */
export const XPTS_NOTE = "Expected points (xPTS) use the league’s make rate from the same spot and shot value over the previous year. Field goals only, no free throws. Shot type and the defender are not in the model. One standard deviation (SD) is a typical swing from makes and misses. The z-score measures the gap in SDs.";

type PoeInput = Partial<Pick<ShotQualityRow, 'poe' | 'poe_se'>> & { attempts?: number | null };

// poe_se is the standard deviation of points for independent attempts with
// fixed make probabilities. The reference band is centered on zero POE.
export function poeStats({ attempts, poe, poe_se }: PoeInput) {
    const n = attempts != null && Number.isSafeInteger(attempts) && attempts > 0 ? attempts : null;
    const total = poe != null && Number.isFinite(poe) ? poe : null;
    const spread = poe_se != null && Number.isFinite(poe_se) && poe_se >= 0 ? poe_se : null;
    return {
        per100: n && total != null ? 100 * total / n : null,
        spread,
        spread100: n && spread != null ? 100 * spread / n : null,
        z: n && total != null && spread ? total / spread : null,
    };
}

export function signedZ(z: number | null): string {
    if (z == null || !Number.isFinite(z)) return '—';
    const magnitude = roundNumber(Math.abs(z), 2, 2);
    return magnitude === '0.00' ? magnitude : (z < 0 ? '−' : '+') + magnitude;
}

export const ADJUSTED_NOTE = 'Adjusted POE/100 pulls noisy player rates toward zero. It reflects role and shot selection as well as shooting ability.';

/** The stats team id the NBA/WNBA shot tables use for an ESPN team; college tables use ESPN's id. */
function shotTeamId(league: BasketballLeague, espnId: number): number | null {
    if (BASKETBALL[league].currentMembers) return espnId;
    return BASKETBALL[league].teams.byEspnId(espnId)?.team_id ?? null;
}

/** A game's two team rows; both or neither (`{}`: the page shows nothing). */
export interface GameShotQuality { home?: ShotQualityRow; away?: ShotQualityRow }

/** A game's two team rows, or null unless both are there and from the same game (a day's read holds every game). */
export function gameTeams(rows: ShotQualityRow[], league: BasketballLeague, homeEspnId: number, awayEspnId: number): Required<GameShotQuality> | null {
    const [h, a] = [shotTeamId(league, homeEspnId), shotTeamId(league, awayEspnId)];
    const team = rows.filter((r) => r.level === 'team');
    const home = team.find((r) => r.team_id === h);
    const away = team.find((r) => r.team_id === a && r.game_id === home?.game_id);
    return home && away ? { home, away } : null;
}

/** A team-season's team row and its shooters, most points over expected first (a missing poe last). */
export function teamShooters(rows: ShotQualityRow[]): { team: ShotQualityRow | null; players: ShotQualityRow[] } {
    const team = rows.find((r) => r.level === 'team') ?? null;
    const players = rows.filter((r) => r.level === 'player' && r.person_id != null).sort((a, b) => (b.poe ?? -Infinity) - (a.poe ?? -Infinity) || a.person_id! - b.person_id!);
    return { team, players };
}

/** +12.3 / −4.0, one decimal, the minus sign fmtPts writes beside it (a value that rounds to zero is +0.0); a dash when absent. */
export function signed1(v: number | null | undefined): string {
    if (v == null || !Number.isFinite(v)) return '—';
    const magnitude = roundNumber(Math.abs(v), 1, 1);
    return (v < 0 && magnitude !== '0.0' ? '−' : '+') + magnitude;
}
