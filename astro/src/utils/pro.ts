// Game on Paper Pro: the pure half -- the signed `gop_pro` cookie, the entitlement
// shape, the contract's formatting rules, the portal board's filters and the digest
// text. Storage (KV, R2, email) is resources/pro.ts. The data contract is gop-pro's
// docs/contract.md (schema 1); every rule below that says "match the PDF" is
// templates/profile.typ there.
//
// The cookie proves only that its holder could read mail at an address. What that
// address may see is the KV entitlement, re-read on every request (middleware.ts),
// so revoking access is deleting one key -- no cookie has to be chased down.

import { hmacHex } from './preview';
import { timingSafeEqual } from './adminSession';
import { BBALL_PRO_FLAGS, NFL_PRO_FLAGS } from './features';
import { cleanTextForTeam, formatPercent, roundNumber } from './misc';
import { toCsv } from './csv';
import { ENTITLEMENT_TIERS, entitlementParts, entitlementRow, isProTier, type EntitlementTier, type ProAddon, type ProTier } from './entitlements';

export const PRO_COOKIE = 'gop_pro';
// a cookie's mint time is its expiry minus this (proCookieIssuedS): shortening it makes older cookies look newer
export const PRO_COOKIE_TTL_S = 30 * 24 * 60 * 60;
/** A magic link is good for 15 minutes and one use (resources/pro.ts redeemLoginToken). */
export const PRO_TOKEN_TTL_S = 15 * 60;
/** After a token is spent, the browser that spent it may finish again for this long: a
 * sign-in whose response never arrived. Any other browser is refused at once. */
export const PRO_AUTH_RETRY_S = 5 * 60;
/** The per-browser nonce cookie /pro/auth's GET sets, which ties a spent token to its browser. */
// __Host-: the browser takes it only Secure, host-only and Path=/, so a sibling *.gameonpaper.com
// host can't plant a nonce of its own choosing for this one to reuse
export const PRO_AUTH_NONCE_COOKIE = '__Host-gop_pro_auth';
// The tier and add-on names live in utils/entitlements.ts (no import cycle); re-exported for every reader.
export { ENTITLEMENT_TIERS, isProTier, PLUS_TIER, PRO_ADDONS, PRO_TIERS } from './entitlements';
export type { EntitlementTier, ProAddon, ProTier } from './entitlements';

/** `pro:ent:<canonical email>` (normalizeEmail) in the SESSION KV. `team` is a Program license's school. */
export interface ProEntitlement { tier: ProTier; expires: string; team?: string; addons?: ProAddon[] }

/**
 * A stored row of any tier, Plus included ('gop-plus': the consumer tier shares the Pro row and its sign-in;
 * every Pro tier includes Plus, and `plus` alone opens nothing under /pro). `plusExpires`: paid Plus kept
 * beside a Pro tier (utils/entitlements.ts), so a Pro holder's Plus can run past the Pro date.
 */
export interface StoredEntitlement { tier: EntitlementTier; expires: string; team?: string; addons?: ProAddon[]; plusExpires?: string }

/**
 * What a /pro path needs beyond a live entitlement (gop-pro spec v2 §3): the Portal Board
 * and its files and saved boards are the add-on; Scout Pack files are Pro / Program;
 * Coach Dossiers are bought separately. Everything else (profiles, search, methodology)
 * is open to any tier. null = no extra requirement.
 */
