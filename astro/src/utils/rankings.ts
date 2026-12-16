import type { ESPNRankEntry, ESPNRanking } from "../resources/espn";
import { METRIC_YEAR } from "./constants";
import { nflRegularSeasonWeeks, weekLabel } from "./league";
import { cleanTextForTeam } from "./misc";
import { cfbSchoolName, teamAbbr } from "./teams";

/** FBS polls in display order; anything else (FCS, DII) is filtered out. */
const FBS_POLL_ORDER = ["21", "1", "2"]; // CFP first when it exists, then AP, Coaches

export function fbsPolls(rankings: ESPNRanking[] | undefined): ESPNRanking[] {
    const byId = new Map((rankings ?? []).map((r) => [String(r.id), r]));
    return FBS_POLL_ORDER.map((id) => byId.get(id)).filter((r): r is ESPNRanking => !!r);
}

/**
 * Movement label for a rank row: newly ranked teams say NEW (previous 0 means
 * unranked, and ESPN's preseason trend strings are unreliable), risers and
 * fallers show a signed delta, holds show a dash.
 */
export function movement(entry: ESPNRankEntry): { label: string; dir: "up" | "down" | "flat" | "new" } {
    if (!entry.previous || entry.previous === 0) return { label: "NEW", dir: "new" };
    const delta = entry.previous - entry.current;
    if (delta > 0) return { label: `▲ ${delta}`, dir: "up" };
    if (delta < 0) return { label: `▼ ${-delta}`, dir: "down" };
    return { label: "—", dir: "flat" };
}

/** "Others receiving votes" as one compact line. */
export function othersLine(others: ESPNRankEntry[] | undefined): string {
    return (others ?? [])
        .map((o) => {
            const name = o.team?.location ?? o.team?.abbreviation ?? "?";
            return o.points != null ? `${name} ${o.points}` : name;
        })
        .join(", ");
}

// ---- 'rankings-analytics' (S10): the analytic views of /rankings and the NFL's GoP Power Rankings ----
// Every rank, move, volatility and chaos is the producer's (cfb.poll_analytics, cfb.poll_week_summary and each league's
// ratings_weekly, resources/rankings.ts); this parses the view from the URL, lines the weeks up and orders the rows. Kept
// free of the Data API client so the middleware can import the Plus gate's half (utils/plus.ts isPlusRankingsView).

export const RANKINGS_FLAG = "rankings-analytics";

export const RANKINGS_VIEWS = { poll: "Poll", movement: "Movement", volatility: "Volatility", gop: "GoP vs Polls" } as const;
export type RankingsView = keyof typeof RANKINGS_VIEWS;
/** Today's table for anything unknown, as `?sort=` falls back on the boards. Own keys only: `in` accepts "toString". */
export const parseRankingsView = (q: URLSearchParams): RankingsView => {
    const v = q.get("view") ?? "";
    return Object.hasOwn(RANKINGS_VIEWS, v) ? v as RankingsView : "poll";
};

/** The producer's polls, by the `?poll=` slugs the page already used; AP first, the views' default (the committee's season is six weeks). */
export const POLLS = { ap: { short: "AP", name: "AP Poll" }, coaches: { short: "Coaches", name: "Coaches Poll" }, cfp: { short: "CFP", name: "CFP Rankings" } } as const;
export type Poll = keyof typeof POLLS;
export const POLL_KEYS = Object.keys(POLLS) as Poll[];
/** The asked poll when the season has it, else the season's first (`known` says which); undefined with no poll at all. */
export function pickPoll(available: readonly Poll[], asked: string | null): { poll?: Poll; known: boolean } {
    const found = available.find((p) => p === asked);
    return { poll: found ?? available[0], known: !asked || found !== undefined };
}

/** One poll's place in a season: ESPN's week w is the poll released entering week w, so it has seen the games through w-1. */
export interface PollWeek { poll: Poll; season_type: number; week: number }
export interface PollRow extends PollWeek {
    team_id: string;
    /** null: ranked the poll before and not this one (`exited`) */
    rank: number | null;
    prev_rank: number | null;
    entered: boolean;
    exited: boolean;
    /** 0 where the poll has none on record: the committee's never do, nor do the 2004 AP poll's points */
    points: number | null;
    first_place_votes: number | null;
}
export interface PollSummary extends PollWeek {
    /** both null in a poll's first week: nothing to move from */
    volatility: number | null;
    chaos: number | null;
    entries: number;
    exits: number;
}

