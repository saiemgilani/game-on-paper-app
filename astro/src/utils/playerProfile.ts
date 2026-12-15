/**
 * TFD-13, 'player-profile-tiles': the player page's Player Profile panel, as table rows (one metric a row, one column per
 * team he played for that season). Every number is a producer column read as published, none recomputed here:
 *  - the rushing profile is his season rushing row (`<league>.rushing`, the page's own seasons read): the carry shares by
 *    yards gained (line yards = 4 or fewer, second level = 5 to 10, open field = 11 or more; the three sum to 1), the
 *    stuff rate (0 or fewer yards) with its published rank, and EPA per carry within one score (8 points either way at
 *    the snap) and otherwise, each with the carries it is over;
 *  - the target and share-of-team rows are his `usage_players` row: targets, target share, EPA per target, touch share,
 *    first-down share, red-zone touches (and the touchdowns among them); and, once the producer publishes them, aDOT
 *    (`adot`) and red-zone share (rz_touches / `team_rz_touches`, the one ratio taken here, as touch_share is published).
 * A row whose value is missing for every team is left out, so a season the producer has no profile columns for shows none.
 * Pure, so vitest runs it.
 */
import { formatNumber, formatPercent, formatRank, numberOrNull } from './misc';
import type { SeasonRow } from './players';
import type { UsageRow } from './usageBoard';

export interface ProfileTeam { id: string; name: string }
export interface ProfileRow { key: string; label: string; title: string; cells: { value: string; note: string | null }[] }
export interface ProfileTable { teams: ProfileTeam[]; rows: ProfileRow[] }

type Row = Record<string, unknown>;
interface Metric { key: string; label: string; title: string; value: (r: Row) => string | null; note?: (r: Row) => string | null }

/** a cell's text, or null when the column is missing */
const pct = (col: string) => (r: Row) => numberOrNull(r[col]) === null ? null : formatPercent(r[col]);
const num = (col: string, fixed: number) => (r: Row) => numberOrNull(r[col]) === null ? null : formatNumber(r[col], fixed);
/** rz_touches / team_rz_touches, the way touch_share is touches / team_touches; null without a team total */
const rzShare = (r: Row) => {
    const mine = numberOrNull(r.rz_touches), team = numberOrNull(r.team_rz_touches);
    return mine === null || team === null || team <= 0 || mine > team ? null : formatPercent(mine / team);
};
const n = (col: string, unit: string) => (r: Row) => { const x = numberOrNull(r[col]); return x === null ? null : `${Math.round(x)} ${unit}`; };

const RUSHING: Metric[] = [
    { key: 'carries', label: 'Carries', title: 'Rushing plays in the season leaderboard row', value: num('plays', 0) },
    { key: 'line', label: 'Gained 0-4 yards', title: 'Share of his carries that gained 4 or fewer yards, losses included', value: pct('line_yards_share') },
    { key: 'second', label: 'Second level (5-10)', title: 'Share of his carries that gained 5 to 10 yards', value: pct('second_level_share') },
    { key: 'open', label: 'Open field (11+)', title: 'Share of his carries that gained 11 or more yards', value: pct('open_field_share') },
    { key: 'stuff', label: 'Stuff rate', title: 'Share of his carries for 0 or fewer yards; the rank is among qualifying rushers, 1 = fewest stuffs', value: pct('stuff_rate'),
        note: (r) => numberOrNull(r.stuff_rate_rank) === null ? null : `#${formatRank(numberOrNull(r.stuff_rate_rank))}` },
    { key: 'one-score', label: 'EPA/carry, one score', title: 'EPA per carry with his offense within 8 points either way at the snap', value: num('EPAplay_one_score', 2), note: n('EPAplay_one_score_n', 'car.') },
    { key: 'not-one-score', label: 'EPA/carry, otherwise', title: 'EPA per carry with his offense more than 8 points ahead or behind at the snap', value: num('EPAplay_not_one_score', 2), note: n('EPAplay_not_one_score_n', 'car.') },
];
/** the profile columns proper: a row carrying none of them (a season before the producer added them) has no profile */
const RUSHING_PROFILE_KEYS = ['line_yards_share', 'second_level_share', 'open_field_share', 'stuff_rate', 'EPAplay_one_score', 'EPAplay_not_one_score'];

