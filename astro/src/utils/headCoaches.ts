/**
 * College head coaches game by game (/head-coaches, 'cfb-coach-wins', 'cfb-coach-records', 'cfb-coach-compare', 'cfb-coach-recent'): each FBS team's games go
 * to the head coach on the sideline, and each game carries the chance an average coach would win it with that talent against that opponent.
 * python/tools/fit_coach_expected_wins.py fits that chance and writes static/coach-expected-wins.json with its held-out record; `coachGames` repeats the
 * script's inputs, so change both together. Pure; resources/headCoaches.ts reads.
 */
import MODEL from '../static/coach-expected-wins.json';

/** The first season with a head coach for every FBS game. */
export const COACH_FIRST_SEASON = 2004;
/** What the fit scored on the seasons it was not fitted on. */
export const EXPECTED_WINS_CHECK = { train: MODEL.train, holdout: MODEL.holdout, games: MODEL.holdout_n, favoredWon: MODEL.favored_won } as const;
/** About two seasons: fewer games than this and wins above expected say little about a coach. */
export const CAREER_MIN_GAMES = 24;
export const SEASON_MIN_GAMES = 8;
/** Games each of two coaches in a row needs at a school before the second is set against the first. */
export const BEFORE_MIN_GAMES = 8;
/** Games a coach needs with more talent than the opponent, or with less, before that split is shown. */
export const SPLIT_MIN_GAMES = 8;
export const RECENT_SEASONS = 3;
export const COMPARE_MAX = 4;

type Id = number | string;
export interface StintRow {
    season: Id; team_id: Id; coach_name: string | null; stint_order: Id; is_interim: boolean | null; first_game_id: Id; last_game_id: Id;
}
export const STINT_COLUMNS = 'season,team_id,coach_name,stint_order,is_interim,first_game_id,last_game_id';
export interface CoachScheduleRow {
    game_id: Id; season: Id; season_type: string; start_date: string; neutral_site: boolean | null;
    home_id: Id; home_team: string; home_division: string | null; home_points: number | null; home_rank: number | null;
    away_id: Id; away_team: string; away_division: string | null; away_points: number | null; away_rank: number | null;
}
export const COACH_SCHEDULE_COLUMNS = ['game_id', 'season', 'season_type', 'start_date', 'neutral_site',
    ...['home', 'away'].flatMap((s) => [`${s}_id`, `${s}_team`, `${s}_division`, `${s}_points`, `${s}_rank`])].join(',');
export interface CoachTeamTalentRow { season: Id; team_id: Id; talent_composite: number | null }
export interface CoachTeamNetRow { season: Id; team_id: Id; net_adj_epa: number | null }
export interface CoachTables { stints: readonly StintRow[]; games: readonly CoachScheduleRow[]; talent: readonly CoachTeamTalentRow[]; net: readonly CoachTeamNetRow[] }

export interface CoachGame {
    id: number; season: number; date: string; bowl: boolean; coach: string; interim: boolean;
    team: number; teamName: string; points: number; opponent: number; opponentName: string; opponentPoints: number; won: boolean;
    /** 1 at home, -1 away, 0 at a neutral site */
    home: 1 | 0 | -1;
    /** the opponent was in the poll (or, in a playoff game since 2024, seeded) that week */
    ranked: boolean;
    /** the chance an average coach wins this game; null without the team's talent or the opponent's net EPA */
    chance: number | null;
    /** the team had more roster talent than the opponent; null when either is unknown */
    favored: boolean | null;
}

/** Each value less its season's mean, in that season's sample standard deviations. */
function standard(values: ReadonlyMap<number, number>): Map<number, number> {
    const all = [...values.values()];
    if (all.length < 2) return new Map();
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    const sd = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / (all.length - 1));
    return new Map(sd > 0 ? [...values].map(([k, v]) => [k, (v - mean) / sd]) : []);
}

