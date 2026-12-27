/**
 * The college territory map (/territory, 'cfb-territory'): every square of static/us-squares.json starts with the nearest FBS stadium's team, and
 * a win over another FBS team takes all the land the loser holds. Land always moves whole, so a holding is a set of home areas.
 */
import squares from '../static/us-squares.json';
import { onMap } from './stadiums';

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

export interface Square { row: number; column: number; x: number; y: number }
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
    squares: Square[];
}
export interface TerritoryBoard { /** a bowl or playoff game is still to come */ bowlsLeft: boolean; step: TerritoryStep; steps: TerritoryStep[]; teams: number; holders: Holder[]; /** this step's, in the order they were played */ captures: Capture[] }

const REGULAR = 2, POST = 3;
/** The insets are moved and Alaska is shrunk, so their nearest stadium is measured from the state's middle instead. */
const INSETS = [
    { inside: (h: Square) => h.y > 450 && h.x < 235, lat: 64.2, lon: -152.5 },
    { inside: (h: Square) => h.y > 510 && h.x >= 235 && h.x < 370, lat: 20.8, lon: -156.3 },
];

export const SQUARE_WIDTH = squares.width;
export const SQUARES: readonly Square[] = squares.rows.flatMap(([row, first, count]) => Array.from({ length: count }, (_, i) => (
    { row, column: first + i, x: (first + i + 0.5) * SQUARE_WIDTH, y: (row + 0.5) * SQUARE_WIDTH })));

const rad = (d: number) => (d * Math.PI) / 180;
/** the angle between two places */
const apart = (a: number, b: number, c: number, d: number) => Math.acos(Math.min(1, Math.sin(rad(a)) * Math.sin(rad(c)) + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.cos(rad(b - d))));

/** Whose home area each square is in: the nearest stadium's. Two teams that share a city split it by stadium. */
export function homeAreas(places: readonly { id: string; lat: number; lon: number }[]): Map<string, Square[]> {
    const nearest = (of: (p: (typeof places)[number]) => number, among = places) => among.reduce((best, p) => (of(p) < of(best) ? p : best));
    const mainland = places.filter((p) => p.lon > -130).map((p) => ({ ...p, ...onMap(p.lat, p.lon) }));
    const insets = INSETS.map((s) => nearest((p) => apart(s.lat, s.lon, p.lat, p.lon)).id);
    const areas = new Map<string, Square[]>(places.map((p) => [p.id, []]));
    for (const h of SQUARES) {
        const inset = INSETS.findIndex((s) => s.inside(h));
        const id = inset >= 0 ? insets[inset] : mainland.reduce((best, p) => ((p.x - h.x) ** 2 + (p.y - h.y) ** 2 < (best.x - h.x) ** 2 + (best.y - h.y) ** 2 ? p : best)).id;
        areas.get(id)!.push(h);
    }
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

    const share = (held: readonly string[]) => held.reduce((n, id) => n + areas.get(id)!.length, 0) / SQUARES.length;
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
        squares: list.flatMap((a) => areas.get(a)!),
    })).sort((a, b) => b.share - a.share || a.name.localeCompare(b.name));
    return { bowlsLeft, step, steps, teams: names.size, holders, captures };
}

const f = (n: number) => String(Math.round(n * 10) / 10);
/** Every square of a holding in one path, a run of neighbors in a row as one box. */
export function squarePath(list: readonly Square[]): string {
    const w = SQUARE_WIDTH, sorted = [...list].sort((a, b) => a.row - b.row || a.column - b.column);
    const runs: { from: Square; count: number }[] = [];
    for (const s of sorted) {
        const last = runs.at(-1);
        if (last && last.from.row === s.row && last.from.column + last.count === s.column) last.count++;
        else runs.push({ from: s, count: 1 });
    }
    return runs.map(({ from, count }) => `M${f(from.x - w / 2)} ${f(from.y - w / 2)}h${f(count * w)}v${f(w)}h${f(-count * w)}z`).join('');
}

const key = (row: number, column: number) => row * 1000 + column;
/** The squares right of and below one: each pair of neighbors is met once. */
const forward = (s: Square): [number, number][] => [[s.row, s.column + 1], [s.row + 1, s.column]];

/** The edges between two holders' land. */
export function borderPath(holders: readonly Holder[]): string {
    const owner = new Map(holders.flatMap((o) => o.squares.map((s) => [key(s.row, s.column), o.id] as const)));
    const w = SQUARE_WIDTH;
    return SQUARES.flatMap((s) => forward(s).flatMap(([r, c], i) => {
        const other = owner.get(key(r, c));
        if (other === undefined || other === owner.get(key(s.row, s.column))) return [];
        return [i === 0 ? `M${f(s.x + w / 2)} ${f(s.y - w / 2)}v${f(w)}` : `M${f(s.x - w / 2)} ${f(s.y + w / 2)}h${f(w)}`];
    })).join('');
}

/** Where a holder's logo goes: the square nearest the middle of each connected piece of `least` squares or more, with the piece's size. */
export function logoSpots(list: readonly Square[], least: number): { x: number; y: number; size: number }[] {
    const left = new Map(list.map((h) => [key(h.row, h.column), h]));
    const out = [];
    for (const start of list) {
        if (!left.delete(key(start.row, start.column))) continue;
        const piece = [start];
        for (let i = 0; i < piece.length; i++) {
            const h = piece[i];
            const back: [number, number][] = [[h.row, h.column - 1], [h.row - 1, h.column]];
            for (const [r, c] of [...forward(h), ...back]) {
                const next = left.get(key(r, c));
                if (next) { left.delete(key(r, c)); piece.push(next); }
            }
        }
        if (piece.length < least) continue;
        const mx = piece.reduce((n, h) => n + h.x, 0) / piece.length, my = piece.reduce((n, h) => n + h.y, 0) / piece.length;
        const mid = piece.reduce((a, b) => (Math.hypot(b.x - mx, b.y - my) < Math.hypot(a.x - mx, a.y - my) ? b : a));
        out.push({ x: mid.x, y: mid.y, size: piece.length });
    }
    return out;
}
