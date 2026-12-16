/**
 * The page step of 'pregame-models' (S18), shared by the college pregame page (routes/game.ts) and the Matchup Builder
 * (routes/matchup.ts): the reads are made before the page's cache policy is set, so a failed one can shorten it.
 */
import { retrieveFpiWeekly, retrieveRecruitingProjection } from '../resources/sdv';
import { passDirectionLocked as plusSectionLocked } from '../utils/plus';
import { fpiRating, type FpiRatings, type GameMoment, type PregameModels, type ProjectedWins } from '../utils/pregameModels';

export interface ModelTeam { season: string | number, teamId: string | number }

/** Both teams' rows of one table; null when either read failed, since a dash would say that team has none. */
async function bothTeams<T>(home: ModelTeam, away: ModelTeam, read: (q: { season: number, team_id: string | number }) => Promise<T[] | null>): Promise<{ home: T[], away: T[] } | null> {
    // a made-up season or team in the URL, or ESPN's stand-in for a team not known yet (a negative id): no rows, no read
    const rows = ({ season, teamId }: ModelTeam) => (/^\d{4}$/.test(String(season)) && /^\d{1,8}$/.test(String(teamId)) ? read({ season: Number(season), team_id: teamId }) : []);
    const [h, a] = await Promise.all([rows(home), rows(away)]);
    return h && a && { home: h, away: a };
}

/** ESPN's FPI: free, so no viewer is asked about. Null when neither team has any. */
async function readFpi(home: ModelTeam, away: ModelTeam, game?: GameMoment): Promise<FpiRatings | 'failed' | null> {
    const rows = await bothTeams(home, away, retrieveFpiWeekly);
    if (!rows) return 'failed';
    const fpi = { home: fpiRating(rows.home, game), away: fpiRating(rows.away, game) };
    return fpi.home || fpi.away ? fpi : null;
}

/**
 * Our own projected wins: the section's one Plus check (as the player page's Passing Direction panel: once Plus has
 * launched). A reader without Plus gets 'locked', never a number, and only where there is one to unlock. Null when neither
 * season has a projection (2026).
 */
async function readProjectedWins(home: ModelTeam, away: ModelTeam, locals: App.Locals): Promise<ProjectedWins | 'locked' | 'failed' | null> {
    const rows = await bothTeams(home, away, retrieveRecruitingProjection);
    if (!rows) return 'failed';
    const wins = { home: rows.home[0]?.pred_wins ?? null, away: rows.away[0]?.pred_wins ?? null };
    if (wins.home === null && wins.away === null) return null;
    return plusSectionLocked(locals) ? 'locked' : wins;
}

/**
 * Both halves, each standing on its own: one that fails leaves the other up, and `failed` shortens the page's hold. Never
 * rejects. `game`: the pregame page's, so no FPI from after its kickoff is shown.
 */
export async function readPregameModels(home: ModelTeam, away: ModelTeam, locals: App.Locals, game?: GameMoment): Promise<PregameModels> {
    const [fpi, wins] = await Promise.all([readFpi(home, away, game), readProjectedWins(home, away, locals)]);
    return { seasons: { home: String(home.season), away: String(away.season) }, fpi, wins: wins === 'failed' ? null : wins, failed: fpi === 'failed' || wins === 'failed' };
}
