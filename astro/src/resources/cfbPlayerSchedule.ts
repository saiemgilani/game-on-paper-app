/** The Data API reads behind 'cfb-player-schedule-adjustment' (utils/cfbPlayerSchedule.ts): the school's season in each category, which teammates share, and the season's defenses, which every page shares. */
import { adjustedLine, adjustedSubjects, DEFENSE_SELECT, SCHEDULE_SPECS, wellNamedGames, type AdjustedCategory, type AdjustedLine, type AdvGameRow, type DefenseRow } from '../utils/cfbPlayerSchedule';
import type { PlayerGameRow, SeasonRow } from '../utils/players';
import { readSeason } from './playerScores';

/** Null when no category of his reaches its floor; a failed read throws. */
export async function retrieveScheduleAdjustment(rows: SeasonRow[], games: PlayerGameRow[], season: number): Promise<AdjustedLine[] | null> {
    const subjects = adjustedSubjects(rows, season);
    if (subjects.length === 0 || games.length === 0) return null;
    const read = (category: AdjustedCategory, teamId: string) => readSeason<AdvGameRow>(SCHEDULE_SPECS[category].table, season, SCHEDULE_SPECS[category].select, { pos_team_id: teamId }, 1000);
    const receiver = subjects.find((s) => s.category === 'receiving');
    const [defenses, passing, ...tables] = await Promise.all([
        readSeason<DefenseRow>('adjusted_breakdowns', season, DEFENSE_SELECT, {}, 1000),
        // the school's pass attempts, to tell the games that name their receivers
        receiver ? read('passing', receiver.teamId) : [],
        ...subjects.map((s) => read(s.category, s.teamId)),
    ]);
    const lines = subjects.flatMap((s, i) => adjustedLine(s, tables[i], games, defenses, s === receiver ? wellNamedGames(tables[i], passing) : undefined) ?? []);
    return lines.length > 0 ? lines : null;
}
