/**
 * Weekly tendencies (/tendencies, /nfl/tendencies, 'football-weekly-tendencies'): what each offense did, and each defense allowed, in every week of a
 * season, from the two rows a game the team game logs hold. Every rate is recomputed from summed counts, so the season, the last three
 * games and a week with two games in it (college weeks 0 and 1 share a number, as do its playoff rounds) are all per play. Pure.
 */
import { generateColorRampValue, roundNumber } from './misc';

/** One team's offense in one game, the same columns from cfb.adv_team_gamelog and nfl.adv_team. */
export interface TendencyGameRow {
    game_id: number; season_type: number; week: number; team_id: number; team: string;
    passes: number; rushes: number; scrimmage_plays: number; EPA_overall_offense: number; EPA_explosive: number; first_downs_created: number; off_yards: number; rushing_stuff: number;
}
type Count = Exclude<keyof TendencyGameRow, 'game_id' | 'season_type' | 'week' | 'team_id' | 'team'>;
export const TENDENCY_COUNTS: readonly Count[] = ['passes', 'rushes', 'scrimmage_plays', 'EPA_overall_offense', 'EPA_explosive', 'first_downs_created', 'off_yards', 'rushing_stuff'];

export const TENDENCY_STATS = {
    epa: { label: 'EPA/Play', short: 'EPA/Play', top: 'EPA_overall_offense', per: 'scrimmage_plays', digits: 2 },
    pass: { label: 'Pass Rate', short: 'Pass%', top: 'passes', per: 'scrimmage_plays', digits: 0, percent: true, style: true },
    plays: { label: 'Plays/Game', short: 'Plays', top: 'scrimmage_plays', per: 'games', digits: 0, style: true },
    yards: { label: 'Yards/Play', short: 'Yards/Play', top: 'off_yards', per: 'scrimmage_plays', digits: 1 },
    explosive: { label: 'Explosive Play Rate', short: 'Explosive%', top: 'EPA_explosive', per: 'scrimmage_plays', digits: 0, percent: true },
    first: { label: 'First Down Rate', short: '1st Down%', top: 'first_downs_created', per: 'scrimmage_plays', digits: 0, percent: true },
    stuffed: { label: 'Stuffed Run Rate', short: 'Stuffed%', top: 'rushing_stuff', per: 'rushes', digits: 0, percent: true, low: true },
} as const satisfies Record<string, { label: string; short: string; top: Count; per: Count | 'games'; digits: number; percent?: true; /** neither more nor less is better: never shaded */ style?: true; /** the offense wants less of it */ low?: true }>;
export type TendencyStat = keyof typeof TENDENCY_STATS;
export const TENDENCY_KEYS = Object.keys(TENDENCY_STATS) as TendencyStat[];
export type TendencySide = 'offense' | 'defense';
type Spec = { top: Count; per: Count | 'games'; style?: true; low?: true; digits: number; percent?: true };
const spec = (stat: TendencyStat): Spec => TENDENCY_STATS[stat];

/** One team's game: the counts are its own offense's, or with side 'defense' its opponent's. */
export interface TendencyGame { id: number; week: string; order: number; opponent: number; opponentName: string; counts: TendencyGameRow }
export interface TendencyTeam { id: number; name: string; conference: string | null; games: TendencyGame[] }
export interface TendencyWeek { key: string; label: string; title: string }

const POST = 'post', PRO_BOWL = 'Pro Bowl';
/** A postseason round's column head; college bowls and its playoff share one column. */
const ROUND_HEADS: Record<string, string> = { 'Wild Card': 'WC', Divisional: 'DIV', 'Conference Championship': 'CONF', 'Super Bowl': 'SB' };

/**
 * Each listed team's season in order, and the weeks anyone played. `teams` null lists every team in the log; `rounds` names the NFL's postseason
 * weeks (utils/league.ts nflPostseasonWeeks), which are columns of their own. Preseason and all-star games are left out, and a game without
 * exactly two sides is too: one side's defense would be missing.
 */
