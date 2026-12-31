import { chartKey, COACH_IS_TEAM, looseEnds, makeFit } from '../admin/splitState';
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

/** The ready-made charts everyone can open; the rest are Plus. */
export const FREE_CHARTS = CHART_PRESETS.filter((c) => !c.plus);
const inCharts = new Set(FREE_CHARTS.flatMap((p) => [p.x, p.y]));
const splitsShown = /^(EPAplay|success|yardsplay)_(off|def)_(pass|rush)$|^havoc_(off|def)$/;
const moreLocked = /^EPA(drive|game)_|^start_position_margin$|^red_zone_success_|_strength_faced$/;
/** Rows by the name `looseEnds` calls them. */
export const STAT_NAMES: Record<string, string> = Object.fromEntries(STAT_SCOPES.flatMap((s) => s.families.flatMap((f) => f.rows.map((r) => [r.cells.length === 1 && !r.cells[0].side ? r.cells[0].k : r.id, r.name]))));
/** The coach columns that repeat a team stat, which a whole answer sets to the same level. */
export const COACH_FOLLOWS = Object.entries(COACH_IS_TEAM).map(([c, t]) => [`coach:${c}`, t] as const);
const teamKeys = new Set(TEAM_STATS.map((s) => s.k));
/** What doesn't fit when `free` is free and every other team stat is Plus. */
export function answerGaps(free: ReadonlySet<string>) {
    const coach = new Map<string, string>(COACH_FOLLOWS);
    return looseEnds(STATS, (k) => { const t = coach.get(k) ?? k; return teamKeys.has(t) ? (free.has(t) ? 'f' : 'p') : null; }, STAT_NAMES, FREE_CHARTS);
}
const fit = (charts: typeof FREE_CHARTS) => makeFit(boardFree, STATS, STAT_NAMES, charts);
/** The main numbers and the free ready-made charts, made to fit. */
const fitting = fit(FREE_CHARTS);
/** Each ready-made chart, what it draws, and how many stats rest on it: what the answer above could put in Plus without a free one, or would open with a Plus one. */
export const CHART_COSTS = CHART_PRESETS.map((c) => ({
    ...c, key: chartKey(c), draws: [c.x, c.y].map((k) => TEAM_STATS.find((s) => s.k === k)!.label).join(' and '),
    back: c.plus ? fit([...FREE_CHARTS, c]).size - fitting.size : fitting.size - fit(FREE_CHARTS.filter((o) => o !== c)).size,
}));

/** Whole answers for the team stats. `free` lists what stays free; every other team stat is Plus. `good` and `cost` are why and what it takes. */
export const STAT_STARTS = ([
    ['main', 'Only the 12 main numbers', (s) => s.today === 'f',
        'Adjusted EPA, EPA, success rate and yards per play, each for net, offense and defense. The team boards keep the same 12 free, so every page would agree.',
        'Visitors can no longer chart passing or running on its own.'],
    ['some', 'The 12 main numbers, plus pass, run and havoc', (s) => s.today === 'f' || splitsShown.test(s.k),
        'Adds EPA, success rate and yards per play on passes and on runs, and havoc rate, for offense and defense: how good is the pass game, the run game, the defense against each.',
        'The Offense and Defense boards would open those seven columns each, which Plus holds back there now.'],
    ['fits', 'The main numbers and the free ready-made charts, made to fit', (s) => fitting.has(s.k),
        `The one answer with nothing to fix. All ${FREE_CHARTS.length} free ready-made charts work for everyone, offense always matches defense, and nothing Plus can be worked out from something free.`,
        'It opens more than the charts need, because free numbers give others away: with EPA per play and plays free, total EPA is a multiplication.'],
    ['charts', 'Only what the free ready-made charts use', (s) => inCharts.has(s.k),
        `All ${FREE_CHARTS.length} free ready-made charts keep working for everyone, and nothing else is free.`,
        'The list is uneven, because it follows the charts. It has pass rate for the offense only, for example.'],
    ['more', 'The chart builder as it is, less 27 stats', (s) => s.today !== 'p' && !moreLocked.test(s.k),
        'Holds back EPA per drive, EPA per game, the red zone, strength of opponents and net starting field position. Visitors lose the least of any answer that adds to Plus.',
        'Some of the 27 can be worked out from what stays free. Team Leaders and the boards would open 123 stats that are Plus there now.'],
    ['now', 'The chart builder as it is today', (s) => s.today !== 'p',
        'Visitors lose nothing.',
        'Plus keeps 25 stats, and Team Leaders and the boards would open the other 150 they lock now.'],
] as [string, string, (s: Stat) => boolean, string, string][])
    .map(([id, title, free, good, cost]) => ({ id, title, good, cost, free: TEAM_STATS.filter(free).map((s) => s.k) }));

const SIDES = { net: 'net', off: 'offense', def: 'defense', '': '' } as const;
const and = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join(''));
/** Some of a stat's parts in words: "net, offense and defense", "offense and defense, on passes and on runs". */
export function partsText(cells: Stat[]): string {
    const byCut = (['all', 'pass', 'rush'] as const).map((cut) => [cut, and(cells.filter((c) => c.cut === cut).map((c) => SIDES[c.side]))] as const).filter(([, t]) => t);
    const said = Map.groupBy(byCut, ([, t]) => t);
    const on = (cuts: string[]) => and(cuts.map((c) => ({ all: 'all plays', pass: 'passes', rush: 'runs' })[c]!));
    return [...said].map(([t, cuts]) => (cuts.length === 1 && cuts[0][0] === 'all' && byCut.length === 1 ? t : `${t} on ${on(cuts.map(([c]) => c))}`)).join('; ');
}
/** The team stats in `keep`, by family: what one answer leaves free, or turns Plus. */
export const familyLists = (keep: (s: Stat) => boolean) => teamFamilies
    .map((f) => ({ title: f.title, rows: f.rows.map((r) => ({ name: r.name, parts: partsText(r.cells.filter(keep)) })).filter((r) => r.parts) })).filter((f) => f.rows.length);
