/**
 * Who a college team kept, brought in and lost since the season before ('bball-roster-moves', ACC-2026-0525): sdv-db's `roster_moves`, a row a
 * player. It says where a player was, never why.
 */
export const MOVES = [
    { key: 'back', label: 'Back' }, { key: 'in', label: 'From another college' }, { key: 'new', label: 'New' },
    { key: 'out', label: 'To another college' }, { key: 'gone', label: 'Gone' },
] as const;
export type Move = (typeof MOVES)[number]['key'];
const TOTALS = ['gp', 'min', 'pts', 'reb', 'ast'] as const;
type Total = (typeof TOTALS)[number];
/** A `roster_moves` row: this season's totals, and last season's with `prev_`. */
export type RosterMoveRow = { athlete_id: number; athlete_display_name: string | null; position: string | null; class_year: string | null; move: Move; other_team_id: number | null; other_team_name: string | null }
    & { [K in Total | `prev_${Total}`]: number | null };
export const ROSTER_MOVE_COLUMNS = ['athlete_id', 'athlete_display_name', 'position', 'class_year', 'move', 'other_team_id', 'other_team_name', ...TOTALS.map((t) => `prev_${t}`), ...TOTALS].join(',');
/** The first season with an ESPN roster file; before it a player who did not play is on no list. */
export const ROSTERS_FROM = { mbb: 2025, wbb: 2026 } as const;

/** Games, and what he averaged in them; null without a game. */
export interface SeasonLine { gp: number; min: number | null; pts: number | null; reb: number | null; ast: number | null }
export interface MovedPlayer { id: number; name: string; detail: string; other: { id: number; name: string } | null; before: SeasonLine | null; now: SeasonLine | null }
export interface RosterMoves {
    groups: { key: Move; label: string; players: MovedPlayer[] }[];
    counts: Record<Move, number>;
    /** 0 to 100: the share of last season's minutes played by those who are back; null when nobody listed played */
    backMinutes: number | null;
}

const line = (r: RosterMoveRow, prefix: '' | 'prev_'): SeasonLine | null => {
    const gp = Number(r[`${prefix}gp`] ?? 0);
    if (!gp) return null;
    const per = (t: Total) => { const v = r[`${prefix}${t}`]; return v == null ? null : Number(v) / gp; };
    return { gp, min: per('min'), pts: per('pts'), reb: per('reb'), ast: per('ast') };
};

// ESPN's box scores leave a few players without a name
const nameOf = (r: RosterMoveRow) => r.athlete_display_name || 'Name not listed';

/** Null: no row for the team. */
export function rosterMoves(rows: readonly RosterMoveRow[]): RosterMoves | null {
    if (!rows.length) return null;
    const minutes = (of: readonly Move[]) => rows.filter((r) => of.includes(r.move)).reduce((n, r) => n + Number(r.prev_min ?? 0), 0);
    // everyone who played here last season is back, out or gone: one who came in played those minutes elsewhere
    const all = minutes(['back', 'out', 'gone']);
    const key = (r: RosterMoveRow) => Number((r.move === 'out' || r.move === 'gone' ? r.prev_min : r.min ?? r.prev_min) ?? -1);
    const groups = MOVES.map((m) => ({
        ...m,
        players: rows.filter((r) => r.move === m.key).sort((a, b) => key(b) - key(a) || nameOf(a).localeCompare(nameOf(b))).map((r) => ({
            id: Number(r.athlete_id), name: nameOf(r), detail: [r.position, r.class_year].filter(Boolean).join(', '),
            other: r.other_team_id != null && r.other_team_name ? { id: Number(r.other_team_id), name: r.other_team_name } : null,
            before: line(r, 'prev_'), now: line(r, ''),
        })),
    }));
    return { groups: groups.filter((g) => g.players.length), counts: Object.fromEntries(groups.map((g) => [g.key, g.players.length])) as Record<Move, number>, backMinutes: all > 0 ? (100 * minutes(['back'])) / all : null };
}
