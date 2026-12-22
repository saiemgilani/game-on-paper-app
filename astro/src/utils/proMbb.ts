/**
 * Game on Paper Pro, men's college basketball ('pro-mbb'): the shapes of gop-pro's `pro/mbb/<season>/` files
 * (docs/contract.md "MBB Portal Board and profiles") and the board's filters and sorts. WAR only: no file carries a
 * dollar figure, and no page prints one (owner, NM-0389). <season> is the portal window's year, which is also the
 * season just played (2027 is the spring 2027 window after 2026-27).
 */
import { isFeatureEnabled } from './features';
import { roundNumber } from './misc';
import { entrantKey, proAllows, sortNullsLast, type ProViewer } from './pro';

/** Every file says which snapshot it was built from and when; the pages print both. */
export interface MbbMeta { season: number; snapshot: string; rendered: string }

export interface MbbEntrant {
    espn_id: number | null; name: string; position: string | null; height: string | null
    from_team: string; from_team_id: number | null
    to_team: string | null; to_team_id: number | null
    entered: string | null; status: string
    stars: number | null; rank: number | null; rank_on3: number | null
    war: number | null; war_lo: number | null; war_hi: number | null; war_pct: number | null; war_tier: string | null
    min: number | null
    bpm: number | null; bpm_pct: number | null; rapm: number | null; rapm_pct: number | null
    /** next season's box BPM if the player moves within D-I; null when withdrawn, under 150 minutes or with no box score row */
    proj_bpm: number | null
    has_profile: boolean
}
/**
 * The key this entrant is saved under, or null. A player saved before ESPN's id was matched keeps the name and school key,
 * so both are looked up, and the one found is the one "Saved" removes.
 */
export function mbbSavedKey(e: Pick<MbbEntrant, 'espn_id' | 'name' | 'from_team'>, saved: Set<string>): string | null {
    return [entrantKey(e), entrantKey({ ...e, espn_id: null })].find((k) => saved.has(k)) ?? null;
}

export interface MbbBoard extends MbbMeta {
    projection: { min_minutes: number; holdout_mae: number }
    entrants: MbbEntrant[]
}

export interface MbbPlayersIndex extends MbbMeta {
    players: { espn_id: number; name: string | null; team: string | null; team_id: number | null; position: string | null; portal: boolean }[]
}

export interface MbbMetric {
    key: string; label: string; value: number; pct: number | null
    lo?: number | null; hi?: number | null; offense?: number | null; defense?: number | null; poss?: number | null
}
export interface MbbProfile extends MbbMeta {
    player: {
        espn_id: number; name: string | null; team: string | null; team_id: number | null; position: string | null
        jersey: string | null; class: string | null; height: string | null; headshot: string | null
    }
    portal: Pick<MbbEntrant, 'status' | 'from_team' | 'from_team_id' | 'to_team' | 'to_team_id' | 'entered' | 'stars' | 'rank' | 'rank_on3'> | null
    minutes: number | null
    tier: string | null
    metrics: MbbMetric[]
    projection: { bpm: number; pre_bpm: number; holdout_mae: number } | null
    history: { season: number; team_id: number | null; min: number | null; war: number | null; war_lo: number | null; war_hi: number | null; war_pct: number | null; bpm: number | null }[]
    notes: { key: string; text: string }[]
    limits: string[]
}

export interface MbbRosterTotals {
    returning_war: number | null; returning_war_seniors: number | null; lost_war: number | null; incoming_war: number | null
    /** returning + incoming */
    net_war: number | null
    returning: number; lost: number; lost_unmatched: number; incoming: number
}
export type MbbRosterTeam = { team_id: number; team: string } & MbbRosterTotals;
export interface MbbRosterIndex extends MbbMeta { teams: MbbRosterTeam[] }
export interface MbbRosterPlayer {
    espn_id: number | null; name: string; position: string | null; class: string | null; min: number | null
    war: number | null; war_lo: number | null; war_hi: number | null; war_pct: number | null
    bpm: number | null; proj_bpm: number | null; has_profile: boolean
    status?: string; to_team?: string | null; to_team_id?: number | null; from_team?: string | null; from_team_id?: number | null
}
export interface MbbRosterReport extends MbbMeta {
    team: { team_id: number; team: string }
    totals: MbbRosterTotals
    returning: MbbRosterPlayer[]; lost: MbbRosterPlayer[]; incoming: MbbRosterPlayer[]
    limits: string[]
}

