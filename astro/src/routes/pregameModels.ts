/**
 * The page step of 'pregame-models' (S18), shared by the college pregame page (routes/game.ts) and the Matchup Builder
 * (routes/matchup.ts): the reads are made before the page's cache policy is set, so a failed one can shorten it.
 */
import { retrieveFpiWeekly, retrieveRecruitingProjection } from '../resources/sdv';
import { passDirectionLocked as plusSectionLocked } from '../utils/plus';
import { modelSide, type GameMoment, type PregameModels } from '../utils/pregameModels';

export interface ModelTeam { season: string | number, teamId: string | number }

/**
 * Both teams' models, or undefined when neither team has any (two FCS teams, a season before the tables). Never rejects.
 * A reader without Plus, once Plus has launched, gets which rows there are and no number (as the player page's Passing
 * Direction panel). `game`: the pregame page's, so no snapshot from after its kickoff is shown.
 */
export async function readPregameModels(home: ModelTeam, away: ModelTeam, locals: App.Locals, game?: GameMoment): Promise<PregameModels | undefined> {
    const side = async ({ season, teamId }: ModelTeam) => {
        // a made-up season or team in the URL, or ESPN's stand-in for a team not known yet (a negative id): no rows, no read
        if (!/^\d{4}$/.test(String(season)) || !/^\d{1,8}$/.test(String(teamId))) return modelSide(Number(season), [], []);
        const key = { season: Number(season), team_id: teamId };
        const [weeks, projections] = await Promise.all([retrieveFpiWeekly(key), retrieveRecruitingProjection(key)]);
        return weeks && projections && modelSide(key.season, weeks, projections, game);
    };
    const [h, a] = await Promise.all([side(home), side(away)]);
    if (!h || !a) return { failed: true };
    const fpi = !!(h.fpi || a.fpi), wins = h.wins !== null || a.wins !== null;
    if (!fpi && !wins) return undefined;
    return plusSectionLocked(locals) ? { locked: true, fpi, wins } : { home: h, away: a };
}
