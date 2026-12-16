/**
 * League small multiples (S11, 'league-multiples'): every team in a conference as its own EPA/play-by-game line, on one
 * shared pair of axes. Each value is the producer's (`{league}.team_opponent_splits`, resources/multiples.ts: one row per
 * team per game, its offense); the defense is the opponent's row of the same game. This picks the view from the URL,
 * places each game on the week axis and takes the median of the conference's teams each week. Kept free of the Data API client so the
 * middleware can import the path gate.
 */
import { conferenceOptions, conferenceSlug, type ConferenceOption } from './conferenceFilter';
import { leaguePath } from './league';
import { cleanTextForTeam, numberOrNull } from './misc';

export const MULTIPLES_FLAG = 'league-multiples';
export type MultiplesLeague = 'cfb' | 'nfl';

/** One `team_opponent_splits` row, ids as strings in both leagues. */
export interface SplitRow {
    /** 2 regular season, 3 postseason; college also has 4 (the all-star games) and one 5 (a spring 2021 game) */
    season_type: number;
    /** ESPN's week: college's week 1 holds the late-August games too, and every postseason game is week 1 */
    week: number;
    game_id: string;
    team_id: string;
    opponent_id: string;
    /** college only; the NFL table has no names */
    opponent?: string | null;
    is_home: boolean;
    neutral_site: boolean | null;
    points_for: number | null;
    points_against: number | null;
    epa_per_play: number | null;
    game_date: string;
}

/** One of the season's teams, with the conference (and NFL division) it played that season in. */
export interface SeasonTeam {
    team_id: string;
    /** the name the site's boards print: the school, or the NFL abbreviation */
    pos_team: string;
    conference: string | null;
    division?: string | null;
}

/** The sides of EPA/play, by the leaderboards' column suffix (utils/misc.ts generateTeamMetricTitle names them). */
export const MULTIPLES_METRICS = ['off', 'def', 'margin'] as const;
export type MultiplesMetric = typeof MULTIPLES_METRICS[number];

export const parseMetric = (v: string | null): MultiplesMetric => MULTIPLES_METRICS.find((m) => m === v) ?? 'off';

export function multiplesHref(league: MultiplesLeague, s: { season: number; conference?: string; metric: MultiplesMetric }): string {
    const q = new URLSearchParams({ season: String(s.season), ...(s.conference ? { conference: s.conference } : {}), metric: s.metric });
    return leaguePath(league, `/charts/league?${q}`);
}

/** The season's conferences by name; the NFL's two, then its eight divisions, as its player boards list them. */
export function seasonConferences(league: MultiplesLeague, teams: readonly SeasonTeam[]): ConferenceOption[] {
    return league === 'nfl' ? [...conferenceOptions(teams), ...conferenceOptions(teams, 'division')] : conferenceOptions(teams);
}

/** The asked conference, or the season's first when it has none by that name (`known` says which). */
export function pickConference(options: readonly ConferenceOption[], asked: string | null): { conference?: ConferenceOption; known: boolean } {
    const slug = conferenceSlug(asked ?? '');
    const found = options.find((o) => o.slug === slug);
    return { conference: found ?? options[0], known: slug === '' || found !== undefined };
}

export interface MultiplesGame {
    /** the week's place on the axis; a second game in one week sits half a step after the first */
    x: number;
    y: number;
    /** "Week 3 at Tennessee, W 44-41" */
    label: string;
}
export interface MultiplesTeam { id: string; name: string; games: MultiplesGame[] }
/** A week's median, and how many of the conference's teams played in it; null under MEDIAN_MIN_TEAMS, so the line breaks there. */
export interface MultiplesMedian { x: number; y: number | null; teams: number }
export interface Multiples {
    teams: MultiplesTeam[];
    /** every place on the shared axis: the regular season's weeks, then the postseason's as P1, P2, ... */
    weeks: { x: number; label: string }[];
    /** one for every week, or none at all when no week has one, and in the net view: a game inside the conference is one team's plus and the other's equal minus, so it is zero by construction */
    median: MultiplesMedian[];
    /** the one y scale of every chart on the page */
    scale: { min: number; max: number };
}

/** Fewer teams than this in a week and there is no median: it would be one or two teams' own lines. */
export const MEDIAN_MIN_TEAMS = 3;
/** On a defensive metric, the note the site's other charts draw when they flip an axis (TrendsChart, ChartBuilder), word for word. */
export const FLIPPED_NOTE = "NOTE: y-axis is flipped to ensure 'good' performances are towards the top and 'bad' performances are towards the bottom.";
/** the y scale's bounds are whole multiples of this */
const SCALE_STEP = 0.25;

const DAY = 86_400_000;
/** A football week, Tuesday to Monday, counted from 1970 (January 6 was a Tuesday). */
const footballWeek = (date: string): number => Math.floor((Date.parse(date) / DAY - 5) / 7);
/** Finer than any label prints, and free of the subtraction's float noise. */
const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;

