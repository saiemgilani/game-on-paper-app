// src/features/playoffPicture/nfl/route.ts
/**
 * Page-side step of /nfl/playoff-picture (GoP N15, behind 'nfl-playoff-picture'): which snapshot day the page shows
 * (utils/bracketology.ts pickSnapshot, the NBA and college pages' rule), then that day's sims and standings. The
 * template is features/playoffPicture/nfl/NflPlayoffPictureRoute.astro; the NBA's is features/playoffPicture/basketball/route.ts.
 */
import type { AstroGlobal } from 'astro';
import { retrieveLatestNflSnapshot, retrieveNflSnapshot, type NflSnapshot } from './data';
import { pickSnapshot, type SnapshotPick } from '../../../utils/bracketology';
import { NFL_SNAPSHOT_FIRST_SEASON, nflSeasonOf } from './standings';
import { setCache, uncacheable } from '../../../routes/basketball/cache';

export const NFL_VIEWS = [
    { key: 'standings', label: 'Standings' },
    { key: 'seeds', label: 'Seed odds' },
    { key: 'divisions', label: 'Divisions' },
    { key: 'rounds', label: 'Playoff odds' },
    { key: 'bracket', label: 'Bracket' },
    { key: 'draft', label: 'Draft order' },
] as const;
type NflView = (typeof NFL_VIEWS)[number]['key'];

/** The snapshots move once a day: the season pages' window. */
const NFL_SEASON_CACHE = { maxAge: 6 * 60 * 60, swr: 6 * 60 * 60, tags: ['nfl'] };

export interface NflPlayoffPictureParams {
    seasons: number[];
    current: number;
    pick: SnapshotPick;
    /** null when the pick found no snapshot */
    data: NflSnapshot | null;
    view: NflView;
}

export type NflPlayoffPicturePrep = { unavailable: true } | NflPlayoffPictureParams;

export async function prepareNflPlayoffPicture(Astro: AstroGlobal, today = new Date()): Promise<NflPlayoffPicturePrep> {
    Astro.locals.league = 'nfl';
    const sp = Astro.url.searchParams;
    const current = Math.max(nflSeasonOf(today), NFL_SNAPSHOT_FIRST_SEASON);
    const seasons = Array.from({ length: current - NFL_SNAPSHOT_FIRST_SEASON + 1 }, (_, i) => NFL_SNAPSHOT_FIRST_SEASON + i);
    const asked = Number(sp.get('season'));
    const requested = seasons.includes(asked) ? asked : null;
    const view = NFL_VIEWS.find((v) => v.key === sp.get('view'))?.key ?? 'standings';
    let pick: SnapshotPick;
    let data: NflSnapshot | null = null;
    try {
        pick = await pickSnapshot(requested, current, retrieveLatestNflSnapshot);
        if (pick.snapshot) data = await retrieveNflSnapshot(pick.snapshot);
    } catch (e: any) {
        console.error(`ERROR while loading the NFL playoff picture snapshot: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    // no snapshot (yet), or a day whose standings step failed (sdv-db runs it apart from the sims, so the day is
    // picked from the sims and its standings can be missing): never hold that page for the season window
    if (data && data.sims.length > 0 && data.standings.length > 0) setCache(Astro, NFL_SEASON_CACHE);
    else uncacheable(Astro);
    return { seasons, current, pick, data, view };
}
