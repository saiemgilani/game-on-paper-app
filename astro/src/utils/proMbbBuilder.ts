/**
 * Game on Paper Pro, the men's roster builder and transfer fit ('pro-mbb', ACC-2026-0466): the shapes of gop-pro's
 * `pro/mbb/builder/` files (docs/contract.md "Roster builder"), its forecast for any roster, and what the pages make of
 * it. A roster is in the page's link (?add= and ?drop=) and worked out on the server, so the model's inputs stay there.
 * Paid only: no number from these files goes on a free page, in a teaser or in this repository.
 */
import { sortNullsLast } from './pro';
import { mbbSeasonLabel } from './proMbb';

/** The forecast on seasons it had not seen, and on the players who changed schools before them. */
export interface BuilderAccuracy {
    first: number; last: number; seasons: number; seasons_better: number; teams: number
    mae: number; mae_mean_reversion: number
    /** half the width that held 80% of teams */
    range80: number
    movers: number; movers_min_mae: number; movers_min_mae_same: number; movers_bpm_mae: number; movers_bpm_mae_same: number
}
export interface BuilderModel {
    share: { mv: number; s0mv: number; rk: number; ret: number }
    bpm: { mv: number; prior: number; lvl: number }
    new: [number, number]; team: [number, number, number, number]
    max_share: number; min_share: number; min_new: number
}
export interface BuilderTeam { id: string; team: string; conference: string | null; em: number }
export interface BuilderPlayer {
    id: string; name: string; pos: string | null; class: string | null; from_id: string
    /** seasons since the first, this one included */
    seasons: number
    min: number; bpm: number | null
    s0: number; depth: number; sf: number; bf: number; from_em: number
}
export interface BuilderIndex { schema: number; season: number; from_season: number; status: 'final' | 'in_progress'; rendered: string; model: string }
/** the file as published: players are arrays, in `player_cols` order */
export interface BuilderFile extends Omit<BuilderIndex, 'model'> {
    accuracy: BuilderAccuracy; limits: string[]; model: BuilderModel
    teams: BuilderTeam[]; player_cols: string[]; players: unknown[][]
}
export interface BuilderDoc extends Omit<BuilderFile, 'players' | 'player_cols'> { players: BuilderPlayer[]; byTeam: Map<string, BuilderPlayer[]> }

export function readBuilder(file: BuilderFile | null): BuilderDoc | null {
    if (!file) return null;
    const { players: rows, player_cols, ...rest } = file;
    const players = rows.map((r) => Object.fromEntries(player_cols.map((c, i) => [c, r[i]])) as unknown as BuilderPlayer);
    return { ...rest, players, byTeam: Map.groupBy(players, (p) => p.from_id) };
}

export interface ProjectedPlayer { id: string; share: number; bpm: number }
export interface Projection { em: number; new_share: number; new_bpm: number; players: ProjectedPlayer[] }

const sum = <T>(rows: readonly T[], val: (row: T) => number): number => rows.reduce((total, row) => total + val(row), 0);

/**
 * One roster's forecast. A copy of gop-pro's mbb/strength.py `project`, which is the reference: the two are tested on the
 * same rosters (fixtures/pro/mbb/builder/golden-cases.json). A share is of one spot's minutes; five spots make a team.
 */
export function project(prior: number, teamId: string, roster: readonly BuilderPlayer[], model: BuilderModel): Projection {
    const { share: cs, bpm: cb } = model;
    const back = sum(roster, (p) => p.s0);
    const players = roster.toSorted((a, b) => b.depth - a.depth).map((p, i) => {
        const moved = p.from_id === teamId ? 0 : 1;
        const raw = p.sf + moved * (cs.mv + cs.s0mv * p.s0) + cs.rk * (i + 1) + cs.ret * back;
        return {
            id: p.id,
            share: Math.min(Math.max(raw, model.min_share), model.max_share),
            bpm: p.bf + moved * (cb.mv + cb.lvl * (p.from_em - prior)) + cb.prior * prior,
        };
    });
    const total = sum(players, (p) => p.share);
    const room = 5 - model.min_new;
    if (total > room) for (const p of players) p.share *= room / total;
    const new_share = 5 - sum(players, (p) => p.share);
    const new_bpm = model.new[0] + model.new[1] * prior;
    const strength = sum(players, (p) => p.share * p.bpm) + new_share * new_bpm;
    const [a, bPrior, bStrength, bNew] = model.team;
    return { em: prior + a + bPrior * prior + bStrength * strength + bNew * new_share, new_share, new_bpm, players };
}

/** A share of one spot, as minutes a game. */
export const shareMinutes = (share: number): number => share * 40;

