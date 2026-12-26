/**
 * Travel, rest and time zones of the FBS teams' games (/travel, 'cfb-travel', ACC-2026-0549). Pure: resources/travel.ts reads
 * cfb.game_locations (one row a team and game: distance and clock change from the team's own stadium, days off before it), cfb.schedule and
 * each team's time zone; `travelGames` joins them and `travelBoard` adds up a season.
 */
/** Every FBS team's distances are known from this season on; before it 2 to 7% of them are missing. */
export const TRAVEL_FIRST_SEASON = 2014;
const MILES = 0.621371192;
/** A "home" game this far from the team's stadium is a trip: a game moved to another city. */
export const TRIP_MILES = 25;
/** Days since the last game at or under which a week is short: Saturday to Saturday is 7. */
export const SHORT_WEEK_DAYS = 6;
/** A trip kicking off before this hour on the team's own clock is an early one. */
export const EARLY_HOUR = 11;

type Id = number | string;
export interface LocationRow {
    game_id: Id; team_id: Id; opponent_id: Id; is_home: boolean | null; dist_from_home_km: number | null; tz_shift_from_home: number | null; rest_days: number | null;
}
export const LOCATION_COLUMNS = 'game_id,team_id,opponent_id,is_home,dist_from_home_km,tz_shift_from_home,rest_days';
/** A null measurement is an unknown place or an opener. Never coerce a missing field into NaN or a blank into zero. */
export function validLocation(row: LocationRow): boolean {
    const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
    return [row.game_id, row.team_id, row.opponent_id].every(id =>
        (typeof id === 'number' || typeof id === 'string') && /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)))
        && String(row.team_id) !== String(row.opponent_id)
        && (row.is_home === null || typeof row.is_home === 'boolean')
        && (row.dist_from_home_km === null || (numeric(row.dist_from_home_km) && row.dist_from_home_km >= 0))
        && (row.tz_shift_from_home === null || (numeric(row.tz_shift_from_home) && Math.abs(row.tz_shift_from_home) <= 24))
        && (row.rest_days === null || (Number.isSafeInteger(row.rest_days) && row.rest_days >= 0));
}
export interface TravelScheduleRow {
    game_id: Id; season_type: string; start_date: string; start_time_tbd: boolean | null; completed: boolean | null; neutral_site: boolean | null; venue: string | null;
    home_id: Id; home_team: string; home_division: string | null; home_points: number | null;
    away_id: Id; away_team: string; away_division: string | null; away_points: number | null;
}
export const TRAVEL_SCHEDULE_COLUMNS = ['game_id', 'season_type', 'start_date', 'start_time_tbd', 'completed', 'neutral_site', 'venue',
    ...['home', 'away'].flatMap((s) => [`${s}_id`, `${s}_team`, `${s}_division`, `${s}_points`])].join(',');
export interface TeamZoneRow { team_id: Id; timezone: string | null }

export interface TravelGame {
    id: number; date: string; bowl: boolean; team: number; teamName: string; opponent: number; opponentName: string; site: 'home' | 'away' | 'neutral'; venue: string | null;
    /** null until the game is final */
    points: number | null; opponentPoints: number | null;
    /** a game away from the team's own stadium */
    trip: boolean;
    /** one way from the team's stadium; null when either place is unknown */
    miles: number | null;
    /** time zones between the team's home and the site, the short way around */
    zones: number | null;
    /** the site's clock is behind (-1) or ahead (1) of the team's */
    direction: -1 | 0 | 1;
    /** days since the team's, and the opponent's, last game; null for an opener */
    days: number | null; opponentDays: number | null;
    shortWeek: boolean;
    /** the last game was a trip too */
    backToBack: boolean;
    /** kickoff on the team's own clock, minutes after midnight; null when the time or the zone is unknown */
    bodyClock: number | null;
    early: boolean;
}

/** Minutes after midnight in a time zone. */
export function clockMinutes(iso: string, timeZone: string): number | null {
    const at = new Date(iso);
    if (Number.isNaN(at.getTime())) return null;
    try {
        const parts = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(at), get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
        const minutes = get('hour') * 60 + get('minute');
        // ESPN lists a midnight ET kickoff (6 PM in Hawai'i) as 11:59 PM, to keep it on its Saturday
        return minutes % 60 === 59 ? (minutes + 1) % 1440 : minutes;
    } catch { return null; }
}
/** 570 as "9:30 AM". */
export const clockText = (m: number): string => `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, '0')} ${m < 720 ? 'AM' : 'PM'}`;

