/**
 * The compare page's shot charts (behind 'bball-compare'): one square chart a compared player, in their card's season, drawn as
 * the player page's is (their shots, that season's league squares) but with ONE size scale for the page. The player page
 * sizes its squares by that player's own busiest spots, so two of those charts beside each other do not compare; here a
 * square of a given size holds the same number of attempts on every chart (ACC-2026-0709).
 *
 * Reads: each player's shots and each card season's league context, the player page's own cached reads. Decorative: a
 * failed one is that chart's "unavailable" line and an uncached page, never a 503.
 */
import { quantile } from 'd3-array';
import { courtFor, placeholderFor, type Court } from '../../basketball/config';
import { leagueContextFromRows, leagueSquaresFromRows, shotsFromRows } from '../../nba/adapters';
import { squareCells, type SquareCell } from '../../nba/charts/hexShotChart';
import { SQUARE_SIDE } from '../../nba/dashboard';
import { LEAGUE_PRIOR_ATTEMPTS, shootingLine, squaresVsLeague } from '../../nba/data/aggregate';
import { COURT } from '../../nba/data/court';
import { placeholderNote, placeholderSplit } from '../../nba/data/placeholder';
import { retrieveLeagueContextRows, retrievePlayerShots } from '../../resources/nbaShots';
import type { BasketballLeague } from '../../utils/league';

interface ComparePlayerShots {
    id: string;
    attempts: number;
    fgPct: number | null;
    /** null: a read failed (the chart says so; the page is not cached) */
    cells: SquareCell[] | null;
    /** the shots left off the chart for want of a location ('' when none) */
    note: string;
    /** only a non-NBA court rides along, as buildDashboard's */
    court?: Court;
}

export interface CompareShots {
    players: ComparePlayerShots[];
    side: number;
    /** attempts at which a square is full size on every chart (the 95th percentile of all the drawn squares) */
    cap: number;
    /** a season's league context had no square rows (sdv-db's derived tables not rebuilt): those charts colour by zone */
    noLeagueSquares: boolean;
}

/** Never rejects; `degraded` when the page should not be cached. */
export async function readCompareShots(league: BasketballLeague, wanted: { id: string; season: number }[]): Promise<{ shots: CompareShots; degraded: boolean }> {
    let degraded = false, noLeagueSquares = false;
    const contexts = new Map([...new Set(wanted.map((w) => w.season))].map((season) => {
        const read = retrieveLeagueContextRows(season, league).then((rows) => {
            const squares = leagueSquaresFromRows(rows);
            if (squares.length === 0) {
                console.warn(`${league} ${season}: shot_league_context has no square rows; the player compare charts colour by zone`);
                noLeagueSquares = degraded = true;
            }
            return { hexIndex: leagueContextFromRows(rows).hexIndex, squares };
        });
        read.catch(() => {}); // reported once a player below
        return [season, read] as const;
    }));
    const players = await Promise.all(wanted.map(async ({ id, season }): Promise<ComparePlayerShots> => {
        try {
            const [rows, context] = await Promise.all([retrievePlayerShots(season, Number(id), league), contexts.get(season)!]);
            const shots = shotsFromRows(rows), court = courtFor(league, season), line = shootingLine(shots);
            const { located, unlocated } = placeholderSplit(shots, placeholderFor(league, season));
            return {
                id, attempts: line.attempts, fgPct: line.fgPct,
                cells: squareCells(squaresVsLeague(located, context.hexIndex, SQUARE_SIDE, LEAGUE_PRIOR_ATTEMPTS, court, context.squares), SQUARE_SIDE),
                note: placeholderNote(unlocated, shots.length, 'season'),
                ...(court === COURT ? {} : { court }),
            };
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} ${season} shots of player ${id} for player compare: ${e}, ${e?.stack}`);
            degraded = true;
            return { id, attempts: 0, fgPct: null, cells: null, note: '' };
        }
    }));
    const cap = Math.max(2, Math.ceil(quantile(players.flatMap((p) => p.cells ?? []), 0.95, (c) => c[2]) ?? 2));
    return { shots: { players, side: SQUARE_SIDE, cap, noLeagueSquares }, degraded };
}