/** The chance the site multiplies out: `talent` and `opponent` are standard scores within the season. An opponent below FBS has no net EPA of its own. */
export function winChance(talent: number, opponent: number, home: number, lower: boolean): number {
    const w = MODEL.weights;
    return 1 / (1 + Math.exp(-(w.intercept + w.talent * talent + w.opponent * (lower ? 0 : opponent) + w.home * home + (lower ? w.lower : 0))));
}

/** Every finished game of an FBS team under a known head coach, oldest first. */
export function coachGames({ stints, games, talent, net }: CoachTables): CoachGame[] {
    const netBy = new Map<number, Map<number, number>>(), talentBy = new Map<number, Map<number, number>>();
    const put = (into: Map<number, Map<number, number>>, season: Id, id: Id, v: number) => {
        const s = Number(season), own = into.get(s);
        if (own) own.set(Number(id), v); else into.set(s, new Map([[Number(id), v]]));
    };
    for (const r of net) if (r.net_adj_epa !== null) put(netBy, r.season, r.team_id, r.net_adj_epa);
    // the standard scores are among the season's teams with results, as the fit's are; a zero talent is a missing one
    for (const r of talent) if (r.talent_composite && netBy.get(Number(r.season))?.has(Number(r.team_id))) put(talentBy, r.season, r.team_id, r.talent_composite);
    const netZ = new Map([...netBy].map(([s, v]) => [s, standard(v)])), talentZ = new Map([...talentBy].map(([s, v]) => [s, standard(v)]));

    // a few games are in the schedule twice under two ids: the lower one stays, and a stint may name either
    const kept = new Map<string, CoachScheduleRow>(), twin = new Map<number, number>();
    // Even a disputed final may delimit a stint. Retain that boundary and
    // exclude only the affected game when assigning credit below.
    const disputed = new Set<number>();
    const finished = games.filter((g) => g.season_type !== 'spring_regular' && g.season_type !== 'spring_postseason');
    for (const g of [...finished].sort((a, b) => Number(a.game_id) - Number(b.game_id))) {
        const [a, b] = [Number(g.home_id), Number(g.away_id)].sort((x, y) => x - y), key = `${a}|${b}|${g.start_date.slice(0, 10)}`;
        const first = kept.get(key);
        if (first) {
            twin.set(Number(g.game_id), Number(first.game_id));
            const sameHome = Number(g.home_id) === Number(first.home_id);
            if (first.home_points !== (sameHome ? g.home_points : g.away_points)
                || first.away_points !== (sameHome ? g.away_points : g.home_points)) disputed.add(Number(first.game_id));
        } else {
            kept.set(key, g);
            const scores = [g.home_points, g.away_points];
            if (g.home_points === g.away_points || scores.some(n => n === null || !Number.isSafeInteger(n) || n < 0))
                disputed.add(Number(g.game_id));
        }
    }
    const byTeam = new Map<string, Omit<CoachGame, 'coach' | 'interim'>[]>();
    for (const g of [...kept.values()].sort((a, b) => a.start_date.localeCompare(b.start_date) || Number(a.game_id) - Number(b.game_id))) {
        const season = Number(g.season);
        for (const [us, them, sign] of [['home', 'away', 1], ['away', 'home', -1]] as const) {
            if (g[`${us}_division`] !== 'fbs') continue;
            const team = Number(g[`${us}_id`]), opponent = Number(g[`${them}_id`]), points = g[`${us}_points`] ?? 0, opponentPoints = g[`${them}_points`] ?? 0;
            const lower = g[`${them}_division`] !== 'fbs', home = g.neutral_site ? 0 : sign;
            const own = talentZ.get(season)?.get(team), theirs = talentZ.get(season)?.get(opponent), rival = netZ.get(season)?.get(opponent);
            const row = {
                id: Number(g.game_id), season, date: g.start_date, bowl: g.season_type === 'postseason', team, teamName: g[`${us}_team`], points, opponent, opponentName: g[`${them}_team`], opponentPoints,
                won: points > opponentPoints, home, ranked: g[`${them}_rank`] !== null,
                chance: own === undefined || (!lower && rival === undefined) ? null : winChance(own, rival ?? 0, home, lower),
                favored: own === undefined ? null : lower ? true : theirs === undefined ? null : own > theirs,
            } as const;
            const key = `${season}|${team}`, list = byTeam.get(key);
            if (list) list.push(row); else byTeam.set(key, [row]);
        }
    }
    // A repeated stint confirms a credit. A conflicting assignment leaves
    // it unresolved regardless of the order in which the stints arrive.
    const credits = new Map<string, CoachGame | null>();
    for (const s of stints) {
        const list = s.coach_name ? byTeam.get(`${Number(s.season)}|${Number(s.team_id)}`) : undefined;
        if (!list) continue;
        const at = (id: Id) => { const n = Number(id), real = twin.get(n) ?? n; return list.findIndex((g) => g.id === real); };
        const from = at(s.first_game_id), to = at(s.last_game_id);
        // a stint whose games are not in the schedule names no game rather than a guessed one
        if (from < 0 || to < from) continue;
        for (const g of list.slice(from, to + 1)) {
            if (disputed.has(g.id)) continue;
            const key = g.id + '/' + g.team;
            const prior = credits.get(key);
            const interim = s.is_interim === true;
            if (prior === undefined) credits.set(key, { ...g, coach: s.coach_name!, interim });
            else if (prior && (prior.coach !== s.coach_name || prior.interim !== interim)) credits.set(key, null);
        }
    }
    const out = [...credits.values()].filter((row): row is CoachGame => row !== null);
    return out.sort((a, b) => a.date.localeCompare(b.date) || a.id - b.id || a.team - b.team);
}

