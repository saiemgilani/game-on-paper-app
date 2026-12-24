/**
 * Where college football players come from ('cfb-hometowns'): every FBS roster's hometowns by state, the share from the school's own
 * state and, from 2020, the share from within 350 miles of its stadium. Pure; routes/programBoards.ts reads.
 */
import { numberOrNull } from './numberDisplay';

export const HOMETOWN_FIRST_SEASON = 2014;
/** Before this too few hometowns have coordinates (55% in 2015, 97% in 2020) for a distance. */
export const MILES_FIRST_SEASON = 2020;
export const NEAR_MILES = 350;
/** A team whose rosters place fewer than this share of its players has no distance number. */
const MIN_PLACED = 0.75;

/** The usual state tile map: column, row. */
export const STATE_TILES: Readonly<Record<string, readonly [string, number, number]>> = {
    AK: ['Alaska', 1, 1], ME: ['Maine', 12, 1], VT: ['Vermont', 11, 2], NH: ['New Hampshire', 12, 2],
    WA: ['Washington', 2, 3], ID: ['Idaho', 3, 3], MT: ['Montana', 4, 3], ND: ['North Dakota', 5, 3], MN: ['Minnesota', 6, 3], IL: ['Illinois', 7, 3], WI: ['Wisconsin', 8, 3], MI: ['Michigan', 9, 3], NY: ['New York', 10, 3], RI: ['Rhode Island', 11, 3], MA: ['Massachusetts', 12, 3],
    OR: ['Oregon', 2, 4], NV: ['Nevada', 3, 4], WY: ['Wyoming', 4, 4], SD: ['South Dakota', 5, 4], IA: ['Iowa', 6, 4], IN: ['Indiana', 7, 4], OH: ['Ohio', 8, 4], PA: ['Pennsylvania', 9, 4], NJ: ['New Jersey', 10, 4], CT: ['Connecticut', 11, 4],
    CA: ['California', 2, 5], UT: ['Utah', 3, 5], CO: ['Colorado', 4, 5], NE: ['Nebraska', 5, 5], MO: ['Missouri', 6, 5], KY: ['Kentucky', 7, 5], WV: ['West Virginia', 8, 5], VA: ['Virginia', 9, 5], MD: ['Maryland', 10, 5], DE: ['Delaware', 11, 5],
    AZ: ['Arizona', 3, 6], NM: ['New Mexico', 4, 6], KS: ['Kansas', 5, 6], AR: ['Arkansas', 6, 6], TN: ['Tennessee', 7, 6], NC: ['North Carolina', 8, 6], SC: ['South Carolina', 9, 6], DC: ['Washington, D.C.', 10, 6],
    OK: ['Oklahoma', 5, 7], LA: ['Louisiana', 6, 7], MS: ['Mississippi', 7, 7], AL: ['Alabama', 8, 7], GA: ['Georgia', 9, 7],
    HI: ['Hawaii', 1, 8], TX: ['Texas', 5, 8], FL: ['Florida', 10, 8],
};
export const stateName = (code: string) => STATE_TILES[code]?.[0] ?? code;

export interface HometownRow {
    team_id: number | string; birth_place_state: string | null; birth_place_country: string | null;
    home_latitude?: number | string | null; home_longitude?: number | string | null;
    cfbd_home_latitude?: number | string | null; cfbd_home_longitude?: number | string | null;
}
export interface CampusRow { team_id: number | string; state: string | null; latitude: number | string | null; longitude: number | string | null }
export interface HometownTeam {
    id: number; name: string; state: string | null;
    /** players whose hometown is known */
    players: number; home: number; homeShare: number | null; nearShare: number | null;
    states: number; international: number; topAway: { state: string; n: number } | null;
}
export interface Hometowns { teams: HometownTeam[]; byState: Map<string, number>; byTeam: Map<number, Map<string, number>>; players: number; international: number }

const degrees = (v: unknown) => numberOrNull(v);
export function milesBetween(a: readonly [number, number], b: readonly [number, number]): number {
    const rad = Math.PI / 180, dLat = (b[0] - a[0]) * rad, dLon = (b[1] - a[1]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * 3958.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}
const American = (country: string | null) => country === null || country === '' || /^(USA|US|United States)$/i.test(country);

export function hometowns(season: number, rows: readonly HometownRow[], campuses: readonly CampusRow[], teams: readonly { team_id: number; name: string }[]): Hometowns {
    const campus = new Map(campuses.map((c) => [Number(c.team_id), c]));
    const named = new Map(teams.map((t) => [Number(t.team_id), t.name]));
    const byState = new Map<string, number>(), byTeam = new Map<number, Map<string, number>>();
    const tally = new Map<number, { placed: number; near: number; abroad: number; all: number }>();
    let players = 0, international = 0;
    for (const r of rows) {
        const id = Number(r.team_id);
        if (!named.has(id)) continue;
        const code = r.birth_place_state?.trim().toUpperCase() ?? '';
        const own = American(r.birth_place_country) && code in STATE_TILES;
        const abroad = !American(r.birth_place_country);
        const t = tally.get(id) ?? { placed: 0, near: 0, abroad: 0, all: 0 };
        tally.set(id, t);
        t.all++;
        const c = campus.get(id);
        const lat = degrees(r.cfbd_home_latitude) ?? degrees(r.home_latitude), lon = degrees(r.cfbd_home_longitude) ?? degrees(r.home_longitude);
        const cLat = degrees(c?.latitude), cLon = degrees(c?.longitude);
        if (lat !== null && lon !== null && cLat !== null && cLon !== null) { t.placed++; if (milesBetween([lat, lon], [cLat, cLon]) <= NEAR_MILES) t.near++; }
        if (abroad) { t.abroad++; international++; players++; continue; }
        if (!own) continue;
        players++;
        byState.set(code, (byState.get(code) ?? 0) + 1);
        const m = byTeam.get(id) ?? new Map<string, number>();
        byTeam.set(id, m.set(code, (m.get(code) ?? 0) + 1));
    }
    const out = [...tally].map(([id, t]): HometownTeam => {
        const m = byTeam.get(id) ?? new Map<string, number>();
        const known = [...m.values()].reduce((a, b) => a + b, 0) + t.abroad;
        const state = campus.get(id)?.state ?? null;
        const home = state ? m.get(state) ?? 0 : 0;
        const away = ranked(m).find(([s]) => s !== state);
        return {
            id, name: named.get(id)!, state, players: known, home,
            homeShare: state && known ? home / known : null,
            nearShare: season >= MILES_FIRST_SEASON && t.all > 0 && t.placed / t.all >= MIN_PLACED ? t.near / t.placed : null,
            states: m.size, international: t.abroad, topAway: away ? { state: away[0], n: away[1] } : null,
        };
    });
    return { teams: out, byState, byTeam, players, international };
}

/** Most first, ties by code. */
export const ranked = (m: ReadonlyMap<string, number>): [string, number][] => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

export type HometownSort = 'home' | 'near' | 'states' | 'international';
export const hometownSort = (raw: string | null, season: number): HometownSort =>
    (raw === 'states' || raw === 'international' || (raw === 'near' && season >= MILES_FIRST_SEASON) ? raw : 'home');
export function sortHometowns(teams: readonly HometownTeam[], key: HometownSort): HometownTeam[] {
    const v = (t: HometownTeam) => (key === 'home' ? t.homeShare : key === 'near' ? t.nearShare : key === 'states' ? t.states : t.international);
    return teams.toSorted((a, b) => (v(b) ?? -1) - (v(a) ?? -1) || a.name.localeCompare(b.name));
}
