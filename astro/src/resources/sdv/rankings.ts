import { CFB_TEAM_METRIC_CATEGORIES, SDV_TEAM_METRIC_CATEGORIES } from '../../utils/constants';
import { PHASES } from '../../utils/specialTeamsColumns';
import { fieldGoalCell, phaseCell, type SpecialTeamsRow } from '../../utils/specialTeamsPhase';
import type { SDVTeamSummary } from '../sdv';
import type { Row } from './response';

/** Ranks in the order asked (1 first), ties taking their average rank as the producers' `_rank` columns do; a non-number gets none. */
export function averageRanks(values: unknown[], higherFirst: boolean): (number | undefined)[] {
    const nums = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    // O(n²) over at most 140 teams per board.
    return values.map((v) => typeof v === 'number' && Number.isFinite(v)
        ? 1 + nums.filter((q) => (higherFirst ? q > v : q < v)).length + (nums.filter((q) => q === v).length - 1) / 2
        : undefined);
}

// Only write to rows created by the board transforms below. The source rows may be reused.
function rankColumn(rows: Row[], key: string, higherFirst: boolean, sourceKey = key): void {
    const ranks = averageRanks(rows.map(row => row[sourceKey]), higherFirst);
    ranks.forEach((rank, i) => {
        if (rank !== undefined) rows[i][`${key}_rank`] = rank;
    });
}

// [column, higher first]: the order the college producers rank them in (fewer points allowed, and the stingiest defenses
// faced, lead; utils/misc.ts shouldInvertSortForMetric)
const NFL_DRIVE_RANKED: readonly (readonly [string, boolean])[] = [
    ['pts_per_drive_margin', true], ['pts_per_drive_off', true], ['pts_per_drive_def', false],
    ['def_strength_faced', false], ['off_strength_faced', true],
];

export type BoardTeam = { team_id: number | string; pos_team: string; conference: string | null };
export type DriveRow = { team_id?: number; pos_team_id?: number; pts_per_drive?: number | null; def_pts_per_drive?: number | null };

/**
 * The 'nfl-drive-efficiency' board: nfl.team_summaries' drives per game (with its producer rank) and strength faced,
 * joined on team_id to nfl.team_tendencies' points per drive for and against. The NFL publishes no opponent-adjusted
 * drive rating (fei_*), so the board has none (constants.ts teamBoardColumns), and no rank for points per drive or
 * strength faced: those ranks are worked out here over the 32 teams, in the producers' order. team_tendencies counts the
 * postseason too, team_summaries the regular season only (the board's note says so).
 */
export function rankNflDriveEfficiency(summaries: readonly DriveRow[], tendencies: readonly DriveRow[]): SDVTeamSummary[] {
    const byTeam = new Map(tendencies.map((t) => [String(t.pos_team_id), t]));
    const rows = summaries.map((s) => {
        const t = byTeam.get(String(s.team_id));
        const off = t?.pts_per_drive ?? null, def = t?.def_pts_per_drive ?? null;
        return { ...s, pts_per_drive_off: off, pts_per_drive_def: def, pts_per_drive_margin: off != null && def != null ? off - def : null };
    });
    for (const [key, higherFirst] of NFL_DRIVE_RANKED) rankColumn(rows, key, higherFirst);
    return rows as unknown as SDVTeamSummary[];
}

/**
 * TFD-2g, the 'cfb-defense-vs-position' board: cfb.defense_vs_position's FBS rows (one per defense and position group
 * it faced, QB / RB / WR / TE) become one row per defense, its columns `<group>_<metric>` (`wr_epa_per_play_allowed`).
 * Every value and percentile is the producer's. A column's `_rank` is only the order of the producer's `_pct` for it
 * (higher is the better defense, among FBS defenses with 3+ games), ties taking their average rank as the producers'
 * `_rank` columns do (T-), so the board sorts and shades as the producer ranks. A cell with no percentile (under 3
 * games against that group) has no rank: sorted by that column the board leaves the defense out, as every board
 * leaves out an unranked team; under any other sort the cell shows unshaded. A group the defense never faced has no
 * value, and its cell shows "-".
 */