const order = (w: PollWeek) => w.season_type * 100 + w.week;
/**
 * ESPN files one ranking a season under the postseason (season_type 3, week 1). For AP and Coaches it is the final poll,
 * after the last bowl. The committee never ranks after the bowls: its row there is the Selection ranking that set them
 * (2014 and 2020 have one; other seasons file it as the last regular week).
 */
export const isFinal = (w: PollWeek) => w.season_type === 3 && w.poll !== "cfp";
export const isSelection = (w: PollWeek) => w.season_type === 3 && w.poll === "cfp";

/** The committee's postseason row only repeats its week before (2014): the same ranking filed twice, so it is not a week of its own. */
export function withoutRepeatedSelection(rows: PollRow[]): PollRow[] {
    const repeated = rows.filter(isSelection).every((r) => r.rank !== null && r.rank === r.prev_rank);
    return repeated ? rows.filter((r) => !isSelection(r)) : rows;
}
/** The same on the week summaries, where a repeat is a week nobody moved. */
export const withoutRepeatedSummary = (rows: PollSummary[]): PollSummary[] => rows.filter((r) => !isSelection(r) || r.chaos !== 0);

/** "Week 5", "Preseason" (ESPN's week 1 poll comes out before any game), "Final" or "Selection". */
export const pollWeekName = (w: PollWeek): string => (isFinal(w) ? "Final" : isSelection(w) ? "Selection" : w.week === 1 ? "Preseason" : `Week ${w.week}`);
/** The same on a chart's axis or a table's head. */
export const pollWeekTick = (w: PollWeek): string => (w.season_type === 3 ? pollWeekName(w) : w.week === 1 ? "Pre" : String(w.week));

/** The weeks one poll's rows cover, in order. */
export function pollWeeks(rows: readonly PollWeek[]): PollWeek[] {
    return [...new Map(rows.map((r) => [order(r), { poll: r.poll, season_type: r.season_type, week: r.week }])).values()].sort((a, b) => order(a) - order(b));
}

/** One poll's ranked teams in one week, in its order: the free table, and every rank the Movement and GoP vs Polls views show. */
export const pollTable = (rows: readonly PollRow[], at: PollWeek): PollRow[] => rows
    .filter((r) => r.poll === at.poll && order(r) === order(at) && r.rank !== null).sort((a, b) => a.rank! - b.rank! || a.team_id.localeCompare(b.team_id));

/** Each poll the rows have, with its weeks. */
export type WeeksByPoll = Partial<Record<Poll, PollWeek[]>>;
export const weeksByPoll = (rows: readonly PollWeek[]): WeeksByPoll =>
    Object.fromEntries(POLL_KEYS.map((p) => [p, pollWeeks(rows.filter((r) => r.poll === p))] as const).filter(([, weeks]) => weeks.length > 0));

/** The week in a URL: `?week=9`, `?week=final`, `?week=selection`. The preseason poll is week 1. */
export const weekSlug = (w: PollWeek): string => (isSelection(w) ? "selection" : isFinal(w) ? "final" : String(w.week));

/** Regular-season weeks with no poll between two that have one (the 2004 AP poll's week 2), which the axis steps over. */
export function missingWeeks(weeks: readonly PollWeek[]): number[] {
    const regular = weeks.filter((w) => w.season_type === 2).map((w) => w.week);
    return Array.from({ length: Math.max(0, (regular.at(-1) ?? 0) - (regular[0] ?? 0)) }, (_, i) => regular[0] + i).filter((w) => !regular.includes(w));
}

/** A team's rank in every one of the poll's weeks, as [the week's place in pollWeeks, rank]; null where it was unranked, so its line breaks. */
export interface BumpSeries { team_id: string; points: [number, number | null][] }
/** One poll's teams, each with a rank in at least one week, by their place in the latest poll, then by their best rank. */
export function bumpSeries(rows: readonly PollRow[]): BumpSeries[] {
    const weeks = pollWeeks(rows);
    const tables = weeks.map((w) => new Map(pollTable(rows, w).map((r) => [r.team_id, r.rank])));
    const last = (s: BumpSeries) => s.points.at(-1)![1] ?? Infinity;
    const best = (s: BumpSeries) => Math.min(...s.points.map(([, rank]) => rank ?? Infinity));
    return [...new Set(tables.flatMap((t) => [...t.keys()]))]
        .map((team_id): BumpSeries => ({ team_id, points: tables.map((t, i) => [i, t.get(team_id) ?? null]) }))
        // two unranked teams are Infinity - Infinity, NaN, so `||` goes on to their best ranks
        .sort((a, b) => (last(a) - last(b)) || best(a) - best(b) || a.team_id.localeCompare(b.team_id));
}

