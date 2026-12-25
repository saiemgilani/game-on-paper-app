// ACC-2026-0531, behind 'bball-shot-views': the one set of shot controls the player, team and lineup charts share. A view
// (squares, hexes, zones, density, makes and misses), a bin size, what the shots are set against, and two filters: the
// opponent's rank and garbage time. The state lives in the URL (`?shot_*=`, the game page's own names beside it). Pure: the
// server renders the asked view first, the island redraws it, and the lineup form builds the same chart on the server.
import type { Court } from '../basketball/config';
import type { GameShot } from './charts/gameShotChart';
import type { HexShotChartData } from './charts/hexShotChart';
import { FULL_SEASON, LEAGUE, type Baseline } from './charts/theme';
import { buildDashboard, HEX_RADIUS, leagueContext, SQUARE_SIDE, type DashboardData, type LeagueContext } from './dashboard';
import { binsVsLeague, hexbinShots, leagueHexes, LEAGUE_PRIOR_ATTEMPTS, makesOf, squarebinShots, type LeagueHex } from './data/aggregate';
import { COURT } from './data/court';
import { placeholderSplit, type PlaceholderLocation } from './data/placeholder';
import type { ShotLite } from './data/shots';
import type { TeamOpponentRow, TeamRanksRow } from '../resources/shotViews';

export const SHOT_VIEWS = { squares: 'Squares', hexes: 'Hexes', zones: 'Zones', density: 'Density', shots: 'Makes and misses' } as const;
export type ShotView = keyof typeof SHOT_VIEWS;

/** Square side, hex circumradius (about the square's area) and the density's blur, in tenths of a foot. Small is the charts' own size. */
export const BIN_SIZES = {
    small: { label: 'Small bins', side: SQUARE_SIDE, radius: HEX_RADIUS, blur: 12 },
    medium: { label: 'Medium bins', side: 40, radius: 25, blur: 20 },
    large: { label: 'Large bins', side: 60, radius: 37, blur: 30 },
} as const;
export type BinSize = keyof typeof BIN_SIZES;

/** league: the league's rate from the same spot; season: the subject's own, over every shot before the filters. */
export const COMPARISONS = { league: 'Against the league', season: 'Against the full season' } as const;
export type Comparison = keyof typeof COMPARISONS;
export const baselineOf = (vs: Comparison): Baseline => (vs === 'season' ? FULL_SEASON : LEAGUE);

/** A shot with the producer's garbage-time flag; absent, not in garbage time. */
export type ViewShot = ShotLite & { garbage?: true };

export interface ShotViewState { view: ShotView; size: BinSize; vs: Comparison; /** '<board>-<from>-<to>', '' every opponent */ opp: string; garbage: '' | 'out' | 'only' }
export const DEFAULT_VIEW: ShotViewState = { view: 'squares', size: 'small', vs: 'league', opp: '', garbage: '' };

/** The producer's three adjusted-rating ranks (`team_strength`, 1 is best), in the order `OpponentRanks` holds them. */
export const RANK_BOARDS = { net: 'Overall', off: 'Offense', def: 'Defense' } as const;
export type RankBoard = keyof typeof RANK_BOARDS;
const BOARDS = Object.keys(RANK_BOARDS) as RankBoard[];
/** Each opponent's [net, off, def] rank by team id, and each game's opponent. A side the producer does not rank is absent. */
export interface OpponentRanks { byGame: Record<string, string>; byTeam: Record<string, (number | null)[]>; teams: number }

/** The ranks of the opponents met, and how many teams the season ranks; null when it ranks none of them. */
export function opponentRanks(rows: TeamRanksRow[], games: TeamOpponentRow[]): OpponentRanks | null {
    const byGame: Record<string, string> = {};
    for (const g of games) if (g.opponent_id != null) byGame[String(g.game_id)] = String(g.opponent_id);
    const met = new Set(Object.values(byGame));
    const rank = (v: number | null) => (v == null ? null : Number(v));
    const ranked = rows.filter((r) => r.adj_net_rtg_rank != null);
    const byTeam = Object.fromEntries(ranked.filter((r) => met.has(String(r.team_id)))
        .map((r) => [String(r.team_id), [rank(r.adj_net_rtg_rank), rank(r.adj_off_rtg_rank), rank(r.adj_def_rtg_rank)]]));
    return Object.keys(byTeam).length > 0 ? { byGame, byTeam, teams: ranked.length } : null;
}

/** One garbage-time possession: its game, period and the seconds left as it starts and ends. */
export interface GarbageWindow { game_id: string; period: number; start_seconds_remaining: number; end_seconds_remaining: number }