/** One entry for each FBS team in each game of a season, oldest first. */
export function travelGames(locations: readonly LocationRow[], schedule: readonly TravelScheduleRow[], zones: readonly TeamZoneRow[]): TravelGame[] {
    const at = new Map<string, LocationRow>();
    for (const location of locations) {
        const key = `${location.game_id}:${location.team_id}`;
        if (at.has(key) || !validLocation(location)) throw new Error('invalid or duplicate travel row');
        at.set(key, location);
    }
    const zoneOf = new Map(zones.map((z) => [Number(z.team_id), z.timezone])), last = new Map<number, TravelGame>();
    const days = (l: LocationRow | undefined) => (l && l.rest_days !== null ? Number(l.rest_days) + 1 : null);
    return [...schedule].sort((a, b) => a.start_date.localeCompare(b.start_date) || Number(a.game_id) - Number(b.game_id)).flatMap((g) => (['home', 'away'] as const).flatMap((side): TravelGame[] => {
        const other = side === 'home' ? 'away' : 'home', team = Number(g[`${side}_id`]), l = at.get(`${g.game_id}:${g[`${side}_id`]}`);
        if (g[`${side}_division`] !== 'fbs' || !l) return [];
        if (String(l.opponent_id) !== String(g[`${other}_id`])) throw new Error('travel row disagrees with schedule');
        const miles = l.dist_from_home_km === null ? null : Number(l.dist_from_home_km) * MILES, shift = l.tz_shift_from_home === null ? null : Number(l.tz_shift_from_home);
        const site = g.neutral_site ? 'neutral' : side, trip = site === 'away' || (miles === null ? site === 'neutral' : miles > TRIP_MILES);
        const zone = zoneOf.get(team), bodyClock = zone && !g.start_time_tbd ? clockMinutes(g.start_date, zone) : null, own = days(l);
        const out: TravelGame = {
            id: Number(g.game_id), date: g.start_date, bowl: g.season_type === 'postseason', team, teamName: g[`${side}_team`], opponent: Number(g[`${other}_id`]), opponentName: g[`${other}_team`], site, venue: g.venue,
            points: g.completed ? g[`${side}_points`] : null, opponentPoints: g.completed ? g[`${other}_points`] : null,
            trip, miles, zones: shift === null ? null : Math.min(Math.abs(shift), 24 - Math.abs(shift)), direction: !shift ? 0 : (shift > 0) === (Math.abs(shift) <= 12) ? 1 : -1,
            days: own, opponentDays: days(at.get(`${g.game_id}:${g[`${other}_id`]}`)), shortWeek: own !== null && own <= SHORT_WEEK_DAYS,
            backToBack: trip && last.get(team)?.trip === true, bodyClock, early: trip && bodyClock !== null && bodyClock < EARLY_HOUR * 60,
        };
        last.set(team, out);
        return [out];
    }));
}

export interface TravelRow {
    team: number; name: string; games: number; trips: number; miles: number; longest: TravelGame | null; zones: number;
    /** days since the last game less the opponent's, added up over the regular season's games where both had one */
    restEdge: number; shortWeeks: number; backToBack: number; early: number;
    /** trips whose distance is unknown, so left out of the miles */
    unknown: number;
}
export const TRAVEL_SORTS = { miles: 'Most Miles', zones: 'Most Time Zones', rest: 'Least Rest vs. Opponents', short: 'Most Short Weeks', trips: 'Most Back-to-Back Trips', early: 'Most Early Kickoffs' } as const;
export type TravelSort = keyof typeof TRAVEL_SORTS;
const SORT_VALUE: Record<TravelSort, (r: TravelRow) => number> = { miles: (r) => r.miles, zones: (r) => r.zones, rest: (r) => -r.restEdge, short: (r) => r.shortWeeks, trips: (r) => r.backToBack, early: (r) => r.early };

export function travelRow(games: readonly TravelGame[]): TravelRow {
    const trips = games.filter((g) => g.trip), known = trips.filter((g) => g.miles !== null), count = (f: (g: TravelGame) => boolean) => games.filter(f).length;
    return {
        team: games[0].team, name: games[games.length - 1].teamName, games: games.length, trips: trips.length, miles: known.reduce((a, g) => a + g.miles!, 0),
        longest: known.reduce<TravelGame | null>((a, g) => (a && a.miles! >= g.miles! ? a : g), null), zones: trips.reduce((a, g) => a + (g.zones ?? 0), 0),
        restEdge: games.reduce((a, g) => a + (!g.bowl && g.days !== null && g.opponentDays !== null ? g.days - g.opponentDays : 0), 0),
        shortWeeks: count((g) => g.shortWeek), backToBack: count((g) => g.backToBack), early: count((g) => g.early), unknown: trips.length - known.length,
    };
}
export function travelBoard(games: readonly TravelGame[], sort: TravelSort): TravelRow[] {
    const teams = new Map<number, TravelGame[]>(), value = SORT_VALUE[sort];
    for (const g of games) { const own = teams.get(g.team); if (own) own.push(g); else teams.set(g.team, [g]); }
    return [...teams.values()].map(travelRow).sort((a, b) => value(b) - value(a) || b.miles - a.miles || a.name.localeCompare(b.name));
}