/**
 * The lines the Movement chart draws: five places of the latest poll at a time, or one team. A season ranks 40 to 50 teams,
 * and that many lines crossing cannot be read on a phone (or on anything).
 */
export const SHOW_GROUPS = ["1-5", "6-10", "11-15", "16-20", "21-25"] as const;
export function pickSeries(series: readonly BumpSeries[], asked: string | null): { show: string; lines: BumpSeries[]; known: boolean } {
    const team = series.find((s) => s.team_id === asked);
    if (team) return { show: team.team_id, lines: [team], known: true };
    const group = SHOW_GROUPS.find((g) => g === asked);
    const show = group ?? SHOW_GROUPS[0];
    const [from, to] = show.split("-").map(Number);
    return { show, known: !asked || group !== undefined, lines: series.filter((s) => { const rank = s.points.at(-1)![1]; return rank !== null && rank >= from && rank <= to; }) };
}

/** Who came into a poll and who dropped out, newest week first. A poll's first week has nobody to come in over. */
/** `place`: where a team came in, or the place it held in the poll before it dropped out. */
export interface PollChange { week: PollWeek; entered: { team_id: string; place: number }[]; exited: { team_id: string; place: number }[] }
export function pollChanges(rows: readonly PollRow[]): PollChange[] {
    return pollWeeks(rows).slice(1).reverse().map((week) => {
        const pick = (flag: "entered" | "exited", place: "rank" | "prev_rank") => rows.filter((r) => r[flag] && order(r) === order(week))
            .map((r) => ({ team_id: r.team_id, place: r[place]! })).sort((a, b) => a.place - b.place);
        return { week, entered: pick("entered", "rank"), exited: pick("exited", "prev_rank") };
    });
}

/** A college team's GoP rating through a week's games, FBS vs FBS games only (the producer's `games` counts those). */
export interface CfbRating { team_id: string; through_week: number; net_rank: number; games: number }

/**
 * The weeks one poll can be compared with the ratings, in order: week w's poll came out before week w's games, so it goes
 * with the ratings through week w-1. The rows say so: of the ranked AP teams that lost in week w, 78 of 79 (2025) and 76 of
 * 80 (2026) fell in week w+1's poll, against 27 of 69 and 25 of 83 in week w's own. The final poll has seen the postseason,
 * which no weekly rating counts, and the preseason poll has no games before it: neither is compared. The committee's
 * Selection ranking comes after its last regular week's games and before the bowls, so it goes with the ratings through
 * that week (2020: through Week 16, the conference title games).
 */
export interface CompareWeek extends PollWeek { through: number }
export function compareWeeks(rows: readonly PollRow[], ratings: readonly CfbRating[], poll: Poll): CompareWeek[] {
    const rated = new Set(ratings.map((r) => r.through_week));
    const weeks = pollWeeks(rows.filter((r) => r.poll === poll));
    const last = weeks.findLast((w) => w.season_type === 2)?.week ?? 0;
    return weeks.filter((w) => !isFinal(w)).map((w) => ({ ...w, through: isSelection(w) ? last : w.week - 1 })).filter((w) => rated.has(w.through));
}

/**
 * The rows a rankings teaser shows a reader without Plus, the NFL page's included: at most `most`, and never more than half
 * of what the view has. A view can have few rows (Volatility has one a week, and the committee's 2020 season was five), and
 * the analysis is Plus (owner 2026-12-16), so unlike the boards' rule (utils/plus.ts teaserCutsBoard) none is shown whole.
 */
export const teaserRows = (rows: number, most: number): number => Math.min(most, Math.floor(rows / 2));
export const VOLATILITY_TEASER_ROWS = 3;

