/**
 * The college territory map (/territory, 'cfb-territory'): every county starts with the nearest FBS stadium's team, and a win over another FBS team
 * takes all the land the loser holds. Land always moves whole, so a holding is a set of home areas. static/us-counties.json is
 * python/tools/build_county_map.py's, from us-atlas (ISC license) and the Census Bureau's county boundaries. It is read on the server only: a page
 * carries the outline of each holding, never the counties inside it.
 */
import file from '../static/us-counties.json?raw';

export const TERRITORY_FIRST_SEASON = 2004;
/** The regular season's weeks by number, then the bowls and the playoff as one step. 0 is before the first game. */
export const BOWLS = 'bowls';
export type TerritoryStep = number | typeof BOWLS;

export interface TerritoryGameRow {
    game_id: number | string; week: number | null; season_type_id: number | null; start_date: string | null; completed: boolean | null;
    home_id: number | string; home_team: string; home_points: number | null;
    away_id: number | string; away_team: string; away_points: number | null;
}
export interface TerritoryPlaceRow { team_id: number | string; latitude: number | string | null; longitude: number | string | null; color: string | null }

/** `lat` and `lon` are its middle, and `x` and `y` that middle on the map */
export interface County { fips: string; lat: number; lon: number; x: number; y: number; area: number }
export interface TerritoryTeam { id: string; name: string }
export interface Capture { game: string; winner: TerritoryTeam; loser: TerritoryTeam; score: [number, number]; /** home areas taken */ areas: number; share: number }
export interface Holder {
    id: string; name: string; color: string | null;
    /** the teams whose home areas it holds, its own first */
    areas: TerritoryTeam[];
    /** of the map, 0 to 1 */
    share: number;
    /** against the step before */
    change: number;
    /** places in usMap().counties */
    counties: number[];
}
export interface TerritoryBoard { /** a bowl or playoff game is still to come */ bowlsLeft: boolean; step: TerritoryStep; steps: TerritoryStep[]; teams: number; holders: Holder[]; /** this step's, in the order they were played */ captures: Capture[] }

const REGULAR = 2, POST = 3;

type Line = { from: number; to: number; x: number; y: number; steps: number[] };
interface Border { a: number; b: number; along: Line; against: Line }
interface UsMap { width: number; height: number; counties: County[]; /** what the counties' areas add up to */ land: number; borders: Border[]; /** by county */ neighbors: number[][] }

function readMap(): UsMap {
    const { width, height, counties: rows, borders: lines } = JSON.parse(file) as { width: number; height: number; counties: [string, number, number, number, number, number][]; borders: number[][] };
    const counties = rows.map(([fips, lat, lon, x, y, area]) => ({ fips, lat, lon, x, y, area }));
    const spot = (x: number, y: number) => y * (width + 1) + x;
    const borders = lines.map(([a, b, x, y, ...steps]) => {
        let ex = x, ey = y;
        const back: number[] = [];
        for (let i = 0; i < steps.length; i += 2) { ex += steps[i]; ey += steps[i + 1]; }
        for (let i = steps.length - 2; i >= 0; i -= 2) back.push(-steps[i], -steps[i + 1]);
        const from = spot(x, y), to = spot(ex, ey);
        return { a, b, along: { from, to, x, y, steps }, against: { from: to, to: from, x: ex, y: ey, steps: back } };
    });
    const neighbors = counties.map((): number[] => []);
    const join = (a: number, b: number) => { neighbors[a].push(b); neighbors[b].push(a); };
    for (const { a, b } of borders) if (a >= 0 && b >= 0) join(a, b);
    // an island county goes with the nearest one of its state, or Hawaii is five specks with no logo
    counties.forEach((c, n) => {
        if (neighbors[n].length) return;
        const far = (o: number) => Math.hypot(counties[o].x - c.x, counties[o].y - c.y);
        join(n, counties.flatMap((o, i) => (i !== n && state(o) === state(c) ? [i] : [])).reduce((a, b) => (far(b) < far(a) ? b : a)));
    });
    return { width, height, counties, land: counties.reduce((n, c) => n + c.area, 0), borders, neighbors };
}
const state = (c: County) => c.fips.slice(0, 2);
let read: UsMap | undefined;
/** Read on first use: other pages load this module too. */
export const usMap = () => (read ??= readMap());

