/**
 * The page step of 'pregame-models' (S18), shared by the college pregame page (routes/game.ts) and the Matchup Builder
 * (routes/matchup.ts): the reads are made before the page's cache policy is set, so a failed one can shorten it.
 */
import { retrieveFpiWeekly } from '../resources/sdv';
import { fpiRating, type FpiRatings, type FpiWeek, type GameMoment, type PregameModels } from '../utils/pregameModels';

export interface ModelTeam { season: string | number, teamId: string | number }

/** Both teams' rows; null when either read failed, since a dash would say that team has none. */
async function bothTeams(home: ModelTeam, away: ModelTeam): Promise<{ home: FpiWeek[], away: FpiWeek[] } | null> {
    // a made-up season or team in the URL, or ESPN's stand-in for a team not known yet (a negative id): no rows, no read
    const rows = ({ season, teamId }: ModelTeam) => (/^\d{4}$/.test(String(season)) && /^\d{1,8}$/.test(String(teamId)) ? retrieveFpiWeekly({ season: Number(season), team_id: teamId }) : []);
    const [h, a] = await Promise.all([rows(home), rows(away)]);
    return h && a && { home: h, away: a };
}

/** ESPN's FPI: free, so no viewer is asked about. Null when neither team has any. */
async function readFpi(home: ModelTeam, away: ModelTeam, game?: GameMoment): Promise<FpiRatings | 'failed' | null> {
    const rows = await bothTeams(home, away);
    if (!rows) return 'failed';
    const fpi = { home: fpiRating(rows.home, game), away: fpiRating(rows.away, game) };
    return fpi.home || fpi.away ? fpi : null;
}

/** Never rejects; `failed` shortens the page's hold. `game`: the pregame page's, so no FPI from after its kickoff is shown. */
export async function readPregameModels(home: ModelTeam, away: ModelTeam, game?: GameMoment): Promise<PregameModels> {
    const fpi = await readFpi(home, away, game);
    return { seasons: { home: String(home.season), away: String(away.season) }, fpi, failed: fpi === 'failed' };
}
