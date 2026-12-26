/**
 * Unit battles (/battles, 'cfb-unit-battles'): the chance before kickoff that each offense runs and passes better than the average game
 * against the defense it is about to face, and whether it did. python/tools/fit_unit_battles.py fits the two chances and writes
 * static/unit-battles-model.json with its held-out record; `battleChance` and `sofar` repeat that script's inputs, so change both together.
 */
import MODEL from '../static/unit-battles-model.json';

/** The first season the fit never saw: every graded battle on the page is out of sample. */
export const BATTLES_FIRST_SEASON = MODEL.holdout[0];
export const BATTLE_UNITS = ['run', 'pass'] as const;
export type BattleUnit = (typeof BATTLE_UNITS)[number];
/** EPA a play an offense must beat to win its battle: the average game, 2015 to 2021 */
export const PAR: Record<BattleUnit, number> = MODEL.par;
/** What the fit scored on the seasons it was not fitted on. */
export const HELD_OUT = { run: MODEL.models.offense_run, pass: MODEL.models.offense_pass } as const;
const PLAYED: Record<BattleUnit, readonly [epa: 'EPA_rushing_overall' | 'EPA_passing_overall', plays: 'rushes' | 'passes']> = {
    run: ['EPA_rushing_overall', 'rushes'], pass: ['EPA_passing_overall', 'passes'],
};

type Side = 'home' | 'away';
type SideNumber = 'pregame_elo' | 'talent' | 'points';
export type BattleGameRow = {
    game_id: number | string; week: number | null; season_type: string; start_date: string; neutral_site: boolean | null;
    home_team_id: number | string; home_team: string; away_team_id: number | string; away_team: string;
} & Record<`${Side}_${SideNumber}`, number | null>;
/** cfb.matchup_line also carries betting lines, weather and pregame EPA. None is read: that EPA changed scale in 2026, so it comes from the game log. */
export const BATTLE_GAME_COLUMNS = [
    'game_id', 'week', 'season_type', 'start_date', 'neutral_site', 'home_team_id', 'home_team', 'away_team_id', 'away_team',
    ...['home', 'away'].flatMap((s) => [`${s}_pregame_elo`, `${s}_talent`, `${s}_points`]),
].join(',');
export interface BattleLogRow {
    game_id: number | string; team_id: number | string; opponent_id: number | string; start_date: string;
    EPA_rushing_overall: number | null; rushes: number | null; EPA_passing_overall: number | null; passes: number | null;
}
export const BATTLE_LOG_COLUMNS = 'game_id,team_id,opponent_id,start_date,EPA_rushing_overall,rushes,EPA_passing_overall,passes';

export interface Battle {
    /** the offense's chance, null when a team has no Elo or talent number */
    chance: number | null;
    /** EPA a play in the game, null before it is played */
    epa: number | null;
    won: boolean | null;
    /** the side given the better chance won; null when either is missing or the chance is even */
    right: boolean | null;
}
export interface BattleTeam { id: number; name: string; points: number | null; battles: Record<BattleUnit, Battle> }
export interface BattleGame { id: number; elo: number; neutral: boolean; state: GameState; away: BattleTeam; home: BattleTeam }
export interface BattleWeek { key: string; label: string; games: BattleGame[] }
export interface BattleRecord { graded: number; right: number; decided: number; brier: number }
export interface UnitBattles { weeks: BattleWeek[]; current: string; record: Record<BattleUnit, BattleRecord | null> }

/** EPA a play for one side of the ball; `games` is this season's count so far. */
export interface UnitForm { games: number; off: Record<BattleUnit, number>; def: Record<BattleUnit, number> }
const TOTALS = () => ({ run: [0, 0], pass: [0, 0] }) as Record<BattleUnit, [epa: number, plays: number]>;
interface Tally { games: number; off: ReturnType<typeof TOTALS>; def: ReturnType<typeof TOTALS> }
const tally = (): Tally => ({ games: 0, off: TOTALS(), def: TOTALS() });
/** Adds one team's game to its own offense and to the other team's defense; each team has a row, so the pair covers both. */
function count(into: Map<number, Tally>, r: BattleLogRow) {
    const us = Number(r.team_id), them = Number(r.opponent_id);
    for (const t of [us, them]) if (!into.has(t)) into.set(t, tally());
    into.get(us)!.games += 1;
    for (const unit of BATTLE_UNITS) {
        const [total, plays] = PLAYED[unit];
        for (const side of [into.get(us)!.off, into.get(them)!.def]) { side[unit][0] += r[total] ?? 0; side[unit][1] += r[plays] ?? 0; }
    }
}
const rate = ([epa, plays]: [number, number]) => (plays ? epa / plays : 0);
/** This season's EPA a play so far, with last season's counted as `blend_games` games. A team with neither sits at 0, about the average game. */
function form(now: Tally = tally(), last: Tally = tally()): UnitForm {
    const blend = (o: 'off' | 'def', u: BattleUnit) => (now.games * rate(now[o][u]) + MODEL.blend_games * rate(last[o][u])) / (now.games + MODEL.blend_games);
    return { games: now.games, off: { run: blend('off', 'run'), pass: blend('off', 'pass') }, def: { run: blend('def', 'run'), pass: blend('def', 'pass') } };
}