export function tendencyTeams(rows: readonly TendencyGameRow[], side: TendencySide, teams: ReadonlyMap<number, { name: string; conference: string | null }> | null, rounds: readonly string[] | null = null): { teams: TendencyTeam[]; weeks: TendencyWeek[] } {
    const pairs = new Map<number, TendencyGameRow[]>(), round = (r: TendencyGameRow) => rounds?.[r.week - 1] ?? POST;
    for (const r of rows) if (r.season_type === 2 || (r.season_type === 3 && round(r) !== PRO_BOWL)) pairs.set(r.game_id, [...(pairs.get(r.game_id) ?? []), r]);
    const out = new Map<number, TendencyTeam>(), weeks = new Map<string, number>();
    for (const pair of pairs.values()) {
        if (pair.length !== 2 || pair[0].team_id === pair[1].team_id) continue;
        for (const [own, other] of [pair, [pair[1], pair[0]]]) {
            const listed = teams ? teams.get(own.team_id) : { name: own.team, conference: null };
            if (!listed) continue;
            const week = own.season_type === 3 ? round(own) : String(own.week), order = own.season_type * 100 + own.week;
            if (!weeks.has(week) || weeks.get(week)! > order) weeks.set(week, order);
            const team = out.get(own.team_id) ?? { id: own.team_id, ...listed, games: [] };
            team.games.push({ id: own.game_id, week, order, opponent: other.team_id, opponentName: other.team, counts: side === 'offense' ? own : other });
            out.set(own.team_id, team);
        }
    }
    // two games in one week, a college opener and a playoff run, are played in the order ESPN numbered them
    for (const t of out.values()) t.games.sort((a, b) => a.order - b.order || a.id - b.id);
    return {
        teams: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)),
        weeks: [...weeks].sort((a, b) => a[1] - b[1]).map(([key]) => (key === POST ? { key, label: 'Post', title: 'Bowls and the playoff' } : rounds?.includes(key) ? { key, label: ROUND_HEADS[key] ?? key, title: key } : { key, label: key, title: `Week ${key}` })),
    };
}

/** A stat over any games, from their summed counts. Null with nothing to divide by. */
export function tendencyValue(games: readonly TendencyGame[], stat: TendencyStat): number | null {
    const s = spec(stat), sum = (k: Count) => games.reduce((a, g) => a + g.counts[k], 0);
    const per = s.per === 'games' ? games.length : sum(s.per);
    return per > 0 ? sum(s.top) / per : null;
}

export const RECENT_GAMES = 3;
export interface TendencyRow { team: TendencyTeam; season: number | null; recent: number | null; change: number | null; weeks: (number | null)[] }
/** Each team's season, last three games, the change between the two, and every week (null: a bye). */
export function tendencyGrid(teams: readonly TendencyTeam[], weeks: readonly TendencyWeek[], stat: TendencyStat): TendencyRow[] {
    return teams.map((team) => {
        const season = tendencyValue(team.games, stat), recent = team.games.length > RECENT_GAMES ? tendencyValue(team.games.slice(-RECENT_GAMES), stat) : null;
        return { team, season, recent, change: season === null || recent === null ? null : recent - season, weeks: weeks.map((w) => tendencyValue(team.games.filter((g) => g.week === w.key), stat)) };
    });
}

/** Whether more of the stat is good for the side shown; null for a stat of style, which has no better side. */
export const moreIsBetter = (stat: TendencyStat, side: TendencySide): boolean | null => (spec(stat).style ? null : (side === 'offense') === !spec(stat).low);

/** The shading of a value among all of them: the better, the greener. A stat of style takes none. */
export function tendencyShade(values: readonly (number | null)[], better: boolean | null): (v: number | null) => string | null {
    const sorted = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
    if (better === null || sorted.length < 2) return () => null;
    return (v) => {
        if (v === null) return null;
        let lo = 0, hi = sorted.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < v) lo = mid + 1; else hi = mid; }
        return generateColorRampValue(better ? sorted.length - lo : lo + 1, sorted.length, true);
    };
}

export const TENDENCY_SORTS = ['season', 'recent', 'change', 'team'] as const;
export type TendencySort = (typeof TENDENCY_SORTS)[number];
/** The best first, or the most first for a stat of style; a team without a value is last. */
export function sortTendencies(rows: readonly TendencyRow[], sort: TendencySort, better: boolean | null): TendencyRow[] {
    if (sort === 'team') return [...rows];
    const sign = better === false ? 1 : -1;
    return [...rows].sort((a, b) => (a[sort] === null ? 1 : 0) - (b[sort] === null ? 1 : 0) || sign * ((a[sort] ?? 0) - (b[sort] ?? 0)) || a.team.name.localeCompare(b.team.name));
}

export function tendencyText(stat: TendencyStat, v: number | null, plus = false): string {
    if (v === null) return '';
    const s = spec(stat), text = roundNumber(Math.abs(v) * (s.percent ? 100 : 1), s.digits, s.digits), zero = Number(text) === 0;
    return `${zero ? '' : v < 0 ? '-' : plus ? '+' : ''}${text}${s.percent ? '%' : ''}`;
}
