/**
 * College rivalries (/rivalries, 'cfb-rivalries'): the ones with a name or a trophy, each with its record, run and last result.
 * static/cfb-rivalries.json holds the list and every meeting through its `through` season (python/tools/build_cfb_rivalries.py); the page
 * adds the seasons since from the schedule.
 */

export interface RivalryScheduleRow { game_id: number | string; start_date: string | null; completed: boolean | null; home_id: number | string | null; away_id: number | string | null; home_points: number | null; away_points: number | null }

/** [season, a's points, b's points, game id] */
export type Meeting = [number, number, number, number];
export interface RivalryEntry { name: string | null; trophy: string | null; a: number; b: number; first: number | null; games: Meeting[] }

export interface Rivalry {
    name: string | null; trophy: string | null; a: string; b: string;
    /** the first meeting ever */
    first: number | null;
    /** a's, since our results start; overtime settles every game since 1996 */
    wins: number; losses: number;
    /** the winner of the last meeting, and how many it has won in a row */
    holder: { id: string; run: number } | null;
    last: { season: number; id: string; score: [number, number] } | null;
    /** this season's meeting still to come */
    next: { id: string; date: string } | null;
}

const DAY = 86_400_000;
export function rivalries(list: readonly RivalryEntry[], later: readonly { season: number; rows: readonly RivalryScheduleRow[] }[], now: number): Rivalry[] {
    const added = new Map<string, { games: Meeting[]; next: Rivalry['next']; at: number }>();
    const key = (x: string, y: string) => [x, y].sort().join('-');
    const wanted = new Set(list.map((r) => key(String(r.a), String(r.b))));
    for (const { season, rows } of [...later].sort((x, y) => x.season - y.season)) {
        for (const r of [...rows].sort((x, y) => String(x.start_date).localeCompare(String(y.start_date)))) {
            const home = String(r.home_id), k = key(home, String(r.away_id));
            if (!wanted.has(k)) continue;
            const held = added.get(k) ?? { games: [], next: null, at: -Infinity }, at = Date.parse(String(r.start_date));
            added.set(k, held);
            if (!r.completed) {
                // the earliest one: a pair can meet again for a title. A canceled game stays unplayed in the table after its day
                if (at >= now - DAY) held.next ??= { id: String(r.game_id), date: String(r.start_date) };
                continue;
            }
            const h = Number(r.home_points), w = Number(r.away_points);
            // a canceled game is 0-0, and a few games are in the table twice, a day apart at most
            if (h + w === 0 || at - held.at <= DAY) continue;
            held.at = at;
            held.games.push(home === k.split('-')[0] ? [season, h, w, Number(r.game_id)] : [season, w, h, Number(r.game_id)]);
        }
    }
    return list.map((r) => {
        const a = String(r.a), b = String(r.b), k = key(a, b), more = added.get(k);
        const flip = k.split('-')[0] !== a;
        const games: Meeting[] = [...r.games, ...(more?.games ?? []).map(([s, x, y, id]): Meeting => (flip ? [s, y, x, id] : [s, x, y, id]))];
        const won = games.map(([, x, y]) => x > y), last = games.at(-1);
        const wins = won.filter(Boolean).length;
        return {
            name: r.name, trophy: r.trophy, a, b, first: r.first, wins, losses: won.length - wins,
            holder: last ? { id: won.at(-1) ? a : b, run: won.length - 1 - won.lastIndexOf(!won.at(-1)) } : null,
            last: last ? { season: last[0], id: String(last[3]), score: [last[1], last[2]] } : null,
            next: more?.next ?? null,
        };
    });
}

export const RIVALRY_SORTS = {
    name: 'By name', close: 'Closest since 2001', run: 'Longest current run', old: 'Oldest',
} as const;
export type RivalrySort = keyof typeof RIVALRY_SORTS;
export function sortRivalries(list: readonly Rivalry[], by: RivalrySort, title: (r: Rivalry) => string): Rivalry[] {
    const n = (r: Rivalry) => r.wins + r.losses;
    const order: Record<RivalrySort, (x: Rivalry, y: Rivalry) => number> = {
        name: () => 0,
        // the smallest gap in wins, and among those the most games; ten games at least
        close: (x, y) => Number(n(x) < 10) - Number(n(y) < 10) || Math.abs(x.wins - x.losses) - Math.abs(y.wins - y.losses) || n(y) - n(x),
        run: (x, y) => (y.holder?.run ?? 0) - (x.holder?.run ?? 0),
        old: (x, y) => (x.first ?? Infinity) - (y.first ?? Infinity),
    };
    const alphabet = (r: Rivalry) => title(r).replace(/^The /, '');
    return [...list].sort((x, y) => order[by](x, y) || alphabet(x).localeCompare(alphabet(y)));
}
