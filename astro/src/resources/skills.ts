/** The nine season tables behind /nba/players/skills ('bball-skills', ACC-2026-0511), regular-season totals, only the columns the skills read. All strict. */
import { NBA_READ_TIMEOUT_MS } from './nbaGames';
import { retrieveRowsFrom } from './sdv';
import { leagueSource } from '../utils/league';
import { SKILL_COLUMNS, type SkillRow, type SkillTable, type SkillTables } from '../utils/skills';

const TTL = 6 * 60 * 60;
/** A season's players: under 700. */
const LIMIT = 1500;
export async function retrieveSkillTables(season: number): Promise<SkillTables> {
    const tables = Object.fromEntries(await Promise.all((Object.keys(SKILL_COLUMNS) as SkillTable[]).map(async (table) => {
        // the hustle table spells its keys its own way and holds the per-game rows too
        const scope: Record<string, string> = table === 'hustle_player' ? { season_type: 'regular-season', per_mode: 'totals' } : { season_type: 'Regular Season' };
        const rows = await retrieveRowsFrom<SkillRow>(leagueSource('nba'), table, { season: String(season), ...scope, select: SKILL_COLUMNS[table].join(','), limit: String(LIMIT) }, TTL, true, NBA_READ_TIMEOUT_MS);
        if (rows.length >= LIMIT) throw new Error(`nba ${table} ${season} filled its ${LIMIT}-row limit`);
        return [table, rows];
    }))) as SkillTables;
    // a season with players has rows in every table: one without would leave its measures at zero for everyone and still look scored
    const empty = Object.keys(tables).filter((t) => !tables[t as SkillTable].length);
    if (empty.length && empty.length < Object.keys(tables).length) throw new Error(`nba ${season} has no rows in ${empty.join(', ')}`);
    return tables;
}
