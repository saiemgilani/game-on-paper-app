import { CHART_PRESETS } from './chartPresets';
import { isPlusTeamMetric, metricTitle } from './chartBuilder';
import { COACH_BOARDS } from './coaches';
import { playerMetricsFor } from './constants';
import { PLAYER_CATEGORIES } from './players';
import { PLAYER_MAIN_COLUMNS, TEAM_MAIN_COLUMNS } from './plus';
import { teamLeaderMetrics } from './teamLeaders';

// Every stat on /admin/splits that can be Free or Plus on its own, read from the lists the pages themselves use, so a
// stat added to the chart builder or a board shows up here too (splitVotes.test.ts fails while a team stat has no family).

/** Free or Plus everywhere it ranks today, or 'm': free in the chart builder and Plus on Team Leaders or a board. */
export type Today = 'f' | 'p' | 'm';
export type Side = 'net' | 'off' | 'def' | '';
export type Cut = 'all' | 'pass' | 'rush';
export interface Stat { k: string; base: string; side: Side; cut: Cut; today: Today; label: string }
export interface StatRow { id: string; name: string; what: string; cells: Stat[] }
export interface StatFamily { id: string; title: string; note: string; rows: StatRow[] }
export type Scope = 'team' | 'player' | 'coach';

const TEAM: [id: string, title: string, note: string, rows: [base: string, name: string, what: string][]][] = [
    ['main', 'Main numbers', 'For all plays, these are the columns the team boards keep free. Their pass and run splits are Plus there.', [
        ['adj', 'Adjusted EPA per play', 'EPA per play, corrected for opponents'], ['EPAplay', 'EPA per play', ''],
        ['success', 'Success rate', 'Plays that gained EPA'], ['yardsplay', 'Yards per play', '']]],
    ['epa', 'EPA in total, per game and per drive', 'The main numbers in another unit.', [
        ['TEPA', 'Total EPA', ''], ['EPAgame', 'EPA per game', ''], ['EPAdrive', 'EPA per drive', '']]],
    ['big', 'Big plays', '', [
        ['explosive', 'Explosive play rate', ''], ['nonExplosiveEpaPerPlay', 'EPA per play without the big plays', '']]],
    ['downs', 'Downs and the red zone', 'The Situational board has most of these, and it is Plus.', [
        ['early_down_EPA', 'EPA per play on early downs', ''], ['late_down_success', 'Success on late downs', ''],
        ['third_down_success', 'Success on third down', ''], ['third_down_distance', 'Yards to go on third down', ''], ['red_zone_success', 'Success in the red zone', '']]],
    ['line', 'Run blocking', '', [
        ['line_yards', 'Line yards per run', ''], ['opportunity_rate', 'Opportunity rate', 'Runs the blockers gave a chance'], ['play_stuffed', 'Runs stopped for no gain', '']]],
    ['havoc', 'Havoc and turnovers', 'Havoc rate is Plus on the boards. Turnover Luck, a Plus board, shows giveaways and takeaways, and so does every team’s season page.', [
        ['havoc', 'Havoc rate', ''], ['turnovers', 'Turnovers', '']]],
    ['drives', 'Drives and field position', 'Drive Efficiency, a Plus board, has drives per game.', [
        ['pts_per_opp', 'Points per scoring chance', ''], ['start_position', 'Starting field position', ''], ['available_yards_pct', 'Share of available yards gained', ''],
        ['total_gained_yards', 'Total available yards gained', ''], ['total_available_yards', 'Total available yards', ''],
        ['yardsdrive', 'Yards per drive', ''], ['playsdrive', 'Plays per drive', ''], ['drivesgame', 'Drives per game', ''], ['drives', 'Total drives', '']]],
    ['volume', 'Volume and play mix', '', [
        ['playsgame', 'Plays per game', ''], ['plays', 'Total plays', ''], ['yardsgame', 'Yards per game', ''], ['yards', 'Total yards', ''],
        ['passrate', 'Pass rate', ''], ['rushrate', 'Run rate', '']]],
    ['opponents', 'Strength of opponents', 'Drive Efficiency and Schedule Strength show it as Plus.', [['strength_faced', 'Strength of opponents faced', '']]],
];

/** A team column's place in the grid: its stat, net / offense / defense, and all plays, passes or runs. */
function place(k: string): Pick<Stat, 'base' | 'side' | 'cut'> {
    const named: Record<string, [string, Side]> = {
        net_adj_epa: ['adj', 'net'], adj_off_epa: ['adj', 'off'], adj_def_epa: ['adj', 'def'], turnover_margin: ['turnovers', 'net'],
        off_strength_faced: ['strength_faced', 'off'], def_strength_faced: ['strength_faced', 'def'],
    };
    if (Object.hasOwn(named, k)) return { base: named[k][0], side: named[k][1], cut: 'all' };
    const [, base = k, side = '', cut = 'all'] = /^(.*)_(off|def|margin)(?:_(pass|rush))?$/.exec(k) ?? [];
    return { base, side: (side === 'margin' ? 'net' : side) as Side, cut: cut as Cut };
}

