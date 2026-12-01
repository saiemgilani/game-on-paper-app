// Game on Paper Plus ('gop-plus'): the pure half. The consumer tier rides on Pro's
// entitlement row, signed cookie and magic-link sign-in (utils/pro.ts); a `plus` row opens
// /plus/** only, and every Pro tier includes it. Storage is resources/plus.ts.
//
//   /plus                                 the subscriber's page (sign-in state, what Plus opens)
//   /plus/export/<league>/<id>/plays.csv  a game page's play-by-play, as the page renders it
//   /plus/export/<league>/<id>/box.csv    its advanced box score, one stat per row
//   /plus/api/teams                       GET / PUT the saved teams ("My teams" on the scoreboard)
//   /plus/fourth-downs                    the searchable fourth-down decision history (CFB)

import type { League } from './league';
import type { ProcessedGame, ProcessedPlay } from '../resources/python';
import type { StoredEntitlement } from './pro';
import { cleanAbbreviation, formatDistance, formatYardline } from './misc';
import { toCsv } from './csv';

/** What the middleware puts on `locals.plus` for a viewer with any live entitlement. */
export interface PlusViewer extends StoredEntitlement { email: string }

export function isPlusPath(path: string): boolean {
    return path === '/plus' || path.startsWith('/plus/');
}

/** Pro's sign-in pages, which Plus shares: 'gop-plus' opens these even while 'pro' is off. */
export function isSharedSignInPath(path: string): boolean {
    return ['/pro/login', '/pro/auth', '/pro/logout'].includes(path.replace(/\/$/, ''));
}

/** Machine endpoints: no entitlement is a bare status, never a redirect to a page. */
export function isPlusApiPath(path: string): boolean {
    return path.startsWith('/plus/api/');
}

/** Downloads: no entitlement goes to the Plus pricing card instead of a bare 403, since a reader clicked it. */
export function isPlusExportPath(path: string): boolean {
    return path.startsWith('/plus/export/');
}

/** The leagues whose game pages export (the football game page; basketball's pages are another component tree). */
export const PLUS_EXPORT_LEAGUES = ['cfb', 'nfl'] as const satisfies readonly League[];
export const PLUS_EXPORT_FILES = ['plays.csv', 'box.csv'] as const;
export type PlusExportFile = typeof PLUS_EXPORT_FILES[number];

export function isExportLeague(v: unknown): v is typeof PLUS_EXPORT_LEAGUES[number] {
    return typeof v === 'string' && (PLUS_EXPORT_LEAGUES as readonly string[]).includes(v);
}

export function isExportFile(v: unknown): v is PlusExportFile {
    return typeof v === 'string' && (PLUS_EXPORT_FILES as readonly string[]).includes(v);
}

/** A game id as the game page takes it: ESPN's numeric id. */
export const isGameId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);

/** The export's link from a game page. */
export function plusExportHref(league: League, gameId: string | number, file: PlusExportFile): string {
    return `/plus/export/${league}/${gameId}/${file}`;
}

export interface PlusPlan { price: string | null; href: string | null }

/**
 * Plus's two plans from env: a price (`PLUS_PRICE_MONTHLY`, `PLUS_PRICE_ANNUAL`, the text the card shows, e.g. "$4/mo")
 * and a Stripe Payment Link (`PLUS_LINK_MONTHLY`, `PLUS_LINK_ANNUAL`, https only). A plan sells only when it has both:
 * `href` is null unless the price is set too, so the card never shows "Price to come" beside a live Subscribe button.
 */
export function plusPlans(get: (name: string) => string | undefined): { monthly: PlusPlan; annual: PlusPlan } {
    const plan = (term: 'MONTHLY' | 'ANNUAL'): PlusPlan => {
        const price = (get(`PLUS_PRICE_${term}`) ?? '').trim().slice(0, 40) || null;
        const link = get(`PLUS_LINK_${term}`);
        return { price, href: price && link && link.startsWith('https://') ? link : null };
    };
    return { monthly: plan('MONTHLY'), annual: plan('ANNUAL') };
}

// ---- saved teams ----