export const DVP_METRICS = ['epa_per_play_allowed', 'success_rate_allowed', 'rush_yards_per_carry_allowed', 'yards_per_target_allowed'];
export function pivotDefenseVsPosition(rows: readonly (BoardTeam & Row)[]): SDVTeamSummary[] {
    const byTeam = new Map<string, BoardTeam>();
    for (const r of rows) {
        const id = String(r.team_id);
        if (!byTeam.has(id)) byTeam.set(id, { team_id: r.team_id, pos_team: r.pos_team, conference: r.conference });
        const team: Row = byTeam.get(id)!;
        const group = String(r.position_group).toLowerCase();
        for (const m of DVP_METRICS) {
            if (r[m] == null) continue;
            team[`${group}_${m}`] = r[m];
            team[`${group}_${m}_pct`] = r[`${m}_pct`];
        }
    }
    const teams = [...byTeam.values()];
    for (const key of Object.keys(SDV_TEAM_METRIC_CATEGORIES['position-defense'])) {
        rankColumn(teams, key, true, `${key}_pct`);
    }
    return teams as SDVTeamSummary[];
}

/**
 * 'cfb-fourth-downs' (and the Plus page's college season board, 'cfb-plus-fourth-downs'): cfb.team_tendencies' fourth-down
 * columns for the season's FBS teams, joined on the ESPN team id to cfb.team_summaries' rows (the season's FBS population,
 * each with its conference). team_tendencies counts a team's every game, FCS opponents and the postseason included, and
 * publishes no rank, so each column's `_rank` is computed here over the FBS teams with a value: 1 the highest, except the
 * two win-probability-left columns, where 1 is the lowest. Ties take their average rank, as the producers' `_rank` columns
 * do. Model Go Rate is fourth_model_go over fourth_decisions; the producer's own rates are the same counts' ratios.
 */
export const CFB_FOURTH_DOWN_READS = ['fourth_decisions', 'fourth_model_go', 'go_rate', 'go_rate_when_model_says_go', 'fourth_agreement_rate',
    'fourth_conversion_rate', 'fourth_wp_left_per_decision', 'fourth_wp_left'];
const FOURTH_DOWN_LOWER_IS_BETTER = ['fourth_wp_left', 'fourth_wp_left_per_decision'];
export function rankCfbFourthDowns(teams: readonly BoardTeam[], tendencies: readonly Row[]): SDVTeamSummary[] {
    const byTeam = new Map(tendencies.map((t) => [String(t.pos_team_id), t]));
    const rows: BoardTeam[] = teams.flatMap((s) => {
        const t = byTeam.get(String(s.team_id));
        if (!t) return [];
        const row: Row = {};
        for (const c of CFB_FOURTH_DOWN_READS) row[c] = typeof t[c] === 'number' && Number.isFinite(t[c]) ? t[c] : null;
        const go = row.fourth_model_go, decisions = row.fourth_decisions;
        row.fourth_model_go_rate = typeof go === 'number' && typeof decisions === 'number' && decisions > 0 ? go / decisions : null;
        return [{ ...s, pos_team_id: t.pos_team_id, ...row }];
    });
    for (const key of Object.keys(CFB_TEAM_METRIC_CATEGORIES['fourth-downs'])) {
        rankColumn(rows, key, !FOURTH_DOWN_LOWER_IS_BETTER.includes(key));
    }
    return rows as SDVTeamSummary[];
}

/**
 * ACC-2026-0493, the 'special-teams-board' boards: special_teams_phase's row for each of the season's teams, joined on team_id
 * to team_summaries (its short name and conference, and in college the season's FBS population). The values are the season team
 * page's Special Teams table's, from the same cells (utils/specialTeamsPhase.ts): the per-kick edge over an average unit, the
 * four phases' total per game, and field goals made over expected per attempt. Ranks are the producer's, one per phase. The
 * producer ranks a team with no kick in a phase after every rated one, so that team gets neither value nor rank there.
 */
export function joinSpecialTeams(teams: readonly BoardTeam[], phases: readonly SpecialTeamsRow[]): SDVTeamSummary[] {
    const byTeam = new Map(phases.map((p) => [String(p.team_id), p]));
    const rows = teams.flatMap((t) => {
        const p = byTeam.get(String(t.team_id));
        if (!p) return [];
        const total = typeof p.st_epa_per_game === 'number' ? p.st_epa_per_game : null;
        const row: Row = { st_epa_per_game: total, st_epa_per_game_rank: total === null ? null : p.st_rank };
        for (const { key } of PHASES) {
            const cell = phaseCell(p, key);
            row[`${key}_epa_edge`] = cell?.perKick ?? null;
            row[`${key}_epa_edge_rank`] = cell?.perKick == null ? null : cell.rank;
        }
        const fg = fieldGoalCell(p);
        row.fg_moe_shrunk = fg?.value ?? null;
        row.fg_moe_shrunk_rank = fg?.rank ?? null;
        return [{ ...t, ...row }];
    });
    return rows as unknown as SDVTeamSummary[];
}
