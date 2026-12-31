/**
 * Page-side step of the team profile (`/team/[id]`): the ESPN + season-table
 * reads and the not-found decision. The template lives in
 * `components/routes/TeamProfileRoute.astro`.
 */
import type { AstroGlobal } from 'astro';
import { retrieveTeamInformation, type ESPNTeam } from '../resources/espn';
import { retrievePercentiles, retrieveTeamCoachSeasons, retrieveTeamSeasonPercentiles, retrieveTeamSummaries, type SDVCoachTendency, type SDVSeasonPercentile, type SDVTeamSeasonBand, type SDVTeamSummary } from '../resources/sdv';
import { easternDay } from '../resources/footballBestGames';
import { retrievePortalRows } from '../resources/portalTotals';
import { retrieveTeamSchedule } from '../resources/sdv';
import { retrieveTeamRatingsWeekly } from '../resources/sdv/teamPanels';
import { isFeatureEnabled } from '../utils/features';
import type { League } from '../utils/league';
import { playerSectionLocked } from '../utils/plus';
import { portalSeasonOn, portalTotals } from '../utils/portalTotals';
import { footballSeason } from '../utils/season';
import { PULSE_MAX_AGE, pulseGame, pulseMaxAge, pulseRating, type TeamPulse } from '../utils/teamPulse';

export interface TeamProfileData {
    league: League;
    id: string;
    team: ESPNTeam;
    /** the team-game ladder rows; with `seasonBands`, the team-season ladder points instead */
    percentiles: SDVSeasonPercentile[] | SDVTeamSeasonBand[];
    teamSummaries: SDVTeamSummary[];
    /** 'team-season-bands' */
    seasonBands: boolean;
    /** 'team-hub': the team's head-coach seasons; `null` when the read failed; absent with the flag off (no read) */
    coachSeasons?: SDVCoachTendency[] | null;
    /** 'cfb-team-pulse': the strip under the heading; a part that could not be read is null; absent with the flag off (no reads) */
    pulse?: TeamPulse;
    /** the strip's portal count is Plus once it launched: true for a reader without it, and no portal read is made */
    portalLocked?: boolean;
}

/** The strip's three reads. A failed one drops its part, and `failed` keeps that render out of the cache. For a reader without Plus once it launched (`locked`) the portal count is
 * left out, and `portalLocked` says there was one. */
async function loadPulse(id: string, now: Date, locked: boolean): Promise<{ pulse: TeamPulse; portalLocked: boolean; failed: boolean }> {
    const season = footballSeason(now);
    const portalSeason = portalSeasonOn(easternDay(now.toISOString())!);
    const [schedule, weeks, portalRows] = await Promise.all([
        retrieveTeamSchedule(season, id, 'cfb'),
        retrieveTeamRatingsWeekly(season, id, 'cfb'),
        // the status alone: the error text can carry the read's URL
        retrievePortalRows(portalSeason).catch((e) => { console.error(`team pulse: the ${portalSeason} portal read failed (${e?.status ?? 'no status'})`); return null; }),
    ]);
    // no rows is a season the portal has not opened yet, which is not a count of zero
    const count = portalRows?.length ? portalTotals(portalRows, portalSeason, easternDay).teams.find((t) => t.id === Number(id)) : undefined;
    return {
        portalLocked: locked && count !== undefined,
        pulse: {
            game: pulseGame(schedule.events, Number(id), now.getTime()),
            portal: count && !locked ? { season: portalSeason, losses: count.losses, gains: count.gains, net: count.net, open: count.open } : null,
            rating: pulseRating(weeks ?? [], season),
        },
        failed: schedule.failed || weeks === null || portalRows === null,
    };
}

export type TeamProfileResult = { notFound: true } | TeamProfileData;

export async function loadTeamProfile(Astro: AstroGlobal, league: League): Promise<TeamProfileResult> {
    Astro.locals.league = league;
    const { id } = Astro.params;
    if (!id) {
        Astro.cache.set(false);
        return { notFound: true };
    }
    let team: ESPNTeam | null = null;
    try {
        team = await retrieveTeamInformation(id, league);
    } catch (e: any) {
        console.error(`ERROR while loading team ${id}: ${e}, ${e.stack}`);
    }
    // a rejected request, a null payload, or ESPN's 400 body ({"error": ...}) for an
    // unknown id -- the client hands the body back as-is, so "no id" is the test
    if (!team?.id) {
        Astro.cache.set(false);
        return { notFound: true };
    }
    const seasonBands = isFeatureEnabled('team-season-bands', Astro.locals);
    let percentiles: SDVSeasonPercentile[] | SDVTeamSeasonBand[] = [];
    if (seasonBands) {
        percentiles = await retrieveTeamSeasonPercentiles(league);
    } else {
        let ladder: SDVSeasonPercentile[] = [];
        for (const p of [0.01, 0.25, 0.5, 0.75, 0.99]) {
            ladder = ladder.concat(await retrievePercentiles(undefined, p, undefined, league));
        }
        percentiles = ladder;
    }
    const hub = isFeatureEnabled('team-hub', Astro.locals);
    const pulseOn = league === 'cfb' && isFeatureEnabled('cfb-team-pulse', Astro.locals);
    const now = new Date();
    const [teamSummaries, coachSeasons, strip] = await Promise.all([
        retrieveTeamSummaries({ team_id: Number(id), league }),
        hub ? retrieveTeamCoachSeasons({ team_id: id, league }) : undefined,
        pulseOn ? loadPulse(id, now, playerSectionLocked(Astro.locals)) : undefined,
    ]);
    // the page's own hold is three days (astro.config.mjs), too long for a next game or a portal count
    if (strip) Astro.cache.set({ maxAge: pulseMaxAge(strip.pulse.game, now.getTime()), swr: PULSE_MAX_AGE, tags: ['team'] });
    // A failed coach read renders the page without Head Coaches; that render must not be cached as the
    // page. set(false) alone emits no header (heuristic ~2 h cache, routes/game.ts), so opt out explicitly.
    if ((hub && coachSeasons === null) || strip?.failed) {
        Astro.cache.set(false);
        Astro.response.headers.set('Cache-Control', 'no-store');
    }
    return { league, id, team, percentiles, teamSummaries, seasonBands, ...(hub ? { coachSeasons } : {}), ...(strip ? { pulse: strip.pulse, portalLocked: strip.portalLocked } : {}) };
}
