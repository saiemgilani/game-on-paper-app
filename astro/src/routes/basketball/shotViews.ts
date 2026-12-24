/**
 * The page step behind the shot charts' shared controls (ACC-2026-0531, 'bball-shot-views'), for the player and team pages:
 * the opponents' ranks, the garbage-time flag on each shot, and the state the URL asks for. A failed read costs its own menu
 * and is reported in `failed`, so the caller leaves the page uncached; nothing here can fail the page.
 */
import type { AstroGlobal } from 'astro';
import { garbageMatcher, isoClockSeconds, opponentRanks, parseShotView, type ShotViewSetup, type ViewShot } from '../../nba/shotViews';
import type { ShotLite } from '../../nba/data/shots';
import type { ShotApiRow } from '../../resources/nbaShots';
import { retrieveGarbageWindows, retrieveRankRows, type TeamOpponentRow } from '../../resources/shotViews';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';

export const shotViewsOn = (Astro: AstroGlobal): boolean => isFeatureEnabled('bball-shot-views', Astro.locals);

/** A decorative read: null when it failed, logged. */
export async function settle<T>(what: string, p: Promise<T>): Promise<T | null> {
    try {
        return await p;
    } catch (e: any) {
        console.error(`ERROR while loading ${what} for the shot views: ${e}, ${e?.stack}`);
        return null;
    }
}

export interface ShotViewsRead { setup: ShotViewSetup; shots: ViewShot[]; failed: boolean }

/** `rows` and `shots` are the same read in the same order; `teamIds` the teams the shots were taken for. */
export async function readShotViews(
    Astro: AstroGlobal, league: BasketballLeague, season: number, rows: ShotApiRow[], shots: ShotLite[], teamIds: number[], gamesP: Promise<TeamOpponentRow[]>,
): Promise<ShotViewsRead> {
    const where = `the ${league} ${season}`;
    const [ranks, games, ...windows] = await Promise.all([
        settle(`${where} team ranks`, retrieveRankRows(league, season)),
        settle(`${where} opponents`, gamesP),
        ...teamIds.map((id) => settle(`${where} garbage-time possessions of team ${id}`, retrieveGarbageWindows(league, season, id))),
    ]);
    // one team's failed read would leave its garbage time in as if there were none: no filter at all then
    const known = windows.includes(null) ? [] : windows.flatMap((w) => w!);
    const inGarbage = garbageMatcher(known);
    let flagged = 0;
    const out = known.length === 0 ? shots : shots.map((s, i) => {
        if (!inGarbage(s.game_id, Number(rows[i].period), isoClockSeconds(rows[i].clock))) return s;
        flagged += 1;
        return { ...s, garbage: true as const };
    });
    const offered = { opponents: ranks && games ? opponentRanks(ranks, games) : null, garbage: flagged > 0 };
    return { setup: { ...offered, initial: parseShotView(Astro.url.searchParams, offered) }, shots: out, failed: ranks === null || games === null || windows.includes(null) };
}