const rad = (d: number) => (d * Math.PI) / 180;
/** a place as a point on a ball: the nearer two places are, the larger the product of their points */
const point = ({ lat, lon }: { lat: number; lon: number }) => [Math.cos(rad(lat)) * Math.cos(rad(lon)), Math.cos(rad(lat)) * Math.sin(rad(lon)), Math.sin(rad(lat))];

/** Whose home area each county is in: the stadium nearest its middle, by great circle. */
export function homeAreas(places: readonly { id: string; lat: number; lon: number }[]): Map<string, number[]> {
    const stadiums = places.map((p) => ({ id: p.id, at: point(p) }));
    const areas = new Map<string, number[]>(places.map((p) => [p.id, []]));
    usMap().counties.forEach((county, n) => {
        const [x, y, z] = point(county);
        let id = '', most = -Infinity;
        for (const s of stadiums) {
            const near = s.at[0] * x + s.at[1] * y + s.at[2] * z;
            if (near > most) [most, id] = [near, s.id];
        }
        areas.get(id)!.push(n);
    });
    return areas;
}

/** Null when the season has no schedule yet. `asked` is a step's name; anything else is the newest. */
export function territory(rows: readonly TerritoryGameRow[], places: readonly TerritoryPlaceRow[], asked: string | null): TerritoryBoard | null {
    const names = new Map<string, string>();
    for (const g of rows) { names.set(String(g.home_id), g.home_team); names.set(String(g.away_id), g.away_team); }
    if (!names.size) return null;
    const at = new Map(places.map((p) => [String(p.team_id), p]));
    const areas = homeAreas([...names].map(([id, name]) => {
        const p = at.get(id), lat = Number(p?.latitude), lon = Number(p?.longitude);
        // a team left out would hand its land to a neighbor without a word
        if (!lat || !lon) throw new Error(`no stadium for ${name}`);
        return { id, lat, lon };
    }));
    const stepOf = (g: TerritoryGameRow): TerritoryStep => (g.season_type_id === POST ? BOWLS : Number(g.week));
    const games = rows.filter((g) => g.completed && g.start_date && (g.season_type_id === POST || (g.season_type_id === REGULAR && g.week !== null))
        && g.home_points !== null && g.away_points !== null && Number(g.home_points) !== Number(g.away_points))
        .sort((a, b) => Date.parse(a.start_date!) - Date.parse(b.start_date!) || Number(a.game_id) - Number(b.game_id));
    const played = new Set(games.map(stepOf));
    const steps: TerritoryStep[] = [0, ...[...played].filter((s) => s !== BOWLS).sort((a, b) => Number(a) - Number(b)), ...(played.has(BOWLS) ? [BOWLS] as const : [])];
    const step = steps.find((s) => String(s) === asked) ?? steps.at(-1)!;

    // a canceled bowl never completes, but games were played after it
    const last = Date.parse(games.at(-1)?.start_date ?? '');
    const bowlsLeft = rows.some((g) => g.season_type_id === POST && !g.completed && Date.parse(String(g.start_date)) > last);

    const { counties, land } = usMap();
    const sizes = new Map([...areas].map(([id, list]) => [id, list.reduce((n, c) => n + counties[c].area, 0) / land]));
    const share = (held: readonly string[]) => held.reduce((n, id) => n + sizes.get(id)!, 0);
    const team = (id: string): TerritoryTeam => ({ id, name: names.get(id)! });
    const held = new Map([...names.keys()].map((id) => [id, [id]]));
    const before = new Map<string, number>(), captures: Capture[] = [];
    // a game moved to another week keeps the week it was scheduled in, so steps are cut by place in the list, not by date
    const done = steps.slice(0, steps.indexOf(step) + 1);
    const order = done.flatMap((s) => (s === 0 ? [] : games.filter((g) => stepOf(g) === s)));
    const mark = () => { for (const [id, list] of held) before.set(id, share(list)); };
    let marked = false;
    for (const g of order) {
        const now = stepOf(g) === step;
        if (now && !marked) { mark(); marked = true; }
        const homeWon = Number(g.home_points) > Number(g.away_points);
        const [winner, loser] = homeWon ? [String(g.home_id), String(g.away_id)] : [String(g.away_id), String(g.home_id)];
        const taken = held.get(loser)!;
        if (!taken.length) continue;
        held.set(winner, [...held.get(winner)!, ...taken]);
        held.set(loser, []);
        const points = [Number(g.home_points), Number(g.away_points)].sort((a, b) => b - a) as [number, number];
        if (now) captures.push({ game: String(g.game_id), winner: team(winner), loser: team(loser), score: points, areas: taken.length, share: share(taken) });
    }
    if (!marked) mark();
    const holders = [...held].filter(([, list]) => list.length).map(([id, list]): Holder => ({
        ...team(id), color: at.get(id)!.color,
        areas: [...list].sort((a, b) => Number(b === id) - Number(a === id) || names.get(a)!.localeCompare(names.get(b)!)).map(team),
        share: share(list), change: share(list) - before.get(id)!,
        counties: list.flatMap((a) => areas.get(a)!),
    })).sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
    return { bowlsLeft, step, steps, teams: names.size, holders, captures };
}