const USAGE: Metric[] = [
    { key: 'targets', label: 'Targets', title: 'Passes thrown his way', value: num('targets', 0) },
    { key: 'target-share', label: 'Target share', title: "His share of the team's targets", value: pct('target_share') },
    { key: 'epa-target', label: 'EPA/target', title: 'EPA per target with him named as the receiver', value: num('epa_per_target', 2) },
    // `adot` is a producer column still to land (owner 2026-12-15): until a republish carries it, no row
    { key: 'adot', label: 'aDOT', title: 'Average depth of target: air yards per target, over his charted targets', value: num('adot', 1) },
    { key: 'touch-share', label: 'Touch share', title: "His share of the team's touches (rushes plus receptions)", value: pct('touch_share') },
    { key: 'first-down-share', label: '1st down share', title: "His share of the team's first downs", value: pct('first_down_share') },
    // `team_rz_touches` is a producer column still to land (owner 2026-12-15): until a republish carries it, no row and
    // the touches row below stands alone, as before
    { key: 'rz-share', label: 'Red-zone share', title: "His share of the team's red-zone touches", value: rzShare,
        note: (r) => rzShare(r) === null ? null : `${Math.round(Number(r.rz_touches))} of ${Math.round(Number(r.team_rz_touches))}` },
    { key: 'rz-touches', label: 'Red-zone touches', title: 'Touches snapped in the red zone; the touchdowns among them beside', value: num('rz_touches', 0), note: n('rz_touchdowns', 'TD') },
];

function table(rows: Row[], metrics: Metric[], team: (r: Row) => ProfileTeam): ProfileTable {
    const shown = metrics
        .map((m) => ({ key: m.key, label: m.label, title: m.title, cells: rows.map((r) => ({ value: m.value(r), note: m.note?.(r) ?? null })) }))
        .filter((m) => m.cells.some((c) => c.value !== null))
        .map((m) => ({ ...m, cells: m.cells.map((c) => ({ value: c.value ?? '—', note: c.value === null ? null : c.note })) }));
    return { teams: rows.map(team), rows: shown };
}

/** His rushing profile for `season`, one column per team-season (busiest first); null when no row carries profile columns. */
export function rushingProfile(seasonRows: SeasonRow[], season: number): ProfileTable | null {
    const rows = seasonRows
        .filter((r) => r.category === 'rushing' && Number(r.season) === season && RUSHING_PROFILE_KEYS.some((k) => numberOrNull(r[k]) !== null))
        .toSorted((a, b) => Number(b.plays ?? 0) - Number(a.plays ?? 0));
    if (rows.length === 0) return null;
    return table(rows, RUSHING, (r) => ({ id: String(r.team_id ?? ''), name: String(r.pos_team ?? '') }));
}

/** His target and share-of-team rows, one column per team (most touches first); null without a usage row. */
export function usageProfile(usage: UsageRow[], league: string): ProfileTable | null {
    const rows = usage.toSorted((a, b) => Number(b.opportunities ?? 0) - Number(a.opportunities ?? 0));
    if (rows.length === 0) return null;
    // NFL air yards come on completions only (PassDirectionTable), so an NFL aDOT would not be a per-target depth
    const metrics = league === 'cfb' ? USAGE : USAGE.filter((m) => m.key !== 'adot');
    const t = table(rows, metrics, (r) => ({ id: String(r.pos_team_id ?? ''), name: String(r.pos_team ?? '') }));
    return t.rows.length > 0 ? t : null;
}
