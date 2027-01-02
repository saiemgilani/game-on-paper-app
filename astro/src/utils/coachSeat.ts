/**
 * The college hot seat board (/head-coaches/hot-seat, 'cfb-coach-hot-seat'): how often an FBS coach with these results was gone a year later, and
 * the points each part adds. python/tools/fit_coach_hot_seat.py fits the weights, writes static/coach-hot-seat.json with its held-out record, and
 * works out the same inputs, so change both together. Results on the field only: no news, no contract, no buyout. Pure.
 */
import MODEL from '../static/coach-hot-seat.json';
import { coachSlug, measure, tally, type CoachGame, type Tally } from './headCoaches';

/** The coaches' records start in 2004, so a season before this one can't say how long anyone had been on the job. */
export const SEAT_FIRST_SEASON = 2006;
/** What the score did in the seasons it was not fitted on. */
export const SEAT_CHECK = { holdout: MODEL.holdout, gone: MODEL.gone, top: MODEL.top, topGone: MODEL.top_gone.reduce((a, b) => a + b, 0), topOf: MODEL.top * MODEL.top_gone.length } as const;
/** Ten points are one unit of log-odds: seven more points, about twice the odds. */
const POINTS = 10;
const NOW_FLOOR = 8, BEFORE_FLOOR = 12, BEFORE_SEASONS = 2;

export const SEAT_PARTS = ['now', 'rate', 'before', 'years'] as const;
export type SeatPart = (typeof SEAT_PARTS)[number];
/** What came next: still on the job, gone, or head coach of another FBS team. Null while the next season has not started. */
export type SeatNext = 'stayed' | 'gone' | 'moved';
export interface SeatRow {
    team: number; name: string; coach: string; slug: string;
    /** the season on this job: 1 is the first */
    year: number;
    all: Tally; above: number;
    /** points each part adds or takes off, against an average coach's; `total` is their sum */
    parts: Record<SeatPart, number>; total: number; chance: number;
    next: SeatNext | null;
    /** another coach held the team's latest game of the season */
    out: boolean;
}
export const seatSeasons = (all: readonly CoachGame[]): number[] => [...new Set(all.map((g) => g.season))].filter((s) => s >= SEAT_FIRST_SEASON).sort((a, b) => b - a);

const per12 = (games: readonly CoachGame[], floor: number): number => { const m = measure(games); return m ? (12 * m.above) / Math.max(m.games, floor) : 0; };

/** The head coach of each team's first game of the season, unless an interim, the most points first. `interim` counts the teams left out. */
export function seatBoard(all: readonly CoachGame[], season: number): { rows: SeatRow[]; interim: number } {
    const newest = all.reduce((a, g) => Math.max(a, g.season), 0), by = new Map<string, CoachGame[]>(), jobs = new Map<string, Set<number>>();
    for (const g of all) {
        const key = `${g.team}|${g.season}`, own = by.get(key);
        if (own) own.push(g); else by.set(key, [g]);
        if (g.season === season + 1 && !g.interim) jobs.set(g.coach, (jobs.get(g.coach) ?? new Set()).add(g.team));
    }
    const w = MODEL.weights, mean = MODEL.means, rows: SeatRow[] = [];
    let interim = 0;
    for (const games of by.values()) {
        const { team, teamName, coach, season: s } = games[0];
        if (s !== season) continue;
        if (games[0].interim) { interim++; continue; }
        const own = games.filter((g) => g.coach === coach), m = measure(own);
        if (!m) continue;
        let since = season;
        const prior: CoachGame[] = [];
        for (let held = by.get(`${team}|${since - 1}`)?.filter((g) => g.coach === coach); held?.length; held = by.get(`${team}|${since - 1}`)?.filter((g) => g.coach === coach)) {
            since--;
            if (season - since <= BEFORE_SEASONS) prior.push(...held);
        }
        const year = season - since + 1, t = tally(own), x = { now: per12(own, NOW_FLOOR), rate: t.wins / own.length, before: per12(prior, BEFORE_FLOOR), first: Number(year === 1), second: Number(year === 2) };
        const points = (k: keyof typeof x) => POINTS * w[k] * (x[k] - mean[k]);
        const parts = { now: points('now'), rate: points('rate'), before: points('before'), years: points('first') + points('second') };
        const logit = w.intercept + (Object.keys(x) as (keyof typeof x)[]).reduce((a, k) => a + w[k] * x[k], 0), to = jobs.get(coach);
        rows.push({
            team, name: teamName, coach, slug: coachSlug(coach), year, all: t, above: m.above, parts, total: parts.now + parts.rate + parts.before + parts.years, chance: 1 / (1 + Math.exp(-logit)),
            next: season === newest || !by.has(`${team}|${season + 1}`) ? null : to?.has(team) ? 'stayed' : to ? 'moved' : 'gone', out: games[games.length - 1].coach !== coach,
        });
    }
    return { rows: rows.sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)), interim };
}