export function proRequirement(path: string): { tiers?: readonly ProTier[]; addon?: ProAddon } | null {
    if (isProMbbPath(path)) return mbbRequirement(path);
    // women's college basketball has one page, the staff workspace, on the men's terms; closed unless named here, as the men's is
    if (isProWbbPath(path)) return /^\/pro\/wbb\/staff\/?$/.test(path) ? { tiers: ['pro', 'program'] } : CLOSED;
    // the PFF report: the one file with raw PFF grades and charting stats (owner NQ1, 2026-12-07)
    if (path.startsWith('/pro/file/') && path.endsWith('.pff.pdf'))
        return isPffReportKey(path.slice('/pro/file/'.length)) ? { tiers: [...PFF_REPORT_TIERS] } : CLOSED;
    // the football transfer fit files have no download
    if (/^\/pro\/file\/pro\/\d{4}\/fit\//.test(path)) return CLOSED;
    if (/^\/pro\/(portal|board|fit)(\/|$)/.test(path) || /^\/pro\/file\/pro\/\d{4}\/portal\//.test(path)) return { addon: 'portal' };
    if (/^\/pro\/teams(\/|$)/.test(path) || /^\/pro\/file\/pro\/\d{4}\/teams\//.test(path)) return { tiers: ['pro', 'program'] };
    if (/^\/pro\/file\/pro\/coaches\//.test(path)) return { addon: 'dossier' };
    // Plans split by side of the deal (pricing): Pro and Program are the program side, Analyst and
    // Agency the player side. Roster and position valuation and the roster budget are program-side; the talent market is
    // for both sides above Analyst.
    if (/^\/pro\/(rosters|positions|budget)(\/|$)/.test(path)
        || /^\/pro\/file\/pro\/\d{4}\/(rosters|positions)\//.test(path)) return { tiers: ['pro', 'program'] };
    if (/^\/pro\/market(\/|$)/.test(path) || /^\/pro\/file\/pro\/\d{4}\/market\//.test(path)) return { tiers: ['pro', 'program', 'agency'] };
    // a role report (page or file) opens by its reader: the agent and player reports to every tier,
    // the program-side ones (team, collective, AD) to Pro and Program. Anything else under roles/ (an
    // unknown kind, an empty segment, a bare /roles/team) is closed; only the index itself is open.
    const role = /^\/pro\/(?:file\/pro\/)?roles\/(.+)$/.exec(path);
    const kind = role?.[1].split(/[/.]/)[0];
    if (role && !(isRoleKind(kind) && ROLE_KINDS[kind].everyTier)) return { tiers: ['pro', 'program'] };
    return null;
}

/** No tier opens it. */
const CLOSED = { tiers: [] } as const;

/**
 * The same split for men's college basketball (/pro/mbb/** and its files, 'pro-mbb'): the Portal Board, transfer impact, the
 * roster builder and transfer fit are the portal add-on (one add-on covers both sports), roster reports are Pro and Program, search and player profiles are every
 * tier's. Closed unless named here: gop-pro keeps internal files beside the board, and a new folder must not open by
 * being forgotten.
 */
function mbbRequirement(path: string): ReturnType<typeof proRequirement> {
    const file = /^\/pro\/file\/pro\/mbb\/\d{4}\/(.+)$/.exec(path)?.[1];
    if (file) {
        if (file === 'portal/board.csv') return { addon: 'portal' };
        if (/^rosters\/\d+\.pdf$/.test(file)) return { tiers: ['pro', 'program'] };
        return /^players\/\d+\.pdf$/.test(file) ? null : CLOSED;
    }
    // portal classes, transfer impact, men and women, the roster builder and transfer fit are portal analysis: same add-on, and their files
    // have no download (ACC-2026-0461, ACC-2026-0466)
    if (/^\/pro\/mbb\/(portal|classes|(impact|builder|fit)(\/\d+)?)\/?$/.test(path)) return { addon: 'portal' };
    if (/^\/pro\/mbb\/(staff|rosters(\/[^/]*)?)\/?$/.test(path)) return { tiers: ['pro', 'program'] };
    return /^\/pro\/mbb(\/players\/[^/]+)?\/?$/.test(path) ? null : CLOSED;
}

/**
 * gop-pro roles.py: one report family per reader, keyed `pro/roles/<kind>/<key>.json`.
 * `everyTier`: open to Analyst too, because its readers (agents, families) are Analyst's buyers (spec §3).
 */
export const ROLE_KINDS = {
    team: { title: 'Program History', reader: 'coaches and general managers', everyTier: false },
    collective: { title: 'Budget and Allocation', reader: 'NIL collectives', everyTier: false },
    ad: { title: 'Program Benchmark', reader: 'athletic directors', everyTier: false },
    agent: { title: 'Market History', reader: 'agents and player representatives', everyTier: true },
    player: { title: 'Career and Market', reader: 'players and families', everyTier: true },
} as const;
export type RoleKind = keyof typeof ROLE_KINDS;

export function isRoleKind(k: unknown): k is RoleKind {
    return typeof k === 'string' && Object.hasOwn(ROLE_KINDS, k);
}

export function proAllows(viewer: ProEntitlement, path: string): boolean {
    const need = proRequirement(path);
    if (!need) return true;
    if (need.tiers && !need.tiers.includes(viewer.tier)) return false;
    return !need.addon || (viewer.addons ?? []).includes(need.addon);
}

/** Downloads per viewer: Analyst gets 10 PDFs a month (spec §3); everyone is capped per day
 * so a subscription can't be used to mirror the whole bucket (PFF-derived data). */
export const PRO_ANALYST_PDFS_PER_MONTH = 10;
export const PRO_FILES_PER_DAY = 150;
/** What the middleware puts on `locals.pro` for an entitled viewer. */
export interface ProViewer extends ProEntitlement { email: string }

/**
 * The canonical form of an address, the one every key and lookup uses: trimmed, lowercased, and without its `+tag`
 * (`Ann+gop@X.org` -> `ann@x.org`). It is the Data API's form (sdv-db `tiers.py` `normalize_email` then
 * `canonical_email`), so one address is one account in both products, and `a+1@` / `a+2@` are one account here too.
 * A local part that is only a tag (`+x@x.org`) is kept whole, as sdv-db keeps it. Not a validity check: `isEmail` is.
 */
export function normalizeEmail(raw: unknown): string {
    const email = String(raw ?? '').trim().toLowerCase();
    // not a plain address (two `@`, a space in the tag, ...): left as is for isEmail to refuse. Stripping a "tag"
    // first could turn it into someone's real address.
    if (!isEmail(email)) return email;
    const at = email.indexOf('@');
    const local = email.slice(0, at);
    return `${local.split('+', 1)[0] || local}${email.slice(at)}`;
}

export function isEmail(email: string): boolean {
    return email.length <= 254 && /^[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+$/.test(email);
}

/**
 * A signed-in customer's key in error_log.context: the first 32 hex characters of sha256(canonical address), never
 * the address (logs get a hash). The sign-in log (gop.signin_log, gop.customer_seen) keeps the address itself and is
 * erased on account deletion (resources/signinLog.ts forgetSignIns).
 */
export async function customerKey(email: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalizeEmail(email)));
    return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The Pro entitlement if it is well formed and unexpired at `now`, else null. A Plus-only row is no Pro entitlement. */
export function activeEntitlement(raw: unknown, now = Date.now()): ProEntitlement | null {
    const e = activeStoredEntitlement(raw, now);
    if (!e || !isProTier(e.tier)) return null;
    const { plusExpires: _plus, ...pro } = e;
    return { ...pro, tier: e.tier };
}

/** Plus is open to any live entitlement: a Plus row, or any Pro tier (Pro includes Plus). */
export function hasPlus(e: StoredEntitlement | null | undefined): boolean {
    return !!e && (ENTITLEMENT_TIERS as readonly string[]).includes(e.tier);
}

/**
 * A stored row of any known tier (Plus included) if it is well formed and unexpired at `now`, else null.
 * A Pro tier past its expiry whose row still carries paid Plus (`plusExpires`, utils/entitlements.ts) reads
 * as a Plus row: Plus bought on its own outlives the Pro plan.
 */
export function activeStoredEntitlement(raw: unknown, now = Date.now()): StoredEntitlement | null {
    const row = entitlementRow(entitlementParts(raw, now));
    if (!row) return null;
    // unknown add-on names were dropped by entitlementParts, never trusted; Stripe subscription ids and a seat's contract stay in storage
    const { sub: _sub, plusSub: _plusSub, contract: _contract, ...ent } = row;
    return { ...ent, addons: ent.addons ?? [] };
}

// base64url, so an address's dots and plus signs cannot collide with the
// cookie's own `.` separators or the cookie syntax
function b64url(s: string): string {
    const bin = String.fromCharCode(...new TextEncoder().encode(s));
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s: string): string | null {
    try {
        const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
        return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
    } catch {
        return null;
    }
}

/** `v1.<expiry>.<b64url email>.<hmac>`: the preview cookie's construction plus the address. */
export async function mintProCookie(email: string, secret: string, nowS = Math.floor(Date.now() / 1000)): Promise<string> {
    const expiry = nowS + PRO_COOKIE_TTL_S;
    return `v1.${expiry}.${b64url(email)}.${await hmacHex(secret, `gop-pro:${expiry}:${email}`)}`;
}

/** When a cookie was minted (unix s), from the expiry it carries; NaN if it has none. Pair with verifyProCookie. */
export function proCookieIssuedS(value: string): number {
    return Number(value.split('.')[1]) - PRO_COOKIE_TTL_S;
}

/** The address a valid, unexpired cookie was minted for, else null. */
export async function verifyProCookie(value: string | null | undefined, secret: string | undefined,
                                      nowS = Math.floor(Date.now() / 1000)): Promise<string | null> {
    if (!value || !secret) return null;
    const [v, expiryRaw, emailRaw, sig] = value.split('.');
    const expiry = Number(expiryRaw);
    if (v !== 'v1' || !Number.isFinite(expiry) || expiry <= nowS || !emailRaw || !sig) return null;
    const email = unb64url(emailRaw);
    // a cookie minted before normalizeEmail dropped the +tag: refused, so the viewer signs in again as the canonical
    // address rather than reading rows under a form the app no longer writes (or, once moved, none at all)
    if (!email || normalizeEmail(email) !== email) return null;
    const expected = await hmacHex(secret, `gop-pro:${expiry}:${email}`);
    return (await timingSafeEqual(sig, expected)) ? email : null;
}

/** A Pro path that renders for anyone the 'pro' flag lets in, entitled or not. */
export function isOpenProPath(path: string): boolean {
    return ['/pro/login', '/pro/auth', '/pro/logout', '/pro/methodology', '/pro/google', '/pro/google/callback'].includes(path.replace(/\/$/, ''));
}

export function isProPath(path: string): boolean {
    return path === '/pro' || path.startsWith('/pro/');
}

/** Men's college basketball's pages and files ('pro-mbb'). */
export function isProMbbPath(path: string): boolean {
    return /^\/pro\/(?:file\/pro\/)?mbb(\/|$)/.test(path);
}

/** The men's portal by school ('pro-mbb-portal-views'), behind its own flag inside 'pro-mbb'. */
export const isProMbbClassesPath = (path: string): boolean => /^\/pro\/mbb\/classes(\/|$)/.test(path);

/** Women's college basketball's: the staff workspace ('pro-wbb-staff'); there are no files. */
export function isProWbbPath(path: string): boolean {
    return /^\/pro\/(?:file\/pro\/)?wbb(\/|$)/.test(path);
}

/**
 * A basketball game page (/<league>/game/<id>, pregame, live or final): the page the basketball Pro market panels render
 * on (features.ts BBALL_PRO_FLAGS).
 */
export function isBasketballGamePath(path: string): boolean {
    return /^\/(nba|wnba|mbb|wbb)\/game\/[^/]+\/?$/.test(path);
}

/** An NFL game page (/nfl/game/<id>): the page the NFL props panel renders on (features.ts NFL_PRO_FLAGS). */
export function isNflGamePath(path: string): boolean {
    return /^\/nfl\/game\/[^/]+\/?$/.test(path);
}

/**
 * Whether `path` is a game page one of whose Pro panels is live (`live(flag)`): the only public pages whose render reads
 * the Pro entitlement (middleware.ts) and whose Pro render skips Workers Caching (cacheKey.ts rendersForPro).
 */
export function hasProPanels(path: string, live: (flag: string) => boolean): boolean {
    return (isBasketballGamePath(path) && [...BBALL_PRO_FLAGS].some(live)) || (isNflGamePath(path) && [...NFL_PRO_FLAGS].some(live));
}

// ---- formatting (contract.md "Formatting rules", matching the PDF) ----

/** gop-pro export.py METRIC_INFO: the banded metrics, in display order. */
export const PRO_METRIC_LABELS: Record<string, string> = {
    pass_EPAplay: 'EPA per dropback play',
    pass_success: 'Pass success rate',
    pass_comppct: 'Completion %',
    rush_EPAplay: 'EPA per rush',
    rush_success: 'Rush success rate',
    rec_EPAplay: 'EPA per target',
    rec_success: 'Success rate per target',
    rec_catchpct: 'Catch rate',
};

const signed = (s: string) => (s.startsWith('-') ? s : `+${s}`);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Keys ending `EPAplay` are signed 2-dp numbers; every other metric is a 0-1 rate as a 1-dp percent. */
export function formatProMetric(key: string, v: unknown): string {
    if (!isNum(v)) return '—';
    return key.endsWith('EPAplay') ? signed(roundNumber(v, 2, 2)) : formatPercent(v);
}

/** A change vs last season: `+0.16` for EPA, `+6.3 pts` for a rate, an em dash when not comparable. */
export function formatProDelta(key: string, v: unknown): string {
    if (!isNum(v)) return '—';
    return key.endsWith('EPAplay') ? signed(roundNumber(v, 2, 2)) : `${signed(roundNumber(v * 100, 1, 1))} pts`;
}

/**
 * Owner rule NQ1 (2026-12-07): values derived from PFF may be shown to every tier; raw PFF grades and
 * charting stats only in a report, and only to Program and Agency: the profile's PFF report PDF
 * (gop-pro `<id>.pff.pdf`). Pages and every other file show PFF percentiles only.
 */
export const PFF_REPORT_TIERS: readonly ProTier[] = ['program', 'agency'];
// No portal or dossier add-on grants access to an unrecognized PFF file.
export const isPffReportKey = (key: string): boolean => /^pro\/\d{4}\/players\/\d+\.pff\.pdf$/.test(key);

// ---- valuation (contract schema 2 `value`, and the rosters/positions/market reports) ----

/** Model dollars as the PDFs print them: $1.23M, $456K; a model estimate, never a deal. */
export function formatUsd(v: unknown): string {
    if (!isNum(v)) return '—';
    return Math.abs(v) >= 1e6 ? `$${roundNumber(v / 1e6, 2, 2)}M` : `$${roundNumber(v / 1e3, 0, 0)}K`;
}

/** A 0-1 probability as a whole percent. */
export function formatOdds(v: unknown): string {
    return isNum(v) ? `${Math.round(v * 100)}%` : '—';
}

export const VALUE_UNITS: Record<string, string> = {
    QB: 'Quarterbacks', RB: 'Running backs', WR: 'Wide receivers', TE: 'Tight ends', OL: 'Offensive line',
    IDL: 'Interior defensive line', EDGE: 'Edge rushers', LB: 'Linebackers', CB: 'Cornerbacks', S: 'Safeties',
};

/** One player row in a valuation report (reports.py player_row). */
export interface ValuePlayer {
    espn_id: number; name: string; team: string; unit: string; class: string | null; source: string
    stars: number | null; age: number | null; pct: number | null; proj: number | null; proj_lo: number | null
    proj_hi: number | null; prod_usd: number | null; proj_usd: number | null; started: boolean; departing: boolean
}

// ---- the portal board (pro/<season>/portal/board.json) ----

export interface BoardEntrant {
    espn_id: number | null
    name: string
    position: string
    from_team: string
    /** YYYY-MM-DD */
    entered: string
    stars: number | null
    status: string
    /** band midpoint percentile per metric key */
    band_mid: Record<string, number>
    /** absent in a PFF-free build (gop-pro docs/contract.md) */
    pff_grade_key?: string | null
    pff_grade_pct?: number | null
    has_profile: boolean
    /** gop-pro valuation as of the cycle's season (contract: portal board `value`); null when unmatched */
    value?: BoardValue | null
}

interface BoardValue {
    unit: string; route: string; age: number | null; pct: number | null; prod_usd: number | null
    proj: number | null; proj_lo: number | null; proj_hi: number | null; proj_usd: number | null
    variant: string; at_destination: boolean; scarcity: number | null
    /** what he did the next season, once it exists: the board's own backtest */
    realized: { team: string; pct: number | null; prod_usd: number | null; started: boolean } | null
}

export interface BoardFilters {
    /** one position, or all when absent */
    pos?: string
    /** a PRO_METRIC_LABELS key: sorts by its band, and `min` applies to it */
    metric?: string
    /** minimum band midpoint (0-100) on `metric` */
    min?: number
}

export const BOARD_SORTS = ['name', 'position', 'from', 'entered', 'stars', 'band', 'pff', 'prod', 'next', 'projusd'] as const;
export type BoardSort = typeof BOARD_SORTS[number];

/** A row's identity for "my board": the ESPN id, or name + school for an unmatched entrant. */
export function entrantKey(e: Pick<BoardEntrant, 'espn_id' | 'name' | 'from_team'>): string {
    return e.espn_id != null ? String(e.espn_id) : `${e.name}|${e.from_team}`;
}

/** Filters from a query string (or a saved object); anything malformed is dropped, never guessed. */
export function parseBoardFilters(q: URLSearchParams | Record<string, unknown> | null | undefined): BoardFilters {
    const get = (k: string) => (q instanceof URLSearchParams ? q.get(k) : (q as Record<string, unknown> | null)?.[k]);
    const out: BoardFilters = {};
    const pos = String(get('pos') ?? '').trim().toUpperCase();
    if (/^[A-Z]{1,4}$/.test(pos)) out.pos = pos;
    const metric = String(get('metric') ?? '');
    if (Object.hasOwn(PRO_METRIC_LABELS, metric)) out.metric = metric;
    const min = Number(get('min'));
    if (out.metric && get('min') !== '' && get('min') != null && Number.isFinite(min) && min >= 0 && min <= 100) out.min = min;
    return out;
}

export function filterBoard(rows: BoardEntrant[], f: BoardFilters): BoardEntrant[] {
    return rows.filter((e) => (!f.pos || e.position === f.pos)
        && (f.min === undefined || !f.metric || (e.band_mid?.[f.metric] ?? -1) >= f.min));
}

/**
 * Sorted copy. Names, positions and schools run A-Z; everything else runs
 * best/newest first. A missing value sorts last either way. `band` needs a metric:
 * without one it falls back to `entered`.
 */
export function sortBoard(rows: BoardEntrant[], sort: BoardSort | undefined, metric?: string): BoardEntrant[] {
    const s: BoardSort = sort === 'band' && !metric ? 'entered' : (sort ?? (metric ? 'band' : 'entered'));
    const val = (e: BoardEntrant): string | number | null => {
        switch (s) {
            case 'name': return e.name;
            case 'position': return e.position;
            case 'from': return e.from_team;
            case 'entered': return e.entered;
            case 'stars': return e.stars;
            case 'band': return e.band_mid?.[metric!] ?? null;
            case 'pff': return e.pff_grade_pct ?? null;
            case 'prod': return e.value?.prod_usd ?? null;
            case 'next': return e.value?.proj ?? null;
            case 'projusd': return e.value?.proj_usd ?? null;
        }
    };
    return sortNullsLast(rows, val, s === 'name' || s === 'position' || s === 'from');
}

/** Sorted copy by one value, up or down; a missing value sorts last either way. */
export function sortNullsLast<T>(rows: readonly T[], val: (row: T) => string | number | null | undefined, asc: boolean): T[] {
    return rows.toSorted((a, b) => {
        const va = val(a), vb = val(b);
        if (va === null || va === undefined) return vb === null || vb === undefined ? 0 : 1;
        if (vb === null || vb === undefined) return -1;
        const c = va < vb ? -1 : va > vb ? 1 : 0;
        return asc ? c : -c;
    });
}

/** "QB, EPA per dropback play band 50+" -- the filters in words, for the board and the digest. */
export function describeFilters(f: BoardFilters): string {
    const parts = [f.pos ?? 'All positions'];
    if (f.metric) parts.push(`${PRO_METRIC_LABELS[f.metric]} band${f.min !== undefined ? ` ${roundNumber(f.min, 0, 0)}+` : ''}`);
    return parts.join(', ');
}

// ---- the portal digest (plan 3.3) ----

/** Entrants who entered in [since, until) (YYYY-MM-DD) and match the saved filters. */
export function digestEntrants(rows: BoardEntrant[], since: string, until: string, f: BoardFilters): BoardEntrant[] {
    return sortBoard(filterBoard(rows.filter((e) => e.entered >= since && e.entered < until), f), undefined, f.metric);
}

/** The digest email's plain text, or null when nothing matched (no empty emails). */
export function digestText(rows: BoardEntrant[], f: BoardFilters, origin: string): string | null {
    if (rows.length === 0) return null;
    const lines = rows.map((e) => {
        const bits = [e.position, e.from_team, `entered ${e.entered}`];
        if (f.metric && e.band_mid?.[f.metric] !== undefined) bits.push(`band ${roundNumber(e.band_mid[f.metric], 0, 0)}`);
        if (e.pff_grade_pct !== null && e.pff_grade_pct !== undefined) bits.push(`PFF pct ${roundNumber(e.pff_grade_pct, 0, 0)}`);
        const link = e.has_profile && e.espn_id != null ? `\n  ${origin}/pro/players/${e.espn_id}` : '';
        return `- ${e.name}: ${bits.join(', ')}${link}`;
    });
    const n = rows.length;
    return [
        `${n} new portal ${n === 1 ? 'entrant matches' : 'entrants match'} your filters (${describeFilters(f)}).`,
        '',
        ...lines,
        '',
        `Full board: ${origin}/pro/portal`,
        `Bands are 80% intervals among qualifiers. Not a valuation. Method: ${origin}/pro/methodology`,
        'To stop these emails, clear your saved filters on the board.',
    ].join('\n');
}

// ---- compare and export (the Analyst tier: "compare, export of derived metrics") ----

export const PRO_COMPARE_MAX = 4;

/** `?ids=1,2,3`: up to four distinct ESPN ids, in the order given; anything else is dropped. */
export function parseCompareIds(raw: unknown): string[] {
    const ids = String(raw ?? '').split(',').map((s) => s.trim()).filter((s) => /^\d{1,10}$/.test(s));
    return [...new Set(ids)].slice(0, PRO_COMPARE_MAX);
}

/** The slice of a profile (contract schema 2) that compare and export read. */
export interface CompareProfile {
    season: number
    player: { espn_id: number; name: string | null; team: string | null; team_id: number | null; position: string | null }
    metrics: { key: string; label: string; value: number | null; n: number | null; n_label: string
        band_lo: number | null; band_mid: number | null; band_hi: number | null; delta_eb: number | null }[]
    value?: { unit: string; age: number | null; production_usd_pace: number | null; projected_usd: number | null
        projected_usd_lo: number | null; projected_usd_hi: number | null; p_start_next: number | null
        projection: { pct: number | null; lo: number | null; hi: number | null } } | null
    /** absent in a PFF-free build (gop-pro docs/contract.md); not read here beyond its presence */
    pff?: unknown[]
}

/** Whether these profiles come from an edition with a valuation: a PFF build always carries `pff`
 *  (an empty list when unrated), a PFF-free one never does and has no valuation. */
export function compareHasValue(docs: CompareProfile[]): boolean {
    return docs.some((d) => d.pff !== undefined || d.value);
}

/** Every metric any of the players has, in first-seen order, with each player's row or null. */
export function compareMetricRows(docs: CompareProfile[]): { key: string; label: string; cells: (CompareProfile['metrics'][number] | null)[] }[] {
    const order = new Map<string, string>();
    for (const d of docs) for (const m of d.metrics ?? []) if (!order.has(m.key)) order.set(m.key, m.label);
    return [...order].map(([key, label]) => ({ key, label, cells: docs.map((d) => d.metrics?.find((m) => m.key === key) ?? null) }));
}

/**
 * One CSV row per player: identity, each efficiency metric with its sample, 80% percentile
 * band and change, and the valuation. Derived figures only: no PFF grade or count leaves in
 * a file (contract.md, as on the portal board's CSV), so `pff` and `volume` are never read.
 */
export function compareCsv(docs: CompareProfile[]): string {
    const metrics = compareMetricRows(docs).map((r) => r.key);
    const valued = compareHasValue(docs);
    const head = ['espn_id', 'name', 'team', 'position', 'season',
        ...metrics.flatMap((k) => [k, `${k}_n`, `${k}_band_lo`, `${k}_band_mid`, `${k}_band_hi`, `${k}_change`]),
        ...(valued ? ['unit', 'production_usd_pace', 'projected_usd', 'projected_usd_lo', 'projected_usd_hi',
            'projection_pct', 'projection_lo', 'projection_hi', 'p_start_next', 'age'] : [])];
    const rows = docs.map((d) => {
        const by = new Map((d.metrics ?? []).map((m) => [m.key, m]));
        const v = d.value ?? null;
        return [d.player.espn_id, cleanTextForTeam(d.player.name, d.player.team_id), cleanTextForTeam(d.player.team, d.player.team_id), d.player.position, d.season,
            ...metrics.flatMap((k): (string | number | null)[] => {
                const m = by.get(k);
                return m ? [m.value, m.n, m.band_lo, m.band_mid, m.band_hi, m.delta_eb] : ['', '', '', '', '', ''];
            }),
            ...(valued ? [v?.unit, v?.production_usd_pace, v?.projected_usd, v?.projected_usd_lo, v?.projected_usd_hi,
                v?.projection?.pct, v?.projection?.lo, v?.projection?.hi, v?.p_start_next, v?.age] : [])];
    });
    return toCsv([head, ...rows]);
}

/** The pricing page's invoiced plans and extras (components/routes/PricingRoute.astro), and what its request form may ask for. */
export const PRICING_INVOICED = [
    { tier: 'Agency', who: 'Agencies', includes: 'Analyst with no monthly PDF limit for the whole agency, plus market valuation',
      price: '$750 / $1,500 / $2,500 per month for up to 25 / 75 / 200 clients, billed annually. Give your client count in the invoice request below; we take your word for it' },
    { tier: 'Program', who: "A school's whole staff, its collective and the AD's office", includes: 'Pro for everyone',
      price: 'P4 $7,500 / G5 $4,000 / FCS $2,000 / D-II, NAIA, JUCO and high school $750, per year' },
];
export const PRICING_EXTRAS = [
    { tier: 'Portal Board', who: 'Programs and agencies, on any plan', includes: 'The board and its CSV',
      price: '$1,995/yr, one published price for every D-I school; $750/yr outside D-I' },
    { tier: 'Coach Dossier', who: 'ADs and search firms', includes: 'One candidate, or a shortlist of five',
      price: '$2,500 / $7,500' },
];
export const PRICING_REQUESTABLE: readonly string[] = [...PRICING_INVOICED, ...PRICING_EXTRAS].map((t) => t.tier).concat('Consulting');
