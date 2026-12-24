/**
 * Paths to a conference title game (/conferences/paths, 'cfb-title-paths'): a league's standings once the games left are picked, who the two
 * finalists are, and which results help a team. The same code runs on the server and in the browser.
 *
 * The four leagues here have no divisions since 2024 and send their top two. Ties are broken the way all four begin: head to head, record
 * against common opponents, record against those opponents in the order they finished, then the league record of everyone a team played. Those
 * steps give the real title game in all 12 seasons they can be checked on (2024 to 2026, test/cfbTitlePaths.test.ts). Leagues that turn to a
 * computer rating or a ranking sooner, or still have divisions, came out wrong 5 times in 16 and are left out.
 */
import { winChance, type RatedTeam } from './whatIf';

export const PATH_CONFERENCES = ['ACC', 'Big 12', 'Big Ten', 'SEC'];
export const PATH_FIRST_SEASON = 2024;
/** Seasons drawn: a chance near 50% is good to about 1 point either way. */
export const DRAWS = 2000;

export interface PathGame { id: string; week: number; /** places in `teams` */ home: number; away: number; neutral: boolean; /** the home team's chance */ chance: number; /** true: the home team won. null: not played yet */ actual: boolean | null }
export interface PathBoard { conference: string; week: number; teams: RatedTeam[]; /** over by `week` */ over: PathGame[]; open: PathGame[]; finalists: [string, string] | null }
export type Step = 'record' | 'head to head' | 'common opponents' | "opponents' record" | 'unbroken';
export interface Place { team: number; wins: number; losses: number; by: Step }

const bits = (m: number): number => { let n = 0; for (let x = m; x; x &= x - 1) n++; return n; };
/** Two shares of games, compared whole. */
const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

/** `beat[t]` and `lost[t]` are the teams a team beat and lost to, one bit each: two teams meet once at most in a regular season. */
function best(tied: number[], beat: readonly number[], lost: readonly number[], n: number): { team: number; by: Step } {
    if (tied.length === 1) return { team: tied[0], by: 'record' };
    const mask = tied.reduce((m, t) => m | (1 << t), 0);
    const share = (t: number, among: number) => { const w = bits(beat[t] & among), l = bits(lost[t] & among); return w + l ? w / (w + l) : 0; };
    const again = (left: number[], by: Step) => (left.length === 1 ? { team: left[0], by } : best(left, beat, lost, n));
    const top = (value: (t: number) => number): number[] => { const v = tied.map(value), m = Math.max(...v); return tied.filter((_, i) => near(v[i], m)); };
    // head to head, when every pair has met, or one team beat or lost to all the others
    if (tied.every((t) => ((beat[t] | lost[t]) & mask) === (mask & ~(1 << t)))) {
        const left = top((t) => share(t, mask));
        if (left.length < tied.length) return again(left, 'head to head');
    } else {
        const swept = tied.find((t) => (beat[t] & mask) === (mask & ~(1 << t)));
        if (swept !== undefined) return { team: swept, by: 'head to head' };
        const left = tied.filter((t) => (lost[t] & mask) !== (mask & ~(1 << t)));
        if (left.length < tied.length) return again(left, 'head to head');
    }
    const common = tied.reduce((m, t) => m & (beat[t] | lost[t]), ~mask);
    if (common) {
        const left = top((t) => share(t, common));
        if (left.length < tied.length) return again(left, 'common opponents');
        const all = (1 << n) - 1;
        const finish = Array.from({ length: n }, (_, t) => t).filter((t) => common & (1 << t)).map((t) => ({ t, v: share(t, all) })).sort((a, b) => b.v - a.v);
        for (let i = 0; i < finish.length;) {
            let group = 0;
            const v = finish[i].v;
            for (; i < finish.length && near(finish[i].v, v); i++) group |= 1 << finish[i].t;
            const kept = top((t) => share(t, group));
            if (kept.length < tied.length) return again(kept, 'common opponents');
        }
    }
    const left = top((t) => {
        let w = 0, l = 0;
        for (let o = 0; o < n; o++) if ((beat[t] | lost[t]) & (1 << o)) { w += bits(beat[o]); l += bits(lost[o]); }
        return w + l ? w / (w + l) : 0;
    });
    return left.length < tied.length ? again(left, "opponents' record") : { team: tied[0], by: 'unbroken' };
}

/** The league in order. `count` stops after that many places, for the draws. A tie the steps can't break goes to the first team listed, the better rated. */
export function standings(n: number, results: readonly (readonly [winner: number, loser: number])[], count = n): Place[] {
    const beat = new Array<number>(n).fill(0), lost = new Array<number>(n).fill(0);
    for (const [w, l] of results) { beat[w] |= 1 << l; lost[l] |= 1 << w; }
    const share = beat.map((b, t) => { const w = bits(b), l = bits(lost[t]); return w + l ? w / (w + l) : 0; });
    const left = Array.from({ length: n }, (_, t) => t);
    const out: Place[] = [];
    while (left.length && out.length < count) {
        const m = Math.max(...left.map((t) => share[t]));
        const { team, by } = best(left.filter((t) => near(share[t], m)), beat, lost, n);
        out.push({ team, by, wins: bits(beat[team]), losses: bits(lost[team]) });
        left.splice(left.indexOf(team), 1);
    }
    return out;
}

/** The reader's results by game id: true for the home team. */
export type PathPicks = Record<string, boolean>;
export interface PathOdds { /** each team's chance of the title game */ title: number[]; /** by open game, each team's chance after a home win and after an away win; null when that result was never drawn */ after: Record<string, [number[] | null, number[] | null]> }

