// src/features/playoffPicture/basketball/route.ts
/**
 * Page-side step of /<nba|wnba>/standings (BB-G23, behind 'bball-playoff-picture' inside the league's flag): which
 * snapshot day the page shows (utils/bracketology.ts pickSnapshot, the college page's rule), then that day's sims and
 * standings and the season's lottery odds. The template is features/playoffPicture/basketball/PlayoffPictureRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { retrieveLatestProSnapshot, retrieveProSnapshot, retrieveProWeekRef, type ProSnapshot } from './data';
import { pickSnapshot, type SnapshotPick } from '../../../utils/bracketology';
import { PRO_SNAPSHOT_FIRST_SEASON, proSeasonOf, weekStart, type ProLeague, type ProWeekRow } from './standings';
import { seasonCache, setCache, uncacheable } from '../../../routes/basketball/cache';

export const PRO_VIEWS = [
    { key: 'standings', label: 'Standings', leagues: ['nba', 'wnba'] },
    { key: 'seeds', label: 'Seed odds', leagues: ['nba', 'wnba'] },
    { key: 'divisions', label: 'Divisions', leagues: ['nba'] },
    { key: 'bracket', label: 'Bracket', leagues: ['nba', 'wnba'] },
    { key: 'lottery', label: 'Lottery', leagues: ['nba', 'wnba'] },
] as const;
type ProView = (typeof PRO_VIEWS)[number]['key'];

export const viewsFor = (league: ProLeague) => PRO_VIEWS.filter((v) => (v.leagues as readonly string[]).includes(league));

export interface PlayoffPictureParams {
    league: ProLeague;
    seasons: number[];
    current: number;
    pick: SnapshotPick;
    /** null when the pick found no snapshot */
    data: ProSnapshot | null;
    view: ProView;
    /** the seed-odds view's weekly change: the latest snapshot on or before the Monday before the shown day (utils weekStart); null otherwise */
    week: { as_of_date: string; rows: ProWeekRow[] } | null;
}

export type PlayoffPicturePrep = { unavailable: true } | PlayoffPictureParams;

export async function preparePlayoffPicture(Astro: AstroGlobal, league: ProLeague, today = new Date()): Promise<PlayoffPicturePrep> {
    Astro.locals.league = league;
    const sp = Astro.url.searchParams;
    const current = Math.max(proSeasonOf(league, today), PRO_SNAPSHOT_FIRST_SEASON);
    const seasons = Array.from({ length: current - PRO_SNAPSHOT_FIRST_SEASON + 1 }, (_, i) => PRO_SNAPSHOT_FIRST_SEASON + i);
    const asked = Number(sp.get('season'));
    const requested = seasons.includes(asked) ? asked : null;
    const view = viewsFor(league).find((v) => v.key === sp.get('view'))?.key ?? 'standings';
    let pick: SnapshotPick;
    let data: ProSnapshot | null = null;
    let week: PlayoffPictureParams['week'] = null;
    let weekFailed = false;
    try {
        pick = await pickSnapshot(requested, current, (s) => retrieveLatestProSnapshot(league, s));
        const day = pick.snapshot;
        if (day) {
            // the weekly change is extra (seed odds only, beside the day's reads): a failed read hides the columns, not the
            // page, and keeps the page out of the cache
            [data, week] = await Promise.all([
                retrieveProSnapshot(league, day),
                view === 'seeds'
                    ? retrieveProWeekRef(league, day.season, weekStart(day.as_of_date)).catch((e: any) => {
                        console.error(`ERROR while loading the ${league} seed-odds weekly reference: ${e}`);
                        weekFailed = true;
                        return null;
                    })
                    : null,
            ]);
        }
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} playoff picture snapshot: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    // no snapshot (yet), or a day whose standings step failed: never hold that page for the season window
    if (data && data.sims.length > 0 && data.standings.length > 0 && !weekFailed) setCache(Astro, seasonCache(league));
    else uncacheable(Astro);
    return { league, seasons, current, pick, data, view, week };
}