/** The stats feed's shot clock text, 'PT04M32.00S', in seconds left in the period; null when it is not one. */
export function isoClockSeconds(clock: string | null | undefined): number | null {
    const m = /^PT(\d+)M(\d+(?:\.\d+)?)S$/.exec(clock ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Whether a shot at this clock fell in one of the possessions, both ends counted: a possession ends at the second of its last shot. */
export function garbageMatcher(windows: GarbageWindow[]): (gameId: string, period: number, secs: number | null) => boolean {
    const at = new Map<string, GarbageWindow[]>();
    for (const w of windows) {
        const k = `${w.game_id}|${w.period}`;
        const list = at.get(k);
        if (list) list.push(w); else at.set(k, [w]);
    }
    return (gameId, period, secs) => secs !== null && (at.get(`${gameId}|${period}`) ?? []).some((w) => Number(w.start_seconds_remaining) >= secs && secs >= Number(w.end_seconds_remaining));
}

/** The game page's: single shots first, no opponents to rank. */
export const GAME_VIEW: ShotViewState = { ...DEFAULT_VIEW, view: 'shots', size: 'medium' };

/** What the page can filter on. No ranks (`null`) or no garbage flag, and that menu is not drawn. */
export interface ShotViewSetup { opponents: OpponentRanks | null; garbage: boolean; start: ShotViewState }

/** The bands a league's size gives: thirds of the NBA's 30, fives of the WNBA's 15, the usual cuts of Division I. */
export function rankBands(teams: number): [from: number, to: number][] {
    if (teams > 40) return [[1, 25], [1, 50], [1, 100], [101, 200], [201, teams]];
    const step = teams > 20 ? 10 : 5;
    return [[1, step], [step + 1, 2 * step], [2 * step + 1, teams]].filter(([a, b]) => a <= b) as [number, number][];
}
export interface RankOption { value: string; label: string }
export const rankOptions = (teams: number): { board: string; options: RankOption[] }[] =>
    BOARDS.map((b) => ({ board: RANK_BOARDS[b], options: rankBands(teams).map(([from, to]) => ({ value: `${b}-${from}-${to}`, label: `${RANK_BOARDS[b]}: ${from === 1 ? `top ${to}` : `${from} to ${to}`}` })) }));

export const SHOT_PARAM: Record<keyof ShotViewState, string> = { view: 'shot_view', size: 'shot_size', vs: 'shot_vs', opp: 'shot_opp', garbage: 'shot_garbage' };
export const SHOT_VIEW_PARAMS = Object.values(SHOT_PARAM);

/** The URL's state; a value the page does not offer (an unknown view, a filter with no data behind it) is the default. */
export function parseShotView(q: URLSearchParams, setup: { opponents: Pick<OpponentRanks, 'teams'> | null; garbage: boolean; views?: ShotView[] }, base: ShotViewState = DEFAULT_VIEW): ShotViewState {
    const pick = <K extends keyof ShotViewState>(k: K, allowed: readonly string[]): ShotViewState[K] => {
        const v = q.get(SHOT_PARAM[k]);
        return (v !== null && allowed.includes(v) ? v : base[k]) as ShotViewState[K];
    };
    return {
        view: pick('view', setup.views ?? Object.keys(SHOT_VIEWS)), size: pick('size', Object.keys(BIN_SIZES)), vs: pick('vs', Object.keys(COMPARISONS)),
        opp: pick('opp', setup.opponents ? rankOptions(setup.opponents.teams).flatMap((b) => b.options.map((o) => o.value)) : []),
        garbage: pick('garbage', setup.garbage ? ['out', 'only'] : []),
    };
}

/** The URL with this state's params (the defaults left out) and every other param kept. */
export function withShotView(url: URL, s: ShotViewState, base: ShotViewState = DEFAULT_VIEW): URL {
    const u = new URL(url);
    for (const p of SHOT_VIEW_PARAMS) u.searchParams.delete(p);
    for (const k of Object.keys(SHOT_PARAM) as (keyof ShotViewState)[]) if (s[k] !== base[k]) u.searchParams.set(SHOT_PARAM[k], s[k]);
    return u;
}

export const isShotFiltered = (s: ShotViewState): boolean => s.opp !== '' || s.garbage !== '';
const isBinned = (v: ShotView): v is 'squares' | 'hexes' => v === 'squares' || v === 'hexes';
/** A bin size means nothing to the zones or to single shots. */
export const hasSize = (v: ShotView): boolean => isBinned(v) || v === 'density';

/** Whether a shot passes both filters. `opponent` is the other team's id; one the producer does not rank passes no rank filter. */
export function shotFilter(s: Pick<ShotViewState, 'opp' | 'garbage'>, ranks: Pick<OpponentRanks, 'byTeam'> | null): (shot: { garbage?: true }, opponent: string | undefined) => boolean {
    const m = /^(net|off|def)-(\d+)-(\d+)$/.exec(s.opp);
    const board = m ? BOARDS.indexOf(m[1] as RankBoard) : -1;
    return (shot, opponent) => {
        if (s.garbage && (shot.garbage === true) !== (s.garbage === 'only')) return false;
        if (!m) return true;
        const rank = opponent === undefined ? null : (ranks?.byTeam[opponent]?.[board] ?? null);
        return rank !== null && rank >= Number(m[2]) && rank <= Number(m[3]);
    };
}

export function filterViewShots<T extends ViewShot>(shots: T[], s: ShotViewState, opponents: OpponentRanks | null): T[] {
    if (!isShotFiltered(s)) return shots;
    const keep = shotFilter(s, opponents);
    return shots.filter((x) => keep(x, opponents?.byGame[x.game_id]));
}

/** The six charts for the kept shots; `hex` holds the chosen bins, `dots` the shots themselves for the two views that draw them. */
export interface ShotViewData extends DashboardData { dots?: GameShot[] }

/** A season shot as the game chart's mark. */
export const dot = (s: ShotLite): GameShot => ({ x: s.x_legacy, y: s.y_legacy, made: s.shot_result === 'Made', value: s.shot_value, label: `${s.shot_result} ${s.shot_value === 3 ? '3' : '2'}, ${s.shot_distance} ft`, period: 0 });

/** What `all` is set against when the comparison is its own full season: the same aggregates the league's context holds. */
export const seasonContext = (all: ShotLite[], court: Court = COURT, placeholder: PlaceholderLocation | null = null): LeagueContext =>
    leagueContext(placeholderSplit(all, placeholder).located, court);

/**
 * buildDashboard for `kept`, with the shot chart in the state's view and bin size. `against` is the league's context, or
 * `seasonContext(all)` with `all` given: the full season's own bins are then exact. The league's small squares are exact when
 * `against` carries them; its larger bins are rebuilt from its 1.5 ft hexes. A bin with fewer than 25 shots behind it takes its
 * zone's rate, as the charts always have.
 */
export function buildShotView(kept: ShotLite[], s: Pick<ShotViewState, 'view' | 'size'>, against: LeagueContext, court: Court = COURT, placeholder: PlaceholderLocation | null = null, all?: ShotLite[]): ShotViewData {
    const base = buildDashboard(kept, against, court, placeholder);
    if (s.view === 'zones') return base;
    const { located } = placeholderSplit(kept, placeholder);
    if (!isBinned(s.view)) return { ...base, dots: located.map(dot) };
    const hexes = s.view === 'hexes';
    const { side, radius } = BIN_SIZES[s.size];
    if (!hexes && side === base.hex.side && !all) return base;
    const cell = hexes ? radius : side;
    const bins = (shots: ShotLite[]) => (hexes ? hexbinShots(shots, cell, court) : squarebinShots(shots, cell, court));
    const theirs = all ? bins(placeholderSplit(all, placeholder).located) : hexes ? leagueHexes(against.hexIndex, cell) : undefined;
    const hex: HexShotChartData = { ...base.hex, squares: binsVsLeague(bins(located), against.hexIndex, cell, LEAGUE_PRIOR_ATTEMPTS, theirs), side: cell, ...(hexes ? { hex: true as const } : {}) };
    return { ...base, hex };
}

/**
 * A team's season of shots for the island: an object per shot is about twenty times the size once Astro serializes it. The
 * shots are grouped by game (`games` and how many each has), five characters a shot: x and y in two each, then one digit of
 * flags (a three, made, garbage time) and of how far `shot_distance` sits from the rounded distance to the hoop (0 or 1 in the
 * leagues' files). A shot that does not fit, a stray coordinate, is listed whole in `odd` by its place in the string.
 */
export interface PackedShots { games: string[]; counts: number[]; shots: string; odd?: [at: number, x: number, y: number, distance: number][] }

const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
/** Coordinates are stored from here up: -1000 to 3095 tenths of a foot, both ways past a court's 940. */
const ORIGIN = 1000;
const two = (v: number) => DIGITS[(v + ORIGIN) >> 6] + DIGITS[(v + ORIGIN) & 63];
const feet = (x: number, y: number) => Math.round(Math.hypot(x, y) / 10);
const fits = (v: number) => Number.isInteger(v) && v >= -ORIGIN && v < 4096 - ORIGIN;

export function packShots(shots: ViewShot[]): PackedShots {
    const games = new Map<string, ViewShot[]>();
    for (const s of shots) {
        const list = games.get(s.game_id);
        if (list) list.push(s); else games.set(s.game_id, [s]);
    }
    const odd: PackedShots['odd'] = [];
    const packed = [...games.values()].flat().map((s, i) => {
        const off = s.shot_distance - feet(s.x_legacy, s.y_legacy) + 1;
        const plain = fits(s.x_legacy) && fits(s.y_legacy) && [0, 1, 2].includes(off);
        if (!plain) odd.push([i, s.x_legacy, s.y_legacy, s.shot_distance]);
        const flags = (s.shot_value === 3 ? 1 : 0) + (s.shot_result === 'Made' ? 2 : 0) + (s.garbage ? 4 : 0);
        return (plain ? two(s.x_legacy) + two(s.y_legacy) : 'AAAA') + DIGITS[flags + 8 * (plain ? off : 0)];
    });
    return { games: [...games.keys()], counts: [...games.values()].map((g) => g.length), shots: packed.join(''), ...(odd.length ? { odd } : {}) };
}

export function unpackShots({ games, counts, shots, odd = [] }: PackedShots): ViewShot[] {
    const strays = new Map(odd.map(([i, ...at]) => [i, at] as const));
    const digit = (at: number) => DIGITS.indexOf(shots[at]);
    const coordinate = (at: number) => digit(at) * 64 + digit(at + 1) - ORIGIN;
    let i = 0;
    return games.flatMap((game_id, g) => Array.from({ length: counts[g] }, () => {
        const at = 5 * i, f = digit(at + 4), stray = strays.get(i);
        i += 1;
        const [x, y] = stray ?? [coordinate(at), coordinate(at + 2)];
        return {
            game_id, x_legacy: x, y_legacy: y, shot_distance: stray ? stray[2] : feet(x, y) + (f >> 3) - 1,
            shot_value: f & 1 ? 3 : 2, shot_result: f & 2 ? 'Made' as const : 'Missed' as const, ...(f & 4 ? { garbage: true as const } : {}),
        };
    }));
}

/** The league's context for the island, its hexes and squares as `i,j,attempts,makes` text: most of the props' size otherwise. */
export type PackedLeague = Omit<LeagueContext, 'hexIndex' | 'squares'> & { squares?: string; hexIndex: Omit<LeagueContext['hexIndex'], 'hexes'> & { hexes: string } };

/** d3-hexbin's lattice at this radius: a cell (i, j) sits at ((i + (j & 1) / 2) * dx, j * dy), as `leagueContextFromRows` rebuilds it. */
const lattice = (radius: number) => ({ dx: radius * 2 * Math.sin(Math.PI / 3), dy: radius * 1.5 });

export function packLeague(league: LeagueContext): PackedLeague {
    const { hexes, radius } = league.hexIndex, { dx, dy } = lattice(radius);
    const cell = (h: (typeof hexes)[number]) => {
        const j = Math.round(h.y / dy);
        return `${Math.round(h.x / dx - (j & 1) / 2)},${j},${h.attempts},${Math.round(makesOf(h))}`;
    };
    const square = (c: LeagueHex) => `${c.x / SQUARE_SIDE},${c.y / SQUARE_SIDE},${c.attempts},${Math.round(makesOf(c))}`;
    const { squares, ...rest } = league;
    return { ...rest, hexIndex: { ...league.hexIndex, hexes: hexes.map(cell).join(';') }, ...(squares ? { squares: squares.map(square).join(';') } : {}) };
}

export function unpackLeague(league: PackedLeague): LeagueContext {
    const { dx, dy } = lattice(league.hexIndex.radius);
    const cell = (text: string) => {
        const [i, j, attempts, makes] = text.split(',').map(Number);
        // `|| 0` folds -0 into 0 so equal hexes share one key
        return { x: (i + (j & 1) / 2) * dx || 0, y: j * dy || 0, attempts, fgPct: attempts > 0 ? makes / attempts : null };
    };
    const square = (text: string) => {
        const [i, j, attempts, makes] = text.split(',').map(Number);
        return { x: i * SQUARE_SIDE || 0, y: j * SQUARE_SIDE || 0, attempts, fgPct: attempts > 0 ? makes / attempts : null };
    };
    const cells = <T>(text: string, read: (cell: string) => T): T[] => (text === '' ? [] : text.split(';').map(read));
    const { squares, ...rest } = league;
    return { ...rest, hexIndex: { ...league.hexIndex, hexes: cells(league.hexIndex.hexes, cell) }, ...(squares ? { squares: cells(squares, square) } : {}) };
}

export const isPackedLeague = (league: LeagueContext | PackedLeague): league is PackedLeague => typeof league.hexIndex.hexes === 'string';