/** Eligibility isn't in the data: a senior, or a first season four or more ago, starts off the roster (gop-pro's rule). */
export const mayBeDone = (p: BuilderPlayer): boolean => p.class === 'Senior' || p.seasons >= 4;
export const defaultRoster = (doc: BuilderDoc, teamId: string): BuilderPlayer[] => (doc.byTeam.get(teamId) ?? []).filter((p) => !mayBeDone(p));

/** What a link changes about the default roster: players added (or kept, from the leaving list) and players taken off. */
export interface RosterMoves { add: string[]; drop: string[] }
export const MAX_ADDED = 15;
const idList = (raw: string | null): string[] => [...new Set((raw ?? '').split(',').filter((id) => /^\d{1,12}$/.test(id)))];

export interface BuiltRoster { moves: RosterMoves; roster: BuilderPlayer[]; leaving: BuilderPlayer[]; edited: boolean }
/** The roster a link asks for. An id the file doesn't hold, or a move that changes nothing, is ignored and leaves the next link. */
export function buildRoster(params: URLSearchParams, doc: BuilderDoc, teamId: string): BuiltRoster {
    const mine = doc.byTeam.get(teamId) ?? [];
    const start = new Set(defaultRoster(doc, teamId).map((p) => p.id));
    const drop = idList(params.get('drop')).filter((id) => start.has(id));
    const asked = new Set(idList(params.get('add')).filter((id) => !start.has(id)));
    const added = doc.players.filter((p) => asked.has(p.id)).slice(0, MAX_ADDED);
    const gone = new Set(drop);
    const roster = [...mine.filter((p) => start.has(p.id) && !gone.has(p.id)), ...added];
    const on = new Set(roster.map((p) => p.id));
    return { moves: { add: added.map((p) => p.id), drop }, roster, leaving: mine.filter((p) => !on.has(p.id)), edited: added.length + drop.length > 0 };
}

export function builderHref(teamId: string, moves: RosterMoves = { add: [], drop: [] }, hash = ''): string {
    // commas are legal in a query string, and a shared link reads better with them
    const query = (['add', 'drop'] as const).filter((k) => moves[k].length > 0).map((k) => `${k}=${moves[k].join(',')}`).join('&');
    return `/pro/mbb/builder/${teamId}${query && `?${query}`}${hash && `#${hash}`}`;
}
/** The moves after one player joins or leaves the roster shown. */
export function withPlayer(moves: RosterMoves, id: string): RosterMoves {
    return moves.drop.includes(id) ? { ...moves, drop: moves.drop.filter((d) => d !== id) } : { ...moves, add: [...moves.add, id] };
}
export function withoutPlayer(moves: RosterMoves, id: string): RosterMoves {
    return moves.add.includes(id) ? { ...moves, add: moves.add.filter((a) => a !== id) } : { ...moves, drop: [...moves.drop, id] };
}

export interface OutlookRow extends BuilderTeam { rank: number; next: number; next_rank: number; change: number; back: number; leaving: number; open: number }
/** Every team's next season on its default roster, best forecast first. */
export function outlook(doc: BuilderDoc): OutlookRow[] {
    const now = doc.teams.toSorted((a, b) => b.em - a.em);
    return now.map((t, i) => {
        const roster = defaultRoster(doc, t.id);
        const p = project(t.em, t.id, roster, doc.model);
        return { ...t, rank: i + 1, next: p.em, next_rank: 0, change: p.em - t.em, back: roster.length, leaving: (doc.byTeam.get(t.id)?.length ?? 0) - roster.length, open: shareMinutes(p.new_share) };
    }).sort((a, b) => b.next - a.next).map((t, i) => ({ ...t, next_rank: i + 1 }));
}
/** Where a team with this forecast would stand if every other team kept its default roster. */
export const rankAmong = (rows: OutlookRow[], teamId: string, em: number): number => 1 + rows.filter((t) => t.id !== teamId && t.next > em).length;

export const OUTLOOK_SORTS = ['team', 'em', 'next', 'change', 'back', 'open'] as const;
export type OutlookSort = typeof OUTLOOK_SORTS[number];
export function outlookRows(rows: OutlookRow[], { q = '', conference = '', sort = 'next' as OutlookSort } = {}): OutlookRow[] {
    const needle = q.toLowerCase();
    return sortNullsLast(rows.filter((t) => t.team.toLowerCase().includes(needle) && (!conference || t.conference === conference)), (t) => t[sort], sort === 'team');
}