export const coachSlug = (name: string): string => name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export interface Tally { wins: number; losses: number }
export function tally(games: readonly CoachGame[]): Tally {
    const wins = games.filter((g) => g.won).length;
    return { wins, losses: games.length - wins };
}
export const winRate = (t: Tally): number => (t.wins + t.losses ? t.wins / (t.wins + t.losses) : 0);
export const record = (t: Tally): string => `${t.wins}-${t.losses}`;
/** One decimal with its sign: +1.4, -0.3, 0.0. */
export const signed = (v: number): string => { const t = Math.abs(v).toFixed(1); return `${t === '0.0' ? '' : v > 0 ? '+' : '-'}${t}`; };
/** 2022, or 2022-26. */
export const seasonSpan = (from: number, to: number): string => (from === to ? `${from}` : `${from}-${String(to).slice(2)}`);
/** The games with a chance: their record, the wins expected of an average coach, and the wins above that. */
export interface Measure extends Tally { games: number; expected: number; above: number; per12: number }
export function measure(games: readonly CoachGame[]): Measure | null {
    const held = games.filter((g) => g.chance !== null);
    if (!held.length) return null;
    const t = tally(held), expected = held.reduce((a, g) => a + g.chance!, 0), above = t.wins - expected;
    return { ...t, games: held.length, expected, above, per12: (above / held.length) * 12 };
}

const groupBy = <T, K>(rows: readonly T[], key: (r: T) => K): Map<K, T[]> => {
    const out = new Map<K, T[]>();
    for (const r of rows) { const k = key(r), own = out.get(k); if (own) own.push(r); else out.set(k, [r]); }
    return out;
};

/** One unbroken run of a coach at a school, oldest game first. */
export interface Tenure { team: number; name: string; from: number; to: number; games: CoachGame[] }
function tenures(games: readonly CoachGame[]): Tenure[] {
    const out: Tenure[] = [];
    for (const g of games) {
        const last = out[out.length - 1];
        if (last && last.team === g.team && g.season - last.to <= 1) { last.to = g.season; last.name = g.teamName; last.games.push(g); }
        else out.push({ team: g.team, name: g.teamName, from: g.season, to: g.season, games: [g] });
    }
    return out;
}

