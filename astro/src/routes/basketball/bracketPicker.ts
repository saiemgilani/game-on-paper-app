/**
 * Page-side step of /<mbb|wbb>/bracketology/pick (the bracket simulator, 'bball-bracket-picker', ACC-2026-0527): a day's projected
 * field (?date=, else the newest day the bracketology page shows) and each team's rating that day, from the pregame projections'
 * `rated_priors`. The picks (?picks=) are the browser's to read, so one cached page serves everyone.
 */
import type { AstroGlobal } from 'astro';
import { BASKETBALL } from '../../basketball/config';
import { retrieveField, retrieveLatestSnapshot } from '../../resources/bracketology';
import { retrievePriorsBetween } from '../../resources/pregameProjection';
import { simBracket, type SimBracket, type SimModel } from '../../utils/bracketSim';
import { collegeSeasonOf, pickSnapshot, projectedField, type Snapshot } from '../../utils/bracketology';
import { isFeatureEnabled } from '../../utils/features';
import { LEAGUES, leaguePath, type BasketballLeague } from '../../utils/league';
import { matchupModel, ratingOn } from '../../utils/matchupProjection';
import { seasonCache, setCache, uncacheable } from './cache';
import type { CollegeLeague } from './runs';

export interface BracketPickerParams {
    league: CollegeLeague;
    /** the field's day; null before any season has one */
    snapshot: Snapshot | null;
    /** the day came from the link */
    dated: boolean;
    /** null when the day's field does not fill a bracket or a team in it has no rating */
    board: { bracket: SimBracket; model: SimModel } | null;
}
export type BracketPickerPrep = { notFound: true } | { unavailable: true } | BracketPickerParams;

/** The simulator on one day's field, or on the newest (null). */
export const pickHref = (league: BasketballLeague, day: Snapshot | null) => `${leaguePath(league, '/bracketology/pick')}${day ? `?date=${day.as_of_date}` : ''}`;

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Far enough back for the last game of a team out since early March on the day after the final, far enough on for each team's next one, past the holidays' longest break. */
const BACK = 40, ON = 21;

function parseDay(raw: string | null, league: CollegeLeague): Snapshot | null {
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw) || Number.isNaN(Date.parse(raw)) || addDays(raw, 0) !== raw) return null;
    const season = collegeSeasonOf(new Date(raw));
    return season >= LEAGUES[league].seasons[0] ? { season, as_of_date: raw } : null;
}

export async function prepareBracketPicker(Astro: AstroGlobal, league: CollegeLeague, today = new Date()): Promise<BracketPickerPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-bracketology', Astro.locals) || !isFeatureEnabled('bball-bracket-picker', Astro.locals)) return { notFound: true };
    const raw = Astro.url.searchParams.get('date');
    const asked = parseDay(raw, league);
    if (raw && !asked) { uncacheable(Astro); return { notFound: true }; }
    try {
        const current = Math.max(collegeSeasonOf(today), LEAGUES[league].seasons.at(-1)!);
        const snapshot = asked ?? (await pickSnapshot(null, current, (s) => retrieveLatestSnapshot(league, s))).snapshot;
        if (!snapshot) { uncacheable(Astro); return { league, snapshot: null, dated: false, board: null }; }
        const { season, as_of_date: day } = snapshot;
        const [rows, priors] = await Promise.all([retrieveField(league, snapshot), retrievePriorsBetween(league, season, addDays(day, -BACK), addDays(day, ON))]);
        if (asked && !rows.length) { uncacheable(Astro); return { notFound: true }; } // the day's field may still be on its way
        const field = projectedField(rows);
        const model = matchupModel(priors, false);
        const ratings = new Map(rows.map((r) => [r.team_id, ratingOn(priors, r.team_id, day)]));
        const ready = field && model && [...ratings.values()].every((r) => r !== null);
        if (!ready) {
            uncacheable(Astro);
            return { league, snapshot, dated: !!asked, board: null };
        }
        setCache(Astro, seasonCache(league));
        const teams = BASKETBALL[league].teams;
        const bracket = simBracket(field, (r, seed) => ({ id: r.team_id, name: r.team, abbr: teams.byEspnId(r.team_id)?.tricode ?? r.team, seed, rating: ratings.get(r.team_id)! }));
        return { league, snapshot, dated: !!asked, board: { bracket, model: { scale: model.scale, sd: model.sd } } };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} bracket simulator: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