export const SAVED_TEAM_LEAGUES = ['cfb', 'nfl'] as const;
export type SavedTeamLeague = typeof SAVED_TEAM_LEAGUES[number];
export type SavedTeams = Record<SavedTeamLeague, string[]>;
/** Per league; a scoreboard filter, not a roster. */
export const SAVED_TEAMS_MAX = 40;

/** Any input to a clean `{cfb, nfl}` of distinct ESPN team ids, capped; anything else is dropped. */
export function parseSavedTeams(raw: unknown): SavedTeams {
    const src = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const out = {} as SavedTeams;
    for (const lg of SAVED_TEAM_LEAGUES) {
        const ids = (Array.isArray(src[lg]) ? src[lg] as unknown[] : [])
            .map((v) => String(v ?? '').trim())
            .filter((v) => /^\d{1,8}$/.test(v));
        out[lg] = [...new Set(ids)].slice(0, SAVED_TEAMS_MAX);
    }
    return out;
}

/** The stored lists plus the leagues ever saved: an empty list in `set` is a cleared list, not a missing one. */
export interface SavedState { teams: SavedTeams; set: SavedTeamLeague[] }

export function parseSavedState(raw: unknown): SavedState {
    const src = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const set = (Array.isArray(src.set) ? src.set : []).filter((l): l is SavedTeamLeague => (SAVED_TEAM_LEAGUES as readonly unknown[]).includes(l));
    return { teams: parseSavedTeams(raw), set: [...new Set(set)] };
}

/** The leagues present in `patch` (each cleaned) over `current`; the rest keep their lists. */
export function mergeSavedTeams(current: SavedState, patch: unknown): SavedState {
    const src = patch && typeof patch === 'object' ? patch as Record<string, unknown> : {};
    const cleaned = parseSavedTeams(src);
    const teams = { ...current.teams };
    const set = new Set(current.set);
    for (const lg of SAVED_TEAM_LEAGUES) {
        if (!Object.hasOwn(src, lg)) continue;
        teams[lg] = cleaned[lg];
        set.add(lg);
    }
    return { teams, set: SAVED_TEAM_LEAGUES.filter((l) => set.has(l)) };
}

/** Where a sign-in lands: /plus for a Plus-only row, and for anyone while 'pro' is off (its pages are the 404). */
export function signInLanding(tier: string | undefined, proOn: boolean, plusOn: boolean): '/pro' | '/plus' {
    if (!plusOn) return '/pro';
    return tier === 'plus' || !proOn ? '/plus' : '/pro';
}

// ---- CSV exports ----

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v: unknown, places: number): number | null => {
    const n = num(v);
    return n === null ? null : Math.round(n * 10 ** places) / 10 ** places;
};

/** The clock the plays table shows: Q1 12:34, OT, 2OT. */
export function playClock(play: Pick<ProcessedPlay, 'period' | 'clock'>): string {
    if (play.period > 5) return `${play.period - 4}OT`;
    if (play.period === 5) return 'OT';
    return `Q${play.period} ${play.clock?.displayValue ?? ''}`.trim();
}

export const PLAYS_CSV_COLUMNS = [
    'game_id', 'play_number', 'period', 'clock', 'offense_id', 'offense', 'defense_id', 'defense',
    'down', 'distance', 'yards_to_endzone', 'situation', 'play_type', 'description', 'away_score', 'home_score',
    'scoring_play', 'ep_before', 'ep_after', 'epa', 'offense_wp_before', 'offense_wp_after', 'wpa',
    'fourth_down_recommendation', 'go_wp', 'fg_wp', 'punt_wp',
] as const;

/**
 * The game page's play-by-play as CSV: one row per play the plays table lists, in its order, with the
 * columns it shows (time, offense, the down-and-distance and description, EPA, WP, WPA) and the expanded
 * row's EP before/after and fourth-down bot inputs. `gameId` is the route's (the processed payload names it `gameId`). Win probabilities are 0-1 for the offense, as the
 * table's WP% column is.
 */