/** A coach's wins above expected per 12 games at a school, less those of the coach before. */
export interface Before { team: number; from: number; coach: string; games: number; own: number; theirs: number; gap: number }
/** Each coach's jobs that had a coach before them. Interim games count for neither side. */
export function beforeThem(all: readonly CoachGame[]): Map<string, Before[]> {
    const out = new Map<string, Before[]>();
    for (const [team, games] of groupBy(all.filter((g) => !g.interim), (g) => g.team)) {
        const runs: { coach: string; games: CoachGame[] }[] = [];
        for (const g of games) { const last = runs[runs.length - 1]; if (last?.coach === g.coach) last.games.push(g); else runs.push({ coach: g.coach, games: [g] }); }
        let previous: { coach: string; per12: number } | null = null;
        for (const r of runs) {
            const m = measure(r.games);
            if (!m || m.games < BEFORE_MIN_GAMES) continue;
            if (previous) {
                const own = out.get(r.coach) ?? [];
                own.push({ team, from: r.games[0].season, coach: previous.coach, games: m.games, own: m.per12, theirs: previous.per12, gap: m.per12 - previous.per12 });
                out.set(r.coach, own);
            }
            previous = { coach: r.coach, per12: m.per12 };
        }
    }
    return out;
}
const weighted = (rows: readonly Before[] | undefined): number | null => (rows?.length ? rows.reduce((a, r) => a + r.gap * r.games, 0) / rows.reduce((a, r) => a + r.games, 0) : null);

export interface CoachStop { team: number; name: string; from: number; to: number }
/** Newest first. */
const stopsOf = (games: readonly CoachGame[]): CoachStop[] => tenures(games).map(({ team, name, from, to }) => ({ team, name, from, to })).reverse();

/** The coach of each team's latest game in the newest season held. */
export function latestCoaches(all: readonly CoachGame[]): Map<number, CoachGame> {
    const newest = all.reduce((a, g) => Math.max(a, g.season), 0), out = new Map<number, CoachGame>();
    for (const g of all) if (g.season === newest) out.set(g.team, g);
    return out;
}
export const coachSeasons = (all: readonly CoachGame[]): number[] => [...new Set(all.map((g) => g.season))].sort((a, b) => b - a);

const split = (games: readonly CoachGame[], favored: boolean): Measure | null => { const m = measure(games.filter((g) => g.favored === favored)); return m && m.games >= SPLIT_MIN_GAMES ? m : null; };
export interface AboveRow { coach: string; slug: string; current: boolean; stops: CoachStop[]; measure: Measure; more: Measure | null; less: Measure | null; before: number | null }
export type AboveSort = 'total' | 'rate';
/** Wins above expected over careers (`season` null) or in one season, the most in all or the most per 12 games first. */
export function aboveBoard(all: readonly CoachGame[], season: number | null, sort: AboveSort = 'total'): AboveRow[] {
    const min = season === null ? CAREER_MIN_GAMES : SEASON_MIN_GAMES, before = season === null ? beforeThem(all) : null;
    const current = new Set([...latestCoaches(all).values()].map((g) => g.coach));
    return [...groupBy(season === null ? all : all.filter((g) => g.season === season), (g) => g.coach)].flatMap(([coach, games]): AboveRow[] => {
        const m = measure(games);
        if (!m || m.games < min) return [];
        return [{ coach, slug: coachSlug(coach), current: current.has(coach), stops: stopsOf(games), measure: m, more: split(games, true), less: split(games, false), before: weighted(before?.get(coach)) }];
    }).sort((a, b) => (sort === 'rate' ? b.measure.per12 - a.measure.per12 : b.measure.above - a.measure.above) || a.coach.localeCompare(b.coach));
}

