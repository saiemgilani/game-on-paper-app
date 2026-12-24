/** The reads behind the award ballot and the all-time roster (utils/lineup.ts): the position lists' tables, by season or by team. */
import { SCORE_FIRST_SEASON } from '../utils/playerScores';
import { DEFENSE, type LineupRow, type SlotGroup } from '../utils/lineup';
import { readSeason, retrieveKickers, retrieveListTeams, retrievePlayerTables, retrieveTacklers, type KickListRow, type PassingListRow, type PuntListRow, type UsageListRow } from './playerScores';

type Named<T> = T & { season?: number };
function join(tables: { passing: Named<PassingListRow>[]; usage: Named<UsageListRow>[]; punting: Named<PuntListRow>[]; kicking: Named<KickListRow>[] }, season: number | null, team: (id: number, season: number) => string | null): LineupRow[] {
    const row = (r: { season?: number }, id: number | string, name: string | null, teamId: number, group: string | null, rest: Partial<LineupRow>): LineupRow[] => {
        const year = season ?? Number(r.season), of = team(Number(teamId), year);
        return of === null ? [] : [{ id, name, teamId, team: of, season: year, group, ...rest }];
    };
    return [
        ...tables.passing.filter((r) => r.position_group === 'QB').flatMap((r) => row(r, r.player_id, r.passer_player_name, r.team_id, 'QB', { passing: r })),
        ...tables.usage.filter((r) => r.position_group !== 'QB').flatMap((r) => row(r, r.player_id, r.player_name, r.pos_team_id, r.position_group, { usage: r })),
        ...tables.kicking.flatMap((r) => row(r, r.player_id, r.player_name, r.pos_team_id, 'K', { kicking: r })),
        ...tables.punting.flatMap((r) => row(r, r.player_id, r.player_name, r.pos_team_id, 'P', { punting: r })),
    ];
}

/** Every FBS player of a season at the positions asked for. Null before the season has any. */
export async function retrieveBallotRows(season: number, groups: readonly SlotGroup[]): Promise<LineupRow[] | null> {
    const defense = DEFENSE.filter((g) => groups.includes(g));
    const [tables, kicking, teams, ...tacklers] = await Promise.all([retrievePlayerTables(season), retrieveKickers(season), retrieveListTeams(season), ...defense.map((g) => retrieveTacklers(season, g))]);
    if (!tables) return null;
    if (!kicking.length || tacklers.some((t) => !t.length)) throw new Error(`a ${season} player table answered without rows`);
    const names = new Map(teams.map((t) => [Number(t.team_id), t.pos_team]));
    const team = (id: number) => names.get(id) ?? null;
    return [
        ...join({ ...tables, kicking }, season, team),
        ...tacklers.flatMap((rows, i) => rows.flatMap((r): LineupRow[] => {
            const of = team(Number(r.def_pos_team_id));
            return of === null ? [] : [{ id: r.player_id, name: r.player_name, teamId: r.def_pos_team_id, team: of, season, group: defense[i], tackles: r }];
        })),
    ];
}

/** Every season of one team's passers, runners, receivers, kickers and punters since positions are known. */
export async function retrieveRosterRows(teamId: string, team: string): Promise<LineupRow[] | null> {
    const since = { season__gte: String(SCORE_FIRST_SEASON) };
    const [passing, usage, kicking, punting] = await Promise.all([
        readSeason<PassingListRow>('passing', null, 'season,player_id,team_id,passer_player_name,position_group,yards,passing_td,pass_int', { team_id: teamId, ...since }),
        readSeason<UsageListRow>('usage_players', null, 'season,player_id,pos_team_id,player_name,position_group,rush_yards,receiving_yards,touchdowns', { pos_team_id: teamId, ...since }),
        readSeason<KickListRow>('usage_st_kickers', null, 'season,player_id,pos_team_id,player_name,fg_attempts,fg_made,fg_long', { pos_team_id: teamId, ...since }),
        readSeason<PuntListRow>('usage_st_punters', null, 'season,player_id,pos_team_id,player_name,punts,punt_avg', { pos_team_id: teamId, ...since }),
    ]);
    if (!passing.length && !usage.length) return null;
    if (![passing, usage, kicking, punting].every((t) => t.length)) throw new Error('one of the player tables answered without rows');
    return join({ passing, usage, kicking, punting }, null, () => team);
}