/** Lines joined end to end where one starts at another's end, as one path. */
function joined(lines: readonly Line[]): string {
    const starts = new Map<number, Line[]>();
    for (const l of lines) starts.set(l.from, [...(starts.get(l.from) ?? []), l]);
    const used = new Set<Line>();
    let d = '';
    for (const first of lines) {
        if (used.has(first)) continue;
        d += `M${first.x} ${first.y}l`;
        const steps: number[] = [];
        for (let l: Line | undefined = first; l; l = starts.get(l.to)?.find((n) => !used.has(n))) {
            used.add(l);
            steps.push(...l.steps);
        }
        // a minus sign separates two numbers by itself
        d += steps.map((n, i) => (i && n >= 0 ? ` ${n}` : n)).join('');
    }
    return d;
}

/** The outline of each holding by holder, and the state lines inside them: every line of the map but the counties'. */
export function mapPaths(holders: readonly Holder[]): { land: Map<string, string>; states: string } {
    const { counties, borders } = usMap(), owner = Array<string>(counties.length);
    for (const h of holders) for (const c of h.counties) owner[c] = h.id;
    const edges = new Map<string, Line[]>(holders.map((h) => [h.id, []])), states: Line[] = [];
    for (const { a, b, along, against } of borders) {
        if (owner[a] !== owner[b]) {
            if (a >= 0) edges.get(owner[a])!.push(along);
            if (b >= 0) edges.get(owner[b])!.push(against);
        } else if (a >= 0 && b >= 0 && state(counties[a]) !== state(counties[b])) states.push(along);
    }
    return { land: new Map([...edges].map(([id, lines]) => [id, joined(lines)])), states: joined(states) };
}

/** Where a holder's logo goes: the county nearest the middle of each connected piece of at least `least` of the map, with the piece's share. */
export function logoSpots(list: readonly number[], least: number): { x: number; y: number; share: number }[] {
    const { counties, land, neighbors } = usMap(), left = new Set(list), out = [];
    for (const start of list) {
        if (!left.delete(start)) continue;
        const piece = [start];
        for (let i = 0; i < piece.length; i++) for (const n of neighbors[piece[i]]) if (left.delete(n)) piece.push(n);
        const on = piece.map((c) => counties[c]), area = on.reduce((n, c) => n + c.area, 0);
        if (area / land < least) continue;
        const mx = on.reduce((n, c) => n + c.x * c.area, 0) / area, my = on.reduce((n, c) => n + c.y * c.area, 0) / area;
        const { x, y } = on.reduce((a, b) => (Math.hypot(b.x - mx, b.y - my) < Math.hypot(a.x - mx, a.y - my) ? b : a));
        out.push({ x, y, share: area / land });
    }
    return out;
}