/** One offense's chance, from the form each team brought into the game. */
export function battleChance(g: BattleGameRow, us: Side, unit: BattleUnit, sofar: Record<Side, UnitForm>): number | null {
    const them = us === 'home' ? 'away' : 'home', w = HELD_OUT[unit].weights;
    const elo = [g[`${us}_pregame_elo`], g[`${them}_pregame_elo`]], talent = [g[`${us}_talent`], g[`${them}_talent`]];
    if (elo[0] === null || elo[1] === null || talent[0] === null || talent[1] === null) return null;
    const x = w.intercept
        + w.off * sofar[us].off[unit]
        + w.def * sofar[them].def[unit]
        + (w.elo * (elo[0] - elo[1])) / 100
        + (g.neutral_site ? 0 : us === 'home' ? w.home : -w.home)
        + (w.talent * (talent[0] - talent[1])) / 100;
    return 1 / (1 + Math.exp(-x));
}

const POSTSEASON = 'bowls';
export const weekKey = (g: { season_type: string; week: number | null }): string => (g.season_type === 'regular' ? String(g.week) : POSTSEASON);
export const weekLabel = (key: string): string => (key === POSTSEASON ? 'Bowls and playoff' : `Week ${key}`);
/** A game this many days past its date (UTC: the table has no kickoff time) with no score was canceled or never entered. */
const PENDING_DAYS = 3;
export type GameState = 'next' | 'final' | 'none';
/** A 0-0 score is a game that was not played: football settles ties in overtime. */
export const gameState = (g: { start_date: string; home_points: number | null; away_points: number | null }, now: number): GameState =>
    (g.home_points !== null && g.away_points !== null && g.home_points + g.away_points > 0 ? 'final' : now - Date.parse(g.start_date.slice(0, 10)) < PENDING_DAYS * 864e5 ? 'next' : 'none');

/**
 * Every week's games with their four chances, graded where the game is over. Null when the season has no games yet.
 * `log` and `lastLog` are this season's and last season's team games, FCS opponents included.
 */
export function unitBattles(rows: readonly BattleGameRow[], log: readonly BattleLogRow[], lastLog: readonly BattleLogRow[], now: number = Date.now()): UnitBattles | null {
    const happened = new Map(log.map((r) => [`${Number(r.game_id)}:${Number(r.team_id)}`, r]));
    const last = new Map<number, Tally>(), season = new Map<number, Tally>();
    for (const r of lastLog) count(last, r);
    const day = (r: { start_date: string }) => r.start_date.slice(0, 10);
    const queue = [...log].sort((a, b) => day(a).localeCompare(day(b)));
    let counted = 0;
    const elo = (g: BattleGameRow) => (g.home_pregame_elo ?? 0) + (g.away_pregame_elo ?? 0);
    const weeks = new Map<string, BattleWeek>();
    const sorted = [...rows].sort((a, b) => day(a).localeCompare(day(b)) || Number(a.game_id) - Number(b.game_id));
    for (const g of sorted) {
        const id = Number(g.game_id), final = g.home_points !== null && g.away_points !== null;
        const ids = { home: Number(g.home_team_id), away: Number(g.away_team_id) };
        // only days before this one, so a game never sees itself (the log's day is UTC: a night game can read a day late there, never early)
        while (counted < queue.length && day(queue[counted]) < day(g)) count(season, queue[counted++]);
        const sofar = { home: form(season.get(ids.home), last.get(ids.home)), away: form(season.get(ids.away), last.get(ids.away)) };
        const side = (us: Side): BattleTeam => {
            const did = happened.get(`${id}:${ids[us]}`);
            const battle = (unit: BattleUnit): Battle => {
                const chance = battleChance(g, us, unit, sofar), [total, plays] = PLAYED[unit];
                const epa = final && did?.[total] != null && did[plays] ? did[total]! / did[plays]! : null;
                const won = epa === null ? null : epa > PAR[unit];
                return { chance, epa, won, right: won === null || chance === null || chance === 0.5 ? null : chance > 0.5 === won };
            };
            return { id: ids[us], name: g[`${us}_team`], points: g[`${us}_points`], battles: { run: battle('run'), pass: battle('pass') } };
        };
        const key = weekKey(g);
        if (!weeks.has(key)) weeks.set(key, { key, label: weekLabel(key), games: [] });
        weeks.get(key)!.games.push({
            id, elo: elo(g), neutral: g.neutral_site === true, state: gameState(g, now),
            away: side('away'), home: side('home'),
        });
    }
    if (!weeks.size) return null;
    const list = [...weeks.values()];
    // games still to come, then the finished ones, each from the two best teams down
    const ORDER = { next: 0, final: 1, none: 2 };
    for (const w of list) w.games.sort((a, b) => ORDER[a.state] - ORDER[b.state] || b.elo - a.elo);
    const record = (unit: BattleUnit): BattleRecord | null => {
        const done = list.flatMap((w) => w.games).flatMap((g) => [g.away, g.home]).map((t) => t.battles[unit]).filter((b) => b.won !== null && b.chance !== null);
        const decided = done.filter((b) => b.right !== null);
        return done.length ? { graded: done.length, decided: decided.length, right: decided.filter((b) => b.right).length, brier: done.reduce((n, b) => n + (b.chance! - Number(b.won)) ** 2, 0) / done.length } : null;
    };
    return { weeks: list, current: (list.find((w) => w.games.some((g) => g.state === 'next')) ?? list.at(-1)!).key, record: { run: record('run'), pass: record('pass') } };
}