/** The records board's orders, one a number column. Vs. ranked and bowls go by wins, so they need no floor of games. */
export const LEADER_SORTS = { wins: 'Wins', losses: 'Losses', rate: 'Win rate', seasons: 'Seasons', ranked: 'Wins vs. ranked', bowls: 'Bowl wins' } as const;
export type LeaderSort = keyof typeof LEADER_SORTS;
export const leaderSort = (raw: string | null): LeaderSort => (raw !== null && Object.hasOwn(LEADER_SORTS, raw) ? raw as LeaderSort : 'wins');
export interface LeaderFilter { from: number; to: number; active: boolean; sort: LeaderSort }
/** Games a coach needs in the span before the win rate is ranked. */
export const RATE_MIN_GAMES = 36;
/** A short span has too few games for the usual floor. */
export const rateFloor = ({ from, to }: Pick<LeaderFilter, 'from' | 'to'>): number => Math.min(RATE_MIN_GAMES, (to - from + 1) * SEASON_MIN_GAMES);
export interface LeaderRow { coach: string; slug: string; current: boolean; stops: CoachStop[]; seasons: number; all: Tally; ranked: Tally; bowls: Tally }
/** Most first; a tie goes to the better rate in that column, then to the better record. */
const byWins = (a: Tally, b: Tally) => b.wins - a.wins || a.losses - b.losses;
const LEADER_ORDER: Record<LeaderSort, (a: LeaderRow, b: LeaderRow) => number> = {
    wins: (a, b) => byWins(a.all, b.all),
    losses: (a, b) => b.all.losses - a.all.losses || a.all.wins - b.all.wins,
    rate: (a, b) => winRate(b.all) - winRate(a.all) || b.all.wins - a.all.wins,
    seasons: (a, b) => b.seasons - a.seasons || byWins(a.all, b.all),
    ranked: (a, b) => byWins(a.ranked, b.ranked) || byWins(a.all, b.all),
    bowls: (a, b) => byWins(a.bowls, b.bowls) || byWins(a.all, b.all),
};
export function leaders(all: readonly CoachGame[], { from, to, active, sort }: LeaderFilter): LeaderRow[] {
    const current = new Set([...latestCoaches(all).values()].map((g) => g.coach)), span = all.filter((g) => g.season >= from && g.season <= to);
    const floor = rateFloor({ from, to });
    return [...groupBy(span, (g) => g.coach)]
        .filter(([coach, games]) => (!active || current.has(coach)) && (sort !== 'rate' || games.length >= floor))
        .map(([coach, games]): LeaderRow => ({
            coach, slug: coachSlug(coach), current: current.has(coach), stops: stopsOf(games), seasons: new Set(games.map((g) => g.season)).size,
            all: tally(games), ranked: tally(games.filter((g) => g.ranked)), bowls: tally(games.filter((g) => g.bowl)),
        }))
        .sort((a, b) => LEADER_ORDER[sort](a, b) || a.coach.localeCompare(b.coach));
}

export interface CareerSeason { season: number; interim: boolean; all: Tally; ranked: Tally; measure: Measure | null; bowls: CoachGame[] }
export interface CareerSchool extends CoachStop { all: Tally; measure: Measure | null; before: Before | null; seasons: CareerSeason[] }
export interface Career { coach: string; slug: string; current: boolean; from: number; to: number; all: Tally; ranked: Tally; bowls: Tally; home: Tally; away: Tally; measure: Measure | null; more: Measure | null; less: Measure | null; schools: CareerSchool[] }
/** One coach by school, newest first, with the seasons under each. Null for a slug no coach has. */
export function career(all: readonly CoachGame[], slug: string): Career | null {
    const games = all.filter((g) => coachSlug(g.coach) === slug);
    if (!games.length) return null;
    const { coach } = games[0], before = beforeThem(all).get(coach) ?? [];
    const schools = tenures(games).map((t): CareerSchool => ({
        team: t.team, name: t.name, from: t.from, to: t.to, all: tally(t.games), measure: measure(t.games),
        before: before.find((b) => b.team === t.team && b.from >= t.from && b.from <= t.to) ?? null,
        seasons: [...groupBy(t.games, (g) => g.season)].map(([season, own]) => ({ season, interim: own.every((g) => g.interim), all: tally(own), ranked: tally(own.filter((g) => g.ranked)), measure: measure(own), bowls: own.filter((g) => g.bowl) })).reverse(),
    })).reverse();
    return {
        coach, slug, current: [...latestCoaches(all).values()].some((g) => g.coach === coach), from: games[0].season, to: games[games.length - 1].season,
        all: tally(games), ranked: tally(games.filter((g) => g.ranked)), bowls: tally(games.filter((g) => g.bowl)), home: tally(games.filter((g) => g.home === 1)), away: tally(games.filter((g) => g.home === -1)),
        measure: measure(games), more: split(games, true), less: split(games, false), schools,
    };
}