export function median(values: readonly number[]): number {
    const s = values.toSorted((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function score(r: SplitRow): string {
    const us = numberOrNull(r.points_for), them = numberOrNull(r.points_against);
    return us === null || them === null ? '' : `, ${us > them ? 'W' : us < them ? 'L' : 'T'} ${us}-${them}`;
}

/** The conference's charts: its teams by name, the axis they share and the median of its teams each week. */
export function buildMultiples(splits: readonly SplitRow[], teams: readonly SeasonTeam[], conference: ConferenceOption, metric: MultiplesMetric, league: MultiplesLeague): Multiples {
    const members = teams.filter((t) => t[conference.column ?? 'conference'] === conference.name);
    const names = new Map(teams.map((t) => [t.team_id, t.pos_team]));
    const epa = new Map(splits.map((r) => [`${r.game_id}:${r.team_id}`, numberOrNull(r.epa_per_play)]));
    const value = (r: SplitRow): number | null => {
        const own = numberOrNull(r.epa_per_play), allowed = epa.get(`${r.game_id}:${r.opponent_id}`) ?? null;
        if (metric === 'off') return own;
        if (metric === 'def') return allowed;
        return own === null || allowed === null ? null : own - allowed;
    };

    const ids = new Set(members.map((t) => t.team_id));
    // the NFL's page says regular season only, so a playoff row, which its table has none of today, is not drawn
    const rows = splits.filter((r) => ids.has(r.team_id) && (r.season_type === 2 || (league === 'cfb' && r.season_type === 3)));
    const regular = rows.filter((r) => r.season_type === 2);
    const post = rows.filter((r) => r.season_type === 3);
    const lastWeek = Math.max(0, ...regular.map((r) => r.week));
    // the postseason's games are all ESPN's week 1, so they are placed by date: a playoff run is up to four weeks of it
    const firstPost = Math.min(...post.map((r) => footballWeek(r.game_date)));
    const slotOf = (r: SplitRow): number => (r.season_type === 2 ? r.week : lastWeek + 1 + footballWeek(r.game_date) - firstPost);
    const postWeeks = post.length ? Math.max(...post.map(slotOf)) - lastWeek : 0;
    const weeks = [
        ...Array.from({ length: lastWeek }, (_, i) => ({ x: i + 1, label: String(i + 1) })),
        ...Array.from({ length: postWeeks }, (_, i) => ({ x: lastWeek + 1 + i, label: `P${i + 1}` })),
    ];

    const label = (r: SplitRow): string => {
        const opponent = cleanTextForTeam(names.get(r.opponent_id) ?? r.opponent ?? 'Unknown', r.opponent_id);
        const when = r.season_type === 2 ? `Week ${r.week}` : 'Postseason';
        return `${when} ${r.neutral_site || r.is_home ? 'vs' : 'at'} ${opponent}${score(r)}`;
    };
    // a week's values by team, for the median: a team that played twice in it counts once, at the mean of its games
    const bySlot = new Map<number, Map<string, number[]>>();
    const charts = members.map((t) => {
        const own = rows.filter((r) => r.team_id === t.team_id).sort((a, b) => Date.parse(a.game_date) - Date.parse(b.game_date));
        const inSlot = Map.groupBy(own, slotOf);
        const games = own.flatMap((r) => {
            const y = value(r);
            if (y === null) return [];
            const slot = slotOf(r), same = inSlot.get(slot)!;
            const week = bySlot.get(slot) ?? new Map<string, number[]>();
            bySlot.set(slot, week.set(t.team_id, [...(week.get(t.team_id) ?? []), y]));
            return [{ x: slot + same.indexOf(r) / same.length, y: round4(y), label: label(r) }];
        });
        // by place, not date: a game moved to a later date keeps its week, and a line never doubles back
        return { id: t.team_id, name: cleanTextForTeam(t.pos_team, t.team_id), games: games.sort((a, b) => a.x - b.x) };
    }).sort((a, b) => a.name.localeCompare(b.name));

    const medians = weeks.map(({ x }) => {
        const values = [...(bySlot.get(x)?.values() ?? [])].map((ys) => ys.reduce((a, b) => a + b, 0) / ys.length);
        return { x, y: values.length < MEDIAN_MIN_TEAMS ? null : round4(median(values)), teams: values.length };
    });
    const all = [0, ...charts.flatMap((t) => t.games.map((g) => g.y))];
    return {
        teams: charts,
        weeks,
        median: metric === 'margin' || medians.every((m) => m.y === null) ? [] : medians,
        scale: { min: Math.floor(Math.min(...all) / SCALE_STEP) * SCALE_STEP, max: Math.ceil(Math.max(...all) / SCALE_STEP) * SCALE_STEP },
    };
}

/** `/charts/league` and the `/nfl` twin, segment-exact. */
export function isMultiplesPath(pathname: string): boolean {
    return /^(\/nfl)?\/charts\/league\/?$/.test(pathname);
}