const boardFree = new Set(Object.values(TEAM_MAIN_COLUMNS).flat());
export const TEAM_STATS: Stat[] = teamLeaderMetrics({ kind: 'season', season: 0 }).flatMap((f) => f.metrics)
    .map((m) => ({ k: m.key, ...place(m.key), today: boardFree.has(m.key) ? 'f' : isPlusTeamMetric(m.key) ? 'p' : 'm', label: metricTitle(m.key) }));

const ORDER = { net: 0, off: 1, def: 2, '': 3 } as const;
const teamFamilies = TEAM.map(([id, title, note, rows]): StatFamily => ({
    id: `t-${id}`, title, note, rows: rows.map(([base, name, what]) => ({
        id: base, name, what, cells: TEAM_STATS.filter((s) => s.base === base).sort((a, b) => ORDER[a.side] - ORDER[b.side]),
    })),
}));

const one = (k: string, name: string, what: string, free: boolean): StatRow =>
    ({ id: k.replaceAll(':', '-'), name, what, cells: [{ k, base: k, side: '', cut: 'all', today: free ? 'f' : 'p', label: name }] });
const PLAYER_TITLE = { passing: 'Passers', rushing: 'Rushers', receiving: 'Receivers' } as const;
const LONG: Record<string, string> = {
    'Sack-Adj Yds': 'Yards after sacks', EPA: 'Total EPA', 'Yards/DB': 'Yards per dropback', 'EPA/DB': 'EPA per dropback', 'Pass SR%': 'Success rate', 'Rush SR%': 'Success rate',
    'Rec SR%': 'Success rate', Cmp: 'Completions', Att: 'Attempts', 'Cmp %': 'Completion rate', 'Pass Yds': 'Passing yards', 'Yards/Att': 'Yards per attempt', 'Pass TD': 'Passing touchdowns',
    'Game σ': 'Game-to-game swing', Floor: 'Floor: a bad game', Ceiling: 'Ceiling: a good game', 'Boom %': 'Boom rate', 'Bust %': 'Bust rate', 'Yards/Rush': 'Yards per run', 'EPA/Rush': 'EPA per run',
    'Rush TD': 'Rushing touchdowns', 'Catch %': 'Catch rate', 'Yards/Tgt': 'Yards per target', 'EPA/Tgt': 'EPA per target', 'Yards/Catch': 'Yards per catch', 'Rec TD': 'Receiving touchdowns',
};
const playerFamilies = PLAYER_CATEGORIES.map((c): StatFamily => ({
    id: `p-${c}`, title: PLAYER_TITLE[c], note: '',
    rows: Object.entries(playerMetricsFor(c, true, true)).map(([k, m]) => one(`${c}:${k}`, LONG[m.title] ?? m.title, '', PLAYER_MAIN_COLUMNS[c].includes(k))),
}));
const coachFamilies = Object.values(COACH_BOARDS).map((b): StatFamily => ({
    id: `c-${b.slug}`, title: b.title, note: '',
    rows: b.columns.map((c) => one(`coach:${b.slug}:${c.key}`, c.label, c.hover, c.key === b.defaultSort)),
}));

export const STAT_SCOPES: { id: Scope; title: string; lead: string; families: StatFamily[] }[] = [
    { id: 'team', title: 'Team stats', lead: 'College and NFL alike: the chart builder, Team Leaders and the team boards.', families: teamFamilies },
    { id: 'player', title: 'Player stats', lead: 'The season boards. Charting players is Plus already, whichever stat it is.', families: playerFamilies },
    { id: 'coach', title: 'Coach stats', lead: 'The coach boards show five coaches free, with the one column each board opens on.', families: coachFamilies },
];
export const STATS: Stat[] = STAT_SCOPES.flatMap((s) => s.families.flatMap((f) => f.rows.flatMap((r) => r.cells)));

const inCharts = new Set(CHART_PRESETS.flatMap((p) => [p.x, p.y]));
const splitsShown = /^(EPAplay|success|yardsplay)_(off|def)_(pass|rush)$|^havoc_(off|def)$/;
const moreLocked = /^EPA(drive|game)_|^start_position_margin$|^red_zone_success_|_strength_faced$/;
/** Ways to fill the team stats in one tap. `free` lists what stays free; every other team stat is Plus. */
export const STAT_STARTS = ([
    ['main', 'Main numbers only', (s) => s.today === 'f'],
    ['some', 'Main numbers with pass, run and havoc', (s) => s.today === 'f' || splitsShown.test(s.k)],
    ['charts', 'Only stats in the ready-made charts', (s) => inCharts.has(s.k)],
    ['more', '27 more Plus than the chart builder has', (s) => s.today !== 'p' && !moreLocked.test(s.k)],
    ['now', 'As the chart builder is today', (s) => s.today !== 'p'],
] as [string, string, (s: Stat) => boolean][]).map(([id, title, free]) => ({ id, title, free: TEAM_STATS.filter(free).map((s) => s.k) }));
