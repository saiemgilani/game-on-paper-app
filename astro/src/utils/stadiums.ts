/**
 * College stadiums (/stadiums, 'cfb-stadiums'): each FBS team's home field with its capacity, opening year, elevation, roof and this season's
 * crowds, and where it sits on the map (static/us-states.json). `cfb.team_info` is one row a team with no season, so the page
 * shows the latest season only, and a team that plays somewhere else this season is named with the field it uses.
 */

export interface StadiumRow {
    team_id: number | string; school: string; conference: string | null; venue_id: number | string | null; venue_name: string | null;
    city: string | null; state: string | null; latitude: number | string | null; longitude: number | string | null;
    /** meters, served as text */
    elevation: number | string | null;
    capacity: number | null; year_constructed: number | null; dome: boolean | null;
}
export interface HomeGameRow { game_id: number | string; completed: boolean | null; neutral_site: boolean | null; home_id: number | string; venue_id: number | string | null; venue: string | null; attendance: number | null }

export interface Stadium {
    id: string; name: string; conference: string;
    stadium: string; city: string; state: string;
    /** null when the team has moved to a field our table does not describe yet */
    capacity: number | null; opened: number | null; feet: number | null; indoor: boolean | null;
    /** the average announced crowd at home, null before the first */
    crowd: number | null;
    /** that crowd over the capacity */
    full: number | null;
    x: number; y: number;
}

const FEET = 3.28084;
const rad = (d: number) => (d * Math.PI) / 180;
/** d3's conicEqualArea at scale 1300 for one piece of the map: its parallels, central meridian, center and where the center goes. */
function conic(p0: number, p1: number, meridian: number, center: [number, number], to: [number, number]) {
    const s0 = Math.sin(rad(p0)), n = (s0 + Math.sin(rad(p1))) / 2, c = 1 + s0 * (2 * n - s0), r0 = Math.sqrt(c) / n;
    const raw = (lon: number, lat: number): [number, number] => {
        const r = Math.sqrt(c - 2 * n * Math.sin(rad(lat))) / n;
        return [r * Math.sin(n * rad(lon)), r0 - r * Math.cos(n * rad(lon))];
    };
    const [cx, cy] = raw(...center);
    return (lat: number, lon: number) => {
        const [x, y] = raw(lon - meridian, lat);
        return { x: to[0] + 1300 * (x - cx), y: to[1] - 1300 * (y - cy) };
    };
}
const mainland = conic(29.5, 45.5, -96, [-0.6, 38.7], [487.5, 305]);
const hawaii = conic(8, 18, -157, [-3, 19.9], [487.5 - 0.205 * 1300, 305 + 0.212 * 1300]);
/** Where a place sits on the 975 by 610 canvas of static/us-states.json. No FBS team plays in Alaska. */
export const onMap = (lat: number, lon: number) => (lon < -130 ? hawaii : mainland)(lat, lon);

export function stadiums(rows: readonly StadiumRow[], games: readonly HomeGameRow[]): Stadium[] {
    const home = new Map<string, HomeGameRow[]>();
    for (const g of new Map(games.map((x) => [String(x.game_id), x])).values()) {
        if (g.neutral_site || !g.completed) continue;
        const id = String(g.home_id);
        home.set(id, [...(home.get(id) ?? []), g]);
    }
    return rows.flatMap((r) => {
        const lat = Number(r.latitude), lon = Number(r.longitude);
        if (!r.venue_name || !lat || !lon) return [];
        const id = String(r.team_id), played = home.get(id) ?? [];
        // the field most of this season's home games were on
        const count = new Map<string, number>();
        for (const g of played) count.set(String(g.venue_id), (count.get(String(g.venue_id)) ?? 0) + 1);
        const [used, most] = [...count].sort((a, b) => b[1] - a[1])[0] ?? [];
        const moved = used !== undefined && used !== 'null' && used !== String(r.venue_id) && most! * 2 > played.length;
        const at = moved ? used : String(r.venue_id);
        const crowds = played.filter((g) => String(g.venue_id) === at && Number(g.attendance) > 0).map((g) => Number(g.attendance));
        const crowd = crowds.length ? crowds.reduce((a, b) => a + b, 0) / crowds.length : null;
        const capacity = moved ? null : r.capacity;
        return [{
            id, name: r.school, conference: r.conference ?? 'Independent',
            // our venue table tells two stadiums of one name apart in brackets
            stadium: (moved ? played.find((g) => String(g.venue_id) === used)?.venue ?? r.venue_name : r.venue_name).replace(/ \([^)]*\)$/, ''),
            city: r.city ?? '', state: r.state ?? '',
            capacity, opened: moved ? null : r.year_constructed, indoor: moved ? null : r.dome,
            feet: moved || r.elevation === null || r.elevation === '' ? null : Number(r.elevation) * FEET,
            crowd, full: crowd !== null && capacity ? crowd / capacity : null,
            ...onMap(lat, lon),
        }];
    });
}

export const STADIUM_SORTS = {
    capacity: { label: 'Largest', of: (s: Stadium) => s.capacity },
    crowd: { label: 'Biggest crowds', of: (s: Stadium) => s.crowd },
    full: { label: 'Fullest', of: (s: Stadium) => s.full },
    opened: { label: 'Oldest', of: (s: Stadium) => (s.opened === null ? null : -s.opened) },
    elevation: { label: 'Highest', of: (s: Stadium) => s.feet },
} as const;
export type StadiumSort = keyof typeof STADIUM_SORTS;
/** Best first; a team without the number goes last. */
export function sortStadiums(list: readonly Stadium[], by: StadiumSort): Stadium[] {
    const of = STADIUM_SORTS[by].of;
    return [...list].sort((a, b) => (of(b) ?? -Infinity) - (of(a) ?? -Infinity) || a.name.localeCompare(b.name));
}
