/**
 * Page-side step of /nba/series/scorers ('bball-playoff-scorers', ACC-2026-0475): ?season=&sort= for one postseason's scorers against
 * the defenses they faced, ?view=windows for the three postseasons ending in a season. The numbers are utils/playoffScorers.ts. The
 * series lines and the defenses are the page (a failed read is the 503); the id crosswalk only costs the player links.
 */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import { espnIdInSeason } from '../../nba/data/teams';
import { retrieveDefenses, retrievePlayerIds, retrieveSeriesLines } from '../../resources/playoffScorers';
import { isFeatureEnabled } from '../../utils/features';
import { defensesOf, FIRST_POSTSEASON, MIN_GAMES, opponentOf, scorers, WINDOW_METRICS, WINDOW_SEASONS, windowScorers, type Scorer, type WindowMetric, type WindowScorer } from '../../utils/playoffScorers';
import { playerCache, seasonCache, setCache, uncacheable } from './cache';

const SCORER_SORTS = ['points', 'adjusted', 'ts', 'edge', 'added'] as const;
type ScorerSort = (typeof SCORER_SORTS)[number];
/** The most players a table lists. */
export const SCORER_ROWS = 100;

/** Charlotte's second team made 30 in 2004-05. */
const teamsIn = (season: number) => (season < 2005 ? 29 : 30);

interface Shared { season: number; seasons: number[]; current: number; /** players who qualify, listed or not */ qualified: number; /** ESPN athlete id to the player page's */ ids: Map<number, number> }
export type PlayoffScorersParams = Shared & ({ view: 'season'; sort: ScorerSort; players: Scorer[] } | { view: 'windows'; sort: WindowMetric; players: WindowScorer[]; windows: number });
export type PlayoffScorersPrep = { notFound: true } | { unavailable: true } | PlayoffScorersParams;

const best = <T extends Scorer>(players: T[], sort: ScorerSort | WindowMetric): T[] =>
    [...players].sort((a, b) => b[sort] - a[sort] || b.points - a.points || a.name.localeCompare(b.name)).slice(0, SCORER_ROWS);

export async function preparePlayoffScorers(Astro: AstroGlobal): Promise<PlayoffScorersPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-playoff-scorers', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const q = Astro.url.searchParams;
    const windows = q.get('view') === 'windows';
    const seasons = listedSeasons('nba').filter((s) => s >= FIRST_POSTSEASON + (windows ? WINDOW_SEASONS - 1 : 0));
    const current = seasons.at(-1)!, asked = Number(q.get('season')), chosen = seasons.includes(asked);
    let season = chosen ? asked : current;
    try {
        const [first, rows] = await Promise.all([retrieveSeriesLines(windows ? undefined : season), retrieveDefenses(windows ? undefined : season)]);
        let lines = first, allowed = rows;
        // until this season's playoffs begin, the bare page shows the last ones
        const fellBack = !chosen && !lines.some((l) => Number(l.season) === season);
        if (fellBack) {
            season -= 1;
            if (!windows) [lines, allowed] = await Promise.all([retrieveSeriesLines(season), retrieveDefenses(season)]);
        }
        const defenses = defensesOf(allowed, espnIdInSeason);
        const pairs = await Promise.all((windows ? [season - 2, season - 1, season] : [season]).map(retrievePlayerIds)).then((r) => r.flat()).catch((e: any) => { console.error(`ERROR while loading the nba ${season} player ids for the playoff scorers: ${e}`); return null; });
        const ids = new Map((pairs ?? []).flatMap((r) => (r.espn_athlete_id && r.nba_player_id ? [[Number(r.espn_athlete_id), Number(r.nba_player_id)] as const] : [])));
        // a load caught part way (a team's season not in yet) drops the players who met that team: show it, but don't keep it
        // (or shifts the league's average, or leaves a stretch without one of its postseasons)
        const played = new Set(lines.map((l) => Number(l.season)));
        const covered = lines.every((l) => defenses.get(Number(l.season))?.teams.has(opponentOf(l) ?? NaN)) && [...played].every((s) => defenses.get(s)!.teams.size >= teamsIn(s))
            && (!windows || Array.from({ length: WINDOW_SEASONS }, (_, i) => season - i).every((s) => played.has(s)));
        if (lines.length && covered && pairs) setCache(Astro, fellBack ? playerCache('nba') : seasonCache('nba'));
        else uncacheable(Astro);
        const shared = { season, seasons, current, ids };
        if (windows) {
            const sort = WINDOW_METRICS.find((m) => m === q.get('sort')) ?? 'share';
            const { players, windows: count } = windowScorers(lines, defenses, season);
            return { ...shared, view: 'windows', sort, qualified: players.length, players: best(players, sort), windows: count };
        }
        const sort = SCORER_SORTS.find((s) => s === q.get('sort')) ?? 'points';
        const players = scorers(lines, defenses, MIN_GAMES);
        return { ...shared, view: 'season', sort, qualified: players.length, players: best(players, sort) };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} playoff scorers: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