export type CompareBy = 'year' | 'season';
export interface CompareCell { season: number; schools: { team: number; name: string }[]; all: Tally; measure: Measure | null }
export interface CompareLine { key: number; cells: (CompareCell | null)[] }
/** One row a season, or a year on the job (a season with a game coached as more than an interim), with a cell a coach. */
export function compareLines(all: readonly CoachGame[], coaches: readonly string[], by: CompareBy): CompareLine[] {
    const columns = coaches.map((coach) => {
        const seasons = [...groupBy(all.filter((g) => g.coach === coach), (g) => g.season)].filter(([, games]) => by === 'season' || games.some((g) => !g.interim));
        return new Map(seasons.map(([season, games], i) => [by === 'season' ? season : i + 1, { season, schools: [...new Map(games.map((g) => [g.team, { team: g.team, name: g.teamName }])).values()], all: tally(games), measure: measure(games) } satisfies CompareCell]));
    });
    const keys = [...new Set(columns.flatMap((c) => [...c.keys()]))].sort((a, b) => (by === 'season' ? b - a : a - b));
    return keys.map((key) => ({ key, cells: columns.map((c) => c.get(key) ?? null) }));
}
/** The picks of a compare URL, by name or slug: known coaches once each, at most four, and how many were left out. */
export function comparePicks(names: readonly string[], all: readonly CoachGame[]): { picks: { coach: string; slug: string }[]; dropped: number } {
    const by = new Map([...new Set(all.map((g) => g.coach))].map((coach) => [coachSlug(coach), coach]));
    const asked = [...new Set(names.map(coachSlug).filter(Boolean))], picks = asked.flatMap((slug) => { const coach = by.get(slug); return coach ? [{ coach, slug }] : []; }).slice(0, COMPARE_MAX);
    return { picks, dropped: asked.length - picks.length };
}
/** Every coach's name and slug by last name, for a select. */
export function coachNames(all: readonly CoachGame[]): { coach: string; slug: string }[] {
    const last = (n: string) => n.replace(/ (Jr|Sr|I{2,3}|IV)\.?$/, '').split(' ').pop()!;
    return [...new Set(all.map((g) => g.coach))].map((coach) => ({ coach, slug: coachSlug(coach) })).sort((a, b) => last(a.coach).localeCompare(last(b.coach)) || a.coach.localeCompare(b.coach));
}

export interface RecentRow { team: number; name: string; coach: string; slug: string; interim: boolean; since: number; all: Tally; measure: Measure; seasons: (CompareCell | null)[] }
/** Each FBS team's latest head coach over the last three seasons on that job, the most wins above expected first. `seasons` runs newest first. */
export function recentBoard(all: readonly CoachGame[]): { seasons: number[]; rows: RecentRow[] } {
    const latest = latestCoaches(all), seasons = coachSeasons(all).slice(0, RECENT_SEASONS), byTeam = groupBy(all, (g) => g.team);
    const rows = [...latest].flatMap(([team, { coach, teamName, interim }]): RecentRow[] => {
        const job = tenures(byTeam.get(team)!.filter((g) => g.coach === coach)).pop()!, games = job.games.filter((g) => seasons.includes(g.season)), m = measure(games);
        if (!m) return [];
        return [{
            team, name: teamName, coach, slug: coachSlug(coach), interim, since: job.from, all: tally(games), measure: m,
            seasons: seasons.map((season) => { const own = games.filter((g) => g.season === season); return own.length ? { season, schools: [{ team, name: teamName }], all: tally(own), measure: measure(own) } : null; }),
        }];
    });
    return { seasons, rows: rows.sort((a, b) => b.measure.above - a.measure.above || a.name.localeCompare(b.name)) };
}
