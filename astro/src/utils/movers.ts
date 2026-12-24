/**
 * Who changed most since the week before ('cfb-movers'): teams by opponent-adjusted net rating, from the ratings after each week,
 * and players by EPA a play over their latest full window against the one before it (utils/form.ts). Pure: routes/playerTools.ts reads.
 */
import { activeRows, FORM_UNITS, PLAY_SD, type FormRow, type FormUnit } from './form';

export interface TeamWeek { team_id: number; through_week: number; games: number | null; adj_net: number | null; net_rank: number | null; adj_off_epa: number | null; adj_def_epa: number | null }
export interface TeamMove {
    teamId: number; name: string;
    net: number; rank: number; before: number; change: number; ranks: number;
    /** EPA a play each side added: a defense that allows less counts up */
    offense: number | null; defense: number | null;
    /** false: its rating moved because its opponents' did */
    played: boolean;
}
export const MOVERS_SHOWN = 15;
/** A smaller change prints as 0.000, so it is not a move. */
const LEAST = 0.0005;
const finite = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v);

/** The weeks with a week before them to compare, newest first. */
export function moverWeeks(rows: TeamWeek[]): number[] {
    const weeks = [...new Set(rows.map((r) => Number(r.through_week)))].sort((a, b) => b - a);
    return weeks.slice(0, -1);
}
export function teamMoves(rows: TeamWeek[], names: Map<number, string>, week: number): { up: TeamMove[]; down: TeamMove[] } {
    const last = Math.max(...rows.map((r) => Number(r.through_week)).filter((w) => w < week));
    const old = new Map(rows.filter((r) => Number(r.through_week) === last).map((r) => [Number(r.team_id), r]));
    const moves = rows.flatMap((r): TeamMove[] => {
        const b = old.get(Number(r.team_id)), name = names.get(Number(r.team_id));
        if (Number(r.through_week) !== week || !b || !name || !finite(r.adj_net) || !finite(b.adj_net) || !finite(r.net_rank) || !finite(b.net_rank)) return [];
        return [{
            teamId: Number(r.team_id), name, net: r.adj_net, rank: r.net_rank, before: b.net_rank, change: r.adj_net - b.adj_net, ranks: b.net_rank - r.net_rank,
            offense: finite(r.adj_off_epa) && finite(b.adj_off_epa) ? r.adj_off_epa - b.adj_off_epa : null,
            defense: finite(r.adj_def_epa) && finite(b.adj_def_epa) ? b.adj_def_epa - r.adj_def_epa : null,
            played: Number(r.games ?? 0) > Number(b.games ?? 0),
        }];
    }).sort((a, b) => b.change - a.change || a.teamId - b.teamId);
    return { up: moves.filter((m) => m.change >= LEAST).slice(0, MOVERS_SHOWN), down: moves.filter((m) => m.change <= -LEAST).reverse().slice(0, MOVERS_SHOWN) };
}

/** The week the page opens on: the newest that fills both lists. Army and Navy alone after championship week move almost nobody. */
export function openingWeek(rows: TeamWeek[], names: Map<number, string>): number | null {
    const weeks = moverWeeks(rows);
    return weeks.find((w) => { const m = teamMoves(rows, names, w); return m.up.length === MOVERS_SHOWN && m.down.length === MOVERS_SHOWN; }) ?? weeks[0] ?? null;
}

export const PLAYER_WINDOWS = [{ unit: 'dropback', windowN: 50 }, { unit: 'carry', windowN: 50 }, { unit: 'target', windowN: 30 }] as const satisfies { unit: FormUnit; windowN: number }[];
export const PLAYERS_SHOWN = 5;
export interface PlayerMoves { unit: FormUnit; windowN: number; label: string; up: FormRow[]; down: FormRow[] }
/** The players whose change is larger than two standard errors of a difference between two windows that long. */
export function playerMoves(unit: FormUnit, windowN: number, rows: FormRow[]): PlayerMoves {
    const bar = 2 * PLAY_SD.cfb[unit] * Math.sqrt(2 / windowN);
    const real = activeRows('cfb', rows).filter((r) => finite(r.delta_prev) && Math.abs(r.delta_prev) >= bar).sort((a, b) => b.delta_prev! - a.delta_prev!);
    return { unit, windowN, label: FORM_UNITS[unit].label, up: real.filter((r) => r.delta_prev! > 0).slice(0, PLAYERS_SHOWN), down: real.filter((r) => r.delta_prev! < 0).reverse().slice(0, PLAYERS_SHOWN) };
}