/**
 * What a `/pro/mbb` page does with this request before it reads anything: '404' while 'pro-mbb' is off, 'pricing' for a
 * viewer whose plan doesn't open `path`. The middleware has already asked both; the page asks again so it is safe alone.
 */
export function mbbPageGate(locals: App.Locals, path: string): '404' | 'pricing' | null {
    if (!isFeatureEnabled('pro-mbb', locals)) return '404';
    return locals.pro && proAllows(locals.pro as ProViewer, path) ? null : 'pricing';
}

export const MBB_BOARD_SORTS = ['rank', 'name', 'position', 'from', 'to', 'status', 'entered', 'stars', 'war', 'bpm', 'rapm', 'proj'] as const;
export type MbbBoardSort = typeof MBB_BOARD_SORTS[number];
export const MBB_STATUSES = ['Entered', 'Committed', 'Withdrawn'] as const;
/** The full window is about 1,900 players, each with a Save button: one page of the board. */
export const MBB_BOARD_PAGE = 100;

export interface MbbBoardFilters { q?: string; pos?: string; status?: string; min?: number }

/** Filters from the query string; anything malformed is dropped, never guessed. */
export function parseMbbFilters(q: URLSearchParams): MbbBoardFilters {
    const out: MbbBoardFilters = {};
    const text = (q.get('q') ?? '').trim().slice(0, 80);
    if (text) out.q = text;
    const pos = (q.get('pos') ?? '').trim().toUpperCase();
    if (/^[A-Z]{1,5}$/.test(pos)) out.pos = pos;
    const status = q.get('status') ?? '';
    if ((MBB_STATUSES as readonly string[]).includes(status)) out.status = status;
    const raw = q.get('min') ?? '';
    const min = Number(raw);
    if (raw.trim() !== '' && min >= 0 && min <= 100) out.min = min;
    return out;
}

export function filterMbbBoard(rows: MbbEntrant[], f: MbbBoardFilters): MbbEntrant[] {
    const needle = f.q?.toLowerCase();
    return rows.filter((e) => (!f.pos || e.position === f.pos)
        && (!f.status || e.status === f.status)
        && (f.min === undefined || (e.war_pct !== null && e.war_pct >= f.min))
        && (!needle || `${e.name} ${e.from_team} ${e.to_team ?? ''}`.toLowerCase().includes(needle)));
}

/** Sorted copy: text and the 247 rank ascending, everything else highest or newest first, a missing value last either way.
 * No sort keeps the file's own order (247 rank, On3 rank, then WAR). */
export function sortMbbBoard(rows: MbbEntrant[], sort: MbbBoardSort | undefined): MbbEntrant[] {
    if (!sort || sort === 'rank') return rows;
    const field = { name: 'name', position: 'position', from: 'from_team', to: 'to_team', status: 'status', entered: 'entered',
        stars: 'stars', war: 'war', bpm: 'bpm', rapm: 'rapm', proj: 'proj_bpm' } as const;
    return sortNullsLast(rows, (e) => e[field[sort]], ['name', 'position', 'from', 'to', 'status'].includes(sort));
}

export const MBB_ROSTER_SORTS = ['team', 'returning_war', 'lost_war', 'incoming_war', 'net_war'] as const;
export type MbbRosterSort = typeof MBB_ROSTER_SORTS[number];

/** `?page=` clamped to the pages there are. */
export function boardPage(raw: string | null, rows: number, size = MBB_BOARD_PAGE): { page: number; pages: number } {
    const pages = Math.max(1, Math.ceil(rows / size));
    const n = /^\d{1,4}$/.test(raw ?? '') ? Number(raw) : 1;
    return { page: Math.min(Math.max(1, n), pages), pages };
}

/** A plain figure: '5.99'; a missing one is a dash. */
export const mbbNum = (v: number | null | undefined, digits = 2): string => (v === null || v === undefined ? '—' : roundNumber(v, digits, digits));
/** A plus-minus figure, signed: '+10.7'. */
export function mbbSigned(v: number | null | undefined, digits = 1): string {
    const s = mbbNum(v, digits);
    return Number(s) > 0 ? `+${s}` : s;
}
/** '3.80 to 5.09', the 80% interval. */
export const mbbRange = (lo: number | null | undefined, hi: number | null | undefined): string =>
    (lo == null || hi == null ? '—' : `${mbbNum(lo)} to ${mbbNum(hi)}`);
/** 2027 as '2026-27'. */
export const mbbSeasonLabel = (season: number): string => `${season - 1}-${String(season % 100).padStart(2, '0')}`;
