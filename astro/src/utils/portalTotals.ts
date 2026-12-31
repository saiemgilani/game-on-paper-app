/**
 * The Transfer Portal totals page (ACC-2026-0483, 'cfb-portal-totals'): how many players each FBS team, position and day
 * accounts for. Counts only: no player's name, id or rating is read (resources/portalTotals.ts), since player rows are a
 * paid product. A loss is a player who left an FBS team and did not come back; a gain is one committed to an FBS team from
 * any level, so the national net is below zero whenever more players leave FBS than join it.
 */
import teamsRaw from '../static/teams.json' with { type: 'json' };
import { cfbTeamIdByName, type TeamIndex } from './teams';

/** The one provider counted: two together would count most players twice. Change it here, with PORTAL_ALIASES. No page names it (owner 2026-12-30). */
export const PORTAL_SOURCE = { key: '247' } as const;

/** The first portal season whose rows mark withdrawals: earlier losses would include players who stayed. */
export const PORTAL_FIRST_SEASON = 2024;

/** Football's window, by portal season (NCAA, 2026-10-07: ten days from the first business day after January 1). */
const PORTAL_WINDOWS: Record<number, { open: string; close: string }> = {
    2027: { open: '2027-01-04', close: '2027-01-13' },
};

export interface PortalRow {
    position: string | null;
    from_school: string | null;
    to_school: string | null;
    status_norm: string | null;
    entered_at: string | null;
}

/** The provider's names for schools the site's index spells another way. */
const PORTAL_ALIASES: Record<string, string> = {
    'fiu': 'Florida Intl', 'hawaii': "Hawai'i", 'louisiana-monroe': 'Louisiana Monroe',
    'uconn': 'Connecticut', 'umass': 'Massachusetts', 'utsa': 'UT San Antonio',
};

/** In the order a depth chart lists them; unrecognized source values contribute to Unknown, never to a public label. */
export const PORTAL_POSITIONS = ['QB', 'RB', 'WR', 'TE', 'OT', 'IOL', 'Edge', 'DL', 'LB', 'CB', 'S', 'K', 'P', 'LS', 'ATH'];
/** Older seasons split some positions further. */
const POSITION_GROUPS: Record<string, string> = {
    PRO: 'QB', DUAL: 'QB', APB: 'RB', OG: 'IOL', OC: 'IOL', DT: 'DL', SDE: 'Edge', WDE: 'Edge', EDGE: 'Edge', ILB: 'LB', OLB: 'LB',
};
// Only controlled labels can reach the position table and its data attributes.
// Preserve the denominator when a provider adds a code or misplaces a field.
const positionsByCode = new Map(PORTAL_POSITIONS.map(p => [p.toUpperCase(), p]));
export function portalPosition(code: string | null): string {
    const key = code?.trim().toUpperCase() ?? '';
    return Object.hasOwn(POSITION_GROUPS, key) ? POSITION_GROUPS[key] : positionsByCode.get(key) ?? 'Unknown';
}

const FBS = teamsRaw.teams as TeamIndex[];
const LAST_INDEXED = Math.max(...FBS.flatMap((t) => t.seasons));
/**
 * The fall season a portal season's teams are read from: the index has no season that hasn't been played, so until then it is
 * last fall's list. A team moving up to FBS that fall counts for the whole portal season, players it lost before the move too.
 */
export const portalTeamSeason = (season: number): number => Math.min(season, LAST_INDEXED);
export const portalTeams = (season: number): TeamIndex[] => FBS.filter((t) => t.seasons.includes(portalTeamSeason(season)));

export function portalTeamId(school: string | null): number | null {
    const name = school?.trim();
    if (!name) return null;
    const key = name.toLowerCase();
    const id = cfbTeamIdByName(Object.hasOwn(PORTAL_ALIASES, key) ? PORTAL_ALIASES[key] : name);
    return typeof id === 'number' ? id : null;
}

/** The portal season the page opens on: the next fall's from November, since the source files most August to October entries under the fall being played. */
export const portalSeasonOn = (day: string): number => Number(day.slice(0, 4)) + (Number(day.slice(5, 7)) >= 11 ? 1 : 0);
/** Players are still leaving: until the end of January, a little past the window and its extra days for the last teams playing. */
export const portalRunning = (season: number, day: string): boolean => day < `${season}-02-01`;

export interface PortalCount {
    losses: number;
    gains: number;
    net: number;
    /** losses with no new team yet */
    open: number;
}
export interface PortalTeamCount extends PortalCount { id: number; name: string }
interface PortalPositionCount extends PortalCount { position: string }
export interface PortalDay { day: string; count: number }
export interface PortalTotals {
    total: PortalCount;
    withdrawn: number;
    /** FBS losses marked committed with no listed destination */
    unlisted: number;
    /** gains with a named source outside the indexed teams */
    fromBelow: number;
    positions: PortalPositionCount[];
    teams: PortalTeamCount[];
    days: PortalDay[];
    /** losses with no date in the source */
    undated: number;
}

