/**
 * A played NCAA tournament ('bball-ncaa-history', ACC-2026-0536): sdv-db's ncaa_tournament_games, one row per game with both teams'
 * seeds, laid out as four regions and a Final Four. The row carries its place in the bracket (region_order, bracket_slot), so a
 * smaller women's field, whose top seeds sat out the first round, keeps its gaps. Results are only placed here, never worked out.
 */
export interface NcaaGameRow {
    season: number;
    /** how many teams the round started with: 64, 32, 16, 8, 4 or 2 */
    teams_left: number;
    /** 1 on, across the whole round: the winners of 2n-1 and 2n meet in slot n of the next */
    bracket_slot: number;
    /** null from the Final Four on */
    region: string | null;
    region_order: number | null;
    winner_id: number | string;
    winner: string;
    winner_seed: number;
    winner_score: number | null;
    loser_id: number | string;
    loser: string;
    loser_seed: number;
    loser_score: number | null;
    overtimes: number;
    no_contest: boolean;
    /** ESPN's, from 2003 on */
    game_id: number | string | null;
}

export interface NcaaSide { id: number; name: string; seed: number; score: number | null; won: boolean }
export interface NcaaGame { slot: number; gameId: string | null; overtimes: number; noContest: boolean; sides: [NcaaSide, NcaaSide] }
export interface NcaaRound { teams: number; label: string; games: NcaaGame[] }
export interface NcaaRegion {
    name: string;
    /** the first round's places, empty ones included: the bracket's height in games */
    places: number;
    rounds: NcaaRound[];
}
export interface NcaaBracket { regions: NcaaRegion[]; finals: NcaaRound[] }

const LABEL: Record<number, string> = { 64: 'Round of 64', 32: 'Round of 32', 16: 'Sweet 16', 8: 'Elite 8', 4: 'Semifinals', 2: 'Championship' };
/** A region's seeds from the top of the bracket to the bottom; a field of 32, 40 or 48 uses the same order without the missing ones. */
const SEED_ORDER = [1, 16, 8, 9, 5, 12, 4, 13, 6, 11, 3, 14, 7, 10, 2, 15];

const score = (v: number | null) => (v === null ? null : Number(v));
/** "OT", "2OT"; null for a game settled in regulation */
export const overtimeLabel = (n: number): string | null => (n > 0 ? `${n > 1 ? n : ''}OT` : null);

export function ncaaBracket(rows: NcaaGameRow[]): NcaaBracket {
    const region = new Map<number, number>();
    for (const r of rows) if (r.region_order !== null) for (const id of [r.winner_id, r.loser_id]) region.set(Number(id), r.region_order);
    const place = (s: NcaaSide) => (region.get(s.id) ?? 0) * 100 + SEED_ORDER.indexOf(s.seed);
    const toGame = (r: NcaaGameRow, before: number): NcaaGame => ({
        slot: r.bracket_slot - before, gameId: r.game_id === null ? null : String(r.game_id), overtimes: Number(r.overtimes), noContest: r.no_contest,
        sides: ([{ id: Number(r.winner_id), name: r.winner, seed: r.winner_seed, score: score(r.winner_score), won: true },
            { id: Number(r.loser_id), name: r.loser, seed: r.loser_seed, score: score(r.loser_score), won: false }] as [NcaaSide, NcaaSide]).sort((a, b) => place(a) - place(b)),
    });
    const round = (teams: number, of: NcaaGameRow[], before = 0): NcaaRound => ({ teams, label: LABEL[teams], games: of.map((r) => toGame(r, before)).sort((a, b) => a.slot - b.slot) });
    const sizes = [64, 32, 16, 8].filter((n) => rows.some((r) => r.teams_left === n));
    const regions = [1, 2, 3, 4].flatMap((order) => {
        const mine = rows.filter((r) => r.region_order === order);
        return mine.length === 0 ? [] : [{
            name: mine[0].region ?? `Region ${order}`, places: sizes[0] / 8,
            rounds: sizes.map((n) => round(n, mine.filter((r) => r.teams_left === n), (order - 1) * (n / 8))),
        }];
    });
    return { regions, finals: [4, 2].map((n) => round(n, rows.filter((r) => r.teams_left === n))).filter((r) => r.games.length > 0) };
}
