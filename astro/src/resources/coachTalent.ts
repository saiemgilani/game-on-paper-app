/** The Data API reads behind the coach view of talent and results ('cfb-talent-results'): three small tables, every season at once. */
import type { CoachResultRow, CoachSeasonRow, CoachTalentRow } from '../utils/coachTalent';
import { readSeason } from './playerScores';

export async function retrieveCoachTalent(): Promise<{ talent: CoachTalentRow[]; results: CoachResultRow[]; coaches: CoachSeasonRow[] }> {
    const [talent, results, coaches] = await Promise.all([
        readSeason<CoachTalentRow>('team_talent', null, 'season,team_id,talent_composite'),
        readSeason<CoachResultRow>('team_summaries', null, 'season,team_id,pos_team,net_adj_epa'),
        readSeason<CoachSeasonRow>('coach_tendencies', null, 'season,pos_team_id,coach', { role: 'HC' }),
    ]);
    for (const [what, rows] of Object.entries({ talent, results, coaches })) if (!rows.length) throw new Error(`the ${what} table answered without rows`);
    return { talent, results, coaches };
}