const blank = (): PortalCount => ({ losses: 0, gains: 0, net: 0, open: 0 });
export const nextDay = (day: string): string => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * One season's rows as totals. `position` narrows the teams, the days and the headline; the position table keeps every position.
 * `only` counts one team's own losses and gains, by its id, in all of it.
 */
export function portalTotals(rows: PortalRow[], season: number, dayOf: (iso: string | null) => string | null, position: string | null = null, only: number | null = null): PortalTotals {
    const fbs = new Map(portalTeams(season).map((t) => [t.team_id, { id: t.team_id, name: t.name, ...blank() }]));
    const teams = only === null ? fbs : new Map([...fbs].filter(([id]) => id === only));
    const positions = new Map<string, PortalPositionCount>();
    const total = blank();
    const byDay = new Map<string, number>();
    let unlisted = 0, withdrawn = 0, fromBelow = 0, undated = 0;
    for (const r of rows) {
        const pos = portalPosition(r.position);
        const fromId = portalTeamId(r.from_school);
        const from = fromId === null ? undefined : teams.get(fromId);
        const committed = r.status_norm === 'committed';
        const toId = committed ? portalTeamId(r.to_school) : null;
        const to = toId === null ? undefined : teams.get(toId);
        const shown = position === null || pos === position;
        // the source records some withdrawals as a commitment back to the same team: that player never left either
        if (r.status_norm === 'withdrawn' || (from && from === to)) {
            if (from && shown) withdrawn++;
            continue;
        }
        if (!from && !to) continue;
        const own = positions.get(pos) ?? { position: pos, ...blank() };
        positions.set(pos, own);
        const add = (key: 'losses' | 'gains' | 'open', team: PortalCount) => {
            own[key]++;
            if (shown) { team[key]++; total[key]++; }
        };
        if (from) {
            add('losses', from);
            if (r.status_norm === 'entered') add('open', from);
            if (shown) {
                if (committed && !r.to_school?.trim()) unlisted++;
                const day = dayOf(r.entered_at);
                if (day) byDay.set(day, (byDay.get(day) ?? 0) + 1);
                else undated++;
            }
        }
        if (to) {
            add('gains', to);
            if ((fromId === null || !fbs.has(fromId)) && shown && r.from_school?.trim()) fromBelow++;
        }
    }
    const net = <T extends PortalCount>(c: T): T => { c.net = c.gains - c.losses; return c; };
    const order = (p: string) => { const i = PORTAL_POSITIONS.indexOf(p); return i < 0 ? PORTAL_POSITIONS.length : i; };
    const seen = [...byDay.keys()].sort();
    const days: PortalDay[] = [];
    for (let day = seen[0]; day && day <= seen[seen.length - 1]; day = nextDay(day)) days.push({ day, count: byDay.get(day) ?? 0 });
    return {
        total: net(total), unlisted, withdrawn, fromBelow, undated, days,
        positions: [...positions.values()].map(net).sort((a, b) => order(a.position) - order(b.position) || a.position.localeCompare(b.position)),
        teams: [...teams.values()].map(net),
    };
}

/**
 * The stretch of days worth charting. A few entries sit months from the rest (a mid-season exit, a summer one) and would
 * squeeze the busy weeks into slivers, so 2% are cut from each end; a season still running keeps its latest days.
 */
export function portalChartDays(days: PortalDay[], running: boolean): { days: PortalDay[]; before: number; after: number } {
    const all = days.reduce((n, d) => n + d.count, 0);
    const trim = Math.floor(all * 0.02);
    let start = 0, end = days.length, before = 0, after = 0;
    while (start < end && before + days[start].count <= trim) before += days[start++].count;
    if (!running) while (end > start && after + days[end - 1].count <= trim) after += days[--end].count;
    return { days: days.slice(start, end), before, after };
}

const PORTAL_SORTS = ['losses', 'gains', 'net', 'open'] as const;
export type PortalSort = (typeof PORTAL_SORTS)[number];
export const portalSort = (raw: string | null): PortalSort => (PORTAL_SORTS.find((s) => s === raw) ?? 'losses');

export const sortPortalTeams = (teams: PortalTeamCount[], sort: PortalSort, ascending: boolean): PortalTeamCount[] =>
    teams.toSorted((a, b) => (ascending ? a[sort] - b[sort] : b[sort] - a[sort]) || a.name.localeCompare(b.name));

/** 'January 4', or 'Jan 4' short. */
export const portalDate = (day: string, month: 'long' | 'short' = 'long'): string =>
    new Date(`${day}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month, day: 'numeric' });

/** Where the season's window stands today; null for a season whose dates the page does not hold. */
export function portalWindowText(season: number, today: string): string | null {
    const w = PORTAL_WINDOWS[season];
    if (!w) return null;
    if (today < w.open) return `The portal opens ${portalDate(w.open)} and closes ${portalDate(w.close)}. Until then these are players who announced they are leaving.`;
    if (today <= w.close) return `The portal is open through ${portalDate(w.close)}.`;
    return `The portal closed ${portalDate(w.close)}.`;
}