export const POSITIONS = { G: 'Guard', F: 'Forward', C: 'Center' } as const;
export type Position = keyof typeof POSITIONS;
/** ESPN's PG and SG are guards, its SF and PF forwards. */
export function positionOf(p: BuilderPlayer): Position | null {
    const last = p.pos?.at(-1);
    return last === 'G' || last === 'F' || last === 'C' ? last : null;
}

export const LIST_LENGTH = 25;
const matches = (p: BuilderPlayer, q: string, pos: string) => p.name.toLowerCase().includes(q.toLowerCase()) && (!pos || positionOf(p) === pos);

/** Players to add, by what each does for this roster. Nobody's portal status is in the file: these are all of Division I. */
export function candidates(doc: BuilderDoc, team: BuilderTeam, roster: BuilderPlayer[], { q = '', pos = '' } = {}) {
    const on = new Set(roster.map((p) => p.id));
    const without = project(team.em, team.id, roster, doc.model).em;
    // a player who may be out of eligibility is offered when asked for by name, never as a suggestion
    return doc.players.filter((p) => !on.has(p.id) && p.from_id !== team.id && matches(p, q, pos) && (q !== '' || !mayBeDone(p)))
        .map((player) => {
            const p = project(team.em, team.id, [...roster, player], doc.model);
            return { player, gain: p.em - without, minutes: shareMinutes(p.players.find((x) => x.id === player.id)!.share) };
        })
        .sort((a, b) => b.gain - a.gain).slice(0, LIST_LENGTH);
}

/** Players for the fit page's search: by name, or this season's best box plus-minus among those likely to have a season left. */
export function searchPlayers(doc: BuilderDoc, { q = '', pos = '' } = {}): BuilderPlayer[] {
    return sortNullsLast(doc.players.filter((p) => matches(p, q, pos) && (q !== '' || (p.min >= 200 && !mayBeDone(p)))), (p) => p.bpm, false).slice(0, LIST_LENGTH);
}

export interface FitRow extends BuilderTeam {
    rank: number; own: boolean
    /** the team's forecast margin with the player, minus the same roster without */
    gain: number
    minutes: number; bpm: number
    /** minutes a game nobody returning is forecast to play, before the player joins */
    open: number
    /** returning players at the same position; null when the player's isn't known */
    same: number | null
}
export const FIT_SORTS = ['gain', 'minutes', 'em', 'open'] as const;
export type FitSort = typeof FIT_SORTS[number];

/** One player against every team's default roster, the player's own school (staying) included. */
export function fitRows(doc: BuilderDoc, player: BuilderPlayer, sort: FitSort = 'gain'): FitRow[] {
    const pos = positionOf(player);
    return doc.teams.map((t) => {
        const roster = defaultRoster(doc, t.id).filter((p) => p.id !== player.id);
        const without = project(t.em, t.id, roster, doc.model);
        const joined = project(t.em, t.id, [...roster, player], doc.model);
        const joiner = joined.players.find((p) => p.id === player.id)!;
        return {
            ...t, rank: 0, own: t.id === player.from_id, gain: joined.em - without.em, minutes: shareMinutes(joiner.share), bpm: joiner.bpm,
            open: shareMinutes(without.new_share), same: pos && roster.filter((p) => positionOf(p) === pos).length,
        };
    }).sort((a, b) => b[sort] - a[sort]).map((t, i) => ({ ...t, rank: i + 1 }));
}

/** How far to trust a team forecast, in words. */
export function builderTrust(a: BuilderAccuracy): string {
    const span = `Tested on ${a.seasons} seasons it had not seen (${mbbSeasonLabel(a.first)} to ${mbbSeasonLabel(a.last)})`;
    const range = `Eight teams in ten finished within ${a.range80} points of their forecast.`;
    if (a.mae >= a.mae_mean_reversion) return `${span}, the forecast did no better than assuming every team drifts back to the average. ${range}`;
    return `${span}, the forecast missed by ${a.mae} points on average, against ${a.mae_mean_reversion} for assuming every team drifts back to the average, and it was better in ${a.seasons_better} of them. ${range}`;
}
/** The same for the players who moved. */
export const moverTrust = (a: BuilderAccuracy): string =>
    `For players who changed schools, it missed their minutes by ${a.movers_min_mae} a game and their box plus-minus by ${a.movers_bpm_mae}. Repeating the season before missed by ${a.movers_min_mae_same} and ${a.movers_bpm_mae_same}.`;
/** Why a player's forecast changes with the school. */
export const PLUS_MINUS = 'Box plus-minus includes a share of the team\'s margin, so it reads higher on a stronger team.';
export const EARLY = 'This season is still being played, so these forecasts are early: they were tested on full seasons and will move as games are played.';