/** A small seeded generator (mulberry32), so the same picks always give the same chances. */
function random(seed: number): () => number {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const settled = (board: PathBoard, picks: PathPicks): [number, number][] => [
    ...board.over.map((g): [number, number] => (g.actual ? [g.home, g.away] : [g.away, g.home])),
    ...board.open.filter((g) => g.id in picks).map((g): [number, number] => (picks[g.id] ? [g.home, g.away] : [g.away, g.home])),
];
export const pickedStandings = (board: PathBoard, picks: PathPicks): Place[] => standings(board.teams.length, settled(board, picks));

/** Every game still open is drawn by its chance, DRAWS times. */
export function pathOdds(board: PathBoard, picks: PathPicks, draws = DRAWS): PathOdds {
    const n = board.teams.length, fixed = settled(board, picks), left = board.open.filter((g) => !(g.id in picks));
    const runs = left.length ? draws : 1;
    const next = random(20240831);
    const title = new Array<number>(n).fill(0);
    const seen = left.map(() => [0, 0]), hits = left.map(() => [new Array<number>(n).fill(0), new Array<number>(n).fill(0)]);
    for (let run = 0; run < runs; run++) {
        const won = left.map((g) => next() < g.chance);
        const two = standings(n, [...fixed, ...left.map((g, i): [number, number] => (won[i] ? [g.home, g.away] : [g.away, g.home]))], 2);
        for (const { team } of two) title[team]++;
        won.forEach((w, i) => { const s = w ? 0 : 1; seen[i][s]++; for (const { team } of two) hits[i][s][team]++; });
    }
    return {
        title: title.map((t) => t / runs),
        after: Object.fromEntries(left.map((g, i) => [g.id, [0, 1].map((s) => (seen[i][s] ? hits[i][s].map((h) => h / seen[i][s]) : null)) as [number[] | null, number[] | null]])),
    };
}

export interface PathScheduleRow {
    game_id: number | string; week: number | null; season_type_id: number | null; start_date: string | null; completed: boolean | null; neutral_site: boolean | null; notes: string | null; conference_game?: boolean | null;
    home_id: number | string | null; home_conference?: string | null; home_points: number | null; away_id: number | string | null; away_conference?: string | null; away_points: number | null;
}
const DAY_MS = 86_400_000;
/** A league after a week: ratings, games over and games left. Null when the league has no such games. */
export function pathBoard(rows: readonly PathScheduleRow[], ratings: ReadonlyMap<number, readonly RatedTeam[]>, conference: string, asked: number | null, now: number): { board: PathBoard; weeks: number[] } | null {
    const mine = rows.filter((r) => r.season_type_id === 2 && r.week !== null && r.start_date && r.home_conference === conference && r.away_conference === conference
        && (r.completed ? Number(r.home_points) !== Number(r.away_points) : Date.parse(r.start_date) > now - DAY_MS));
    const titleGame = mine.find((r) => /championship/i.test(r.notes ?? ''));
    const games = mine.filter((r) => r !== titleGame && r.conference_game);
    if (!games.length) return null;
    const last = Math.max(...games.map((r) => Number(r.week)));
    // weeks with a rating and something still to play after them
    const weeks = [...ratings.keys()].filter((w) => w >= 5 && w < last).sort((a, b) => b - a);
    if (!weeks.length) return null;
    // a finished season opens with its last three weeks to play; one still going, on its newest week
    const over = games.every((r) => r.completed);
    const week = asked !== null && weeks.includes(asked) ? asked : over ? weeks.find((w) => w <= last - 3) ?? weeks[0] : weeks[0];
    const inLeague = new Set(games.flatMap((r) => [String(r.home_id), String(r.away_id)]));
    // best rated first, which is also how a tie the steps can't break is settled
    const teams = ratings.get(week)!.filter((t) => inLeague.has(t.id)).sort((a, b) => b.rating - a.rating);
    const place = new Map(teams.map((t, i) => [t.id, i]));
    if (place.size !== inLeague.size) return null;
    const all = games.map((r): PathGame => {
        const home = place.get(String(r.home_id))!, away = place.get(String(r.away_id))!;
        return { id: String(r.game_id), week: Number(r.week), home, away, neutral: Boolean(r.neutral_site), chance: winChance(teams[home].rating, teams[away].rating, r.neutral_site ? 'neutral' : 'home'), actual: r.completed ? Number(r.home_points) > Number(r.away_points) : null };
    }).sort((a, b) => a.week - b.week || Number(a.id) - Number(b.id));
    const isOver = (g: PathGame) => g.week <= week && g.actual !== null;
    return { weeks, board: { conference, week, teams, over: all.filter(isOver), open: all.filter((g) => !isOver(g)), finalists: titleGame ? [String(titleGame.home_id), String(titleGame.away_id)] : null } };
}

/** Picks as one letter a game: h, a or - for open. */
export const encodePaths = (board: PathBoard, picks: PathPicks): string => board.open.map((g) => (g.id in picks ? (picks[g.id] ? 'h' : 'a') : '-')).join('');
export function decodePaths(board: PathBoard, text: string | null): PathPicks {
    if (!text || text.length !== board.open.length || !/^[ha-]+$/.test(text)) return {};
    return Object.fromEntries(board.open.flatMap((g, i) => (text[i] === '-' ? [] : [[g.id, text[i] === 'h']])));
}