/** How far down GoP's ranking a team the poll left out is still listed: as deep as the poll itself goes. */
export const POLL_DEPTH = 25;
export interface CompareRow {
    team_id: string;
    /** in the compared poll; null: GoP has it in its top 25 and the poll does not rank it */
    rank: number | null;
    /** null: no FBS game yet, so no rating */
    gop: number | null;
    /** places GoP has the team above the poll (negative: below) */
    diff: number | null;
    /** the other polls' ranks; null is unranked */
    others: Partial<Record<Poll, number | null>>;
}
export interface Comparison {
    /** the poll's teams in its order */
    ranked: CompareRow[];
    /** GoP's top 25 the poll leaves out, GoP's order */
    unranked: CompareRow[];
    /** the other polls that came out that week, in POLLS order; none beside Selection, since AP and Coaches next rank after the bowls */
    others: Poll[];
    /** teams the ratings rank, and the fewest and most games behind a rating in these rows */
    rated: number;
    games: [number, number] | null;
}
export function comparePoll(rows: readonly PollRow[], ratings: readonly CfbRating[], at: CompareWeek): Comparison {
    const { poll } = at;
    const ranks = (p: Poll) => new Map(pollTable(rows, { ...at, poll: p }).map((r) => [r.team_id, r.rank!]));
    const own = ranks(poll);
    // AP and Coaches file their final polls where the committee files its Selection: never side by side
    const otherRanks = POLL_KEYS.filter((p) => p !== poll && !isSelection(at)).map((p) => [p, ranks(p)] as const).filter(([, m]) => m.size > 0);
    const others = otherRanks.map(([p]) => p);
    const through = ratings.filter((r) => r.through_week === at.through);
    const gop = new Map(through.map((r) => [r.team_id, r]));
    const row = (team_id: string): CompareRow => {
        const rank = own.get(team_id) ?? null, g = gop.get(team_id)?.net_rank ?? null;
        return { team_id, rank, gop: g, diff: rank === null || g === null ? null : rank - g, others: Object.fromEntries(otherRanks.map(([p, m]) => [p, m.get(team_id) ?? null])) };
    };
    const ranked = [...own.keys()].map(row);
    const unranked = through.filter((r) => r.net_rank <= POLL_DEPTH && !own.has(r.team_id)).sort((a, b) => a.net_rank - b.net_rank).map((r) => row(r.team_id));
    const games = [...ranked, ...unranked].flatMap((r) => gop.get(r.team_id)?.games ?? []);
    return { ranked, unranked, others, rated: through.length, games: games.length ? [Math.min(...games), Math.max(...games)] : null };
}

/** An NFL team's GoP rating before a week's first kickoff (`as_of_week` is exclusive), keyed here by ESPN id. */
export interface NflRating { team_id: string; as_of_week: number; net_rank: number; off_rank: number; def_rank: number; adj_net: number }
export interface PowerRow extends NflRating {
    /** places up since the week before; null in the season's first ranking */
    move: number | null;
}
export const ratingWeeks = (rows: readonly NflRating[]): number[] => [...new Set(rows.map((r) => r.as_of_week))].sort((a, b) => a - b);
export function powerRankings(rows: readonly NflRating[], week: number): PowerRow[] {
    // the week before itself, never the ranking before a hole
    const before = new Map(rows.filter((r) => r.as_of_week === week - 1).map((r) => [r.team_id, r.net_rank]));
    return rows.filter((r) => r.as_of_week === week).sort((a, b) => a.net_rank - b.net_rank)
        .map((r) => ({ ...r, move: before.has(r.team_id) ? before.get(r.team_id)! - r.net_rank : null }));
}
/** "Week 14", or the postseason round the ranking came before. */
export const nflWeekName = (week: number, season: number): string => weekLabel("nfl", week, week > nflRegularSeasonWeeks(season) ? "POST" : "REG", season);

/** A signed number of places as the tables print it: green up, purple down. */
export function places(n: number | null): { label: string; class: string } {
    if (n === null || n === 0) return { label: "—", class: "text-muted" };
    return n > 0 ? { label: `▲ ${n}`, class: "hulk-text-green" } : { label: `▼ ${-n}`, class: "hulk-text-purple" };
}

/** A week in the URL that the page has, else the latest (`known` says which); undefined with no week at all. */
export function pickWeek<T>(weeks: readonly T[], asked: string | null, slug: (w: T) => string = String): { week?: T; known: boolean } {
    const found = weeks.find((w) => slug(w) === asked);
    return { week: found ?? weeks.at(-1), known: !asked || found !== undefined };
}

/** A college team as the site names it, with the short form phones get. */
export const pollTeam = (id: string): { name: string; abbr: string } => {
    const name = cfbSchoolName(id) ?? `Team ${id}`;
    return { name: cleanTextForTeam(name, id), abbr: cleanTextForTeam(teamAbbr("cfb", id, name), id) };
};

export interface RankingsState { view: RankingsView; poll: Poll; season?: number; show?: string; week?: string }
/** A view's URL. The poll table without a season is ESPN's current one, at the URL it always had. */
export function rankingsHref({ view, poll, season, show, week }: RankingsState): string {
    if (view === "poll" && season === undefined) return `/rankings?poll=${poll}`;
    const q = new URLSearchParams({ ...(view !== "poll" && { view }), poll, season: String(season ?? METRIC_YEAR) });
    if (view === "movement" && show) q.set("show", show);
    if ((view === "gop" || view === "poll") && week !== undefined) q.set("week", week);
    return `/rankings?${q}`;
}