export function playsCsv(game: Pick<ProcessedGame, 'plays'>, gameId: string): string {
    const rows = (game.plays ?? []).map((p: any) => {
        const home = { id: p.homeTeamId, location: p.homeTeamName, abbreviation: p.homeTeamAbbrev };
        const away = { id: p.awayTeamId, location: p.awayTeamName, abbreviation: p.awayTeamAbbrev };
        const offHome = String(p.start?.pos_team?.id) === String(home.id);
        const off = offHome ? home : away;
        const def = offHome ? away : home;
        const offAbbr = cleanAbbreviation(off);
        const defAbbr = cleanAbbreviation(def);
        const typeText = p.type?.text ?? '';
        const situation = p.penalty_assessed_on_kickoff === true
            ? 'Assessed on Kickoff'
            : `${formatDistance(p.period, p.start?.down, typeText, p.start?.distance, p.start?.yardsToEndzone)} at ${formatYardline(p.start?.yardsToEndzone, offAbbr, defAbbr, typeText)}`;
        return [
            gameId, p.game_play_number, p.period, playClock(p), off.id, offAbbr, def.id, defAbbr,
            p.start?.down, p.start?.distance, p.start?.yardsToEndzone, situation, typeText, p.text, p.awayScore, p.homeScore,
            p.scoringPlay === true, round(p.expectedPoints?.before, 3), round(p.expectedPoints?.after, 3), round(p.expectedPoints?.added, 3),
            round(p.winProbability?.before, 4), round(p.winProbability?.after, 4), round(p.winProbability?.added, 4),
            p.start?.down == 4 ? (p.fourth_down_recommendation ?? null) : null,
            p.start?.down == 4 ? round(p.go_wp, 4) : null, p.start?.down == 4 ? round(p.fg_wp, 4) : null, p.start?.down == 4 ? round(p.punt_wp, 4) : null,
        ];
    });
    return toCsv([[...PLAYS_CSV_COLUMNS], ...rows]);
}

export const BOX_CSV_COLUMNS = ['game_id', 'section', 'team_id', 'team', 'player', 'stat', 'value'] as const;
/** The fields that say who a box row is about; every other scalar field is a stat. */
const BOX_TEAM_KEYS = ['pos_team', 'def_pos_team', 'team_id'];
const BOX_PLAYER_KEYS = ['athlete_name', 'passer_player_name', 'rusher_player_name', 'receiver_player_name', 'player_name', 'player'];

/**
 * The advanced box score (`advBoxScore`, the full-game box the page's Team Stats and player tables
 * render) as tidy CSV: one row per section, team, player and stat. Sections keep the processor's names
 * (team, pass, rush, receiver, defensive, turnover, situational, drives, ...), so a section added upstream
 * exports without a change here. Text stats are exported too; nested objects are not.
 */
export function boxCsv(game: Pick<ProcessedGame, 'advBoxScore' | 'header'>, gameId: string): string {
    const teams = new Map<string, string>();
    for (const c of game.header?.competitions?.[0]?.competitors ?? []) {
        if (c?.team?.id != null) teams.set(String(c.team.id), cleanAbbreviation(c.team));
    }
    const rows: unknown[][] = [];
    const box = (game.advBoxScore ?? {}) as unknown as Record<string, unknown>;
    for (const section of Object.keys(box).sort()) {
        const recs = box[section];
        if (!Array.isArray(recs)) continue;
        for (const rec of recs) {
            if (!rec || typeof rec !== 'object') continue;
            const r = rec as Record<string, unknown>;
            const teamKey = BOX_TEAM_KEYS.find((k) => r[k] != null);
            const teamId = teamKey ? String(r[teamKey]) : null;
            const playerKey = BOX_PLAYER_KEYS.find((k) => typeof r[k] === 'string' && r[k] !== '');
            const player = playerKey ? r[playerKey] : null;
            for (const [stat, value] of Object.entries(r)) {
                if (BOX_TEAM_KEYS.includes(stat) || BOX_PLAYER_KEYS.includes(stat)) continue;
                if (value !== null && typeof value === 'object') continue;
                const v = typeof value === 'number' ? round(value, 4) : value;
                rows.push([gameId, section, teamId, teamId ? teams.get(teamId) ?? null : null, player, stat, v]);
            }
        }
    }
    return toCsv([[...BOX_CSV_COLUMNS], ...rows]);
}

/** `gop-<league>-<id>-plays.csv`: what the browser saves the file as. */
export function exportFilename(league: League, gameId: string, file: PlusExportFile): string {
    return `gop-${league}-${gameId}-${file}`;
}
