/**
 * CFBE-6, the conference ladder ('cfb-conference-ladder', /conferences): each conference's rank among its peers,
 * season by season, by the plain average of its FBS teams' opponent-adjusted EPA/play. "Peers" is the preset: the
 * Power conferences or the Group conferences of that season, by the boards' own rule (utils/conferenceFilter.ts
 * tierOf): Power 4 from 2024, Power 5 (with the Pac-12, the Pac-10 before 2011) before it; the Big East (to 2012) is
 * a Group conference. Independents are no conference and draw no line; a team counts where its season's row puts it
 * (Notre Dame's 2020, played as an ACC member, is an ACC team-season).
 *
 * Every value is an average of the producer's own team_summaries values (cfb.team_summaries net_adj_epa,
 * adj_off_epa, adj_def_epa), each team counted once; nothing is re-fitted here.
 */
import { tierOf, type Tier } from './conferenceFilter';

export const LADDER_FIRST_SEASON = 2004;

export type LadderMetric = 'net_adj_epa' | 'adj_off_epa' | 'adj_def_epa';
export const LADDER_METRICS: Record<LadderMetric, { label: string; lowerIsBetter: boolean }> = {
    net_adj_epa: { label: 'Net Adj EPA/Play', lowerIsBetter: false },
    adj_off_epa: { label: 'Off Adj EPA/Play', lowerIsBetter: false },
    // EPA allowed: the lower, the better the defense (the producer's adj_def_epa_rank 1 is the lowest)
    adj_def_epa: { label: 'Def Adj EPA/Play', lowerIsBetter: true },
};
export const LADDER_METRIC_KEYS = Object.keys(LADDER_METRICS) as LadderMetric[];

/** The one team_summaries read both pages share (one cache entry): the ladder's ratings plus the hub's names and ranks. */
export const LADDER_SELECT = ['season', 'team_id', 'pos_team', 'conference', ...Object.keys(LADDER_METRICS), ...Object.keys(LADDER_METRICS).map((m) => `${m}_rank`)].join(',');

export const INDEPENDENTS = 'FBS Independents';
/** The Pac-10 renamed itself the Pac-12 in 2011: one conference, one line. */
export const conferenceLine = (name: string): string => (name === 'Pac-10' ? 'Pac-12' : name);

/**
 * Each preset's conferences in legend order; the position is the colour slot. Colour follows the conference: the
 * Pac-12 is slot 4 in both, since it moves from the Power line-up to the Group one in 2024. Every season's preset
 * fits the eight validated slots (Power: 5; Group: 6 at most in one season, 8 across 2004-2026).
 */
const ORDER: Record<Tier, string[]> = {
    p4: ['ACC', 'Big 12', 'Big Ten', 'SEC', 'Pac-12'],
    g6: ['American Athletic', 'Conference USA', 'Mid-American', 'Mountain West', 'Pac-12', 'Sun Belt', 'Big East', 'Western Athletic'],
};

/**
 * The categorical palette, light and dark steps of the same eight hues (blue, orange, aqua, yellow, magenta, green,
 * violet, red), validated for adjacent-series colour-blind separation on the site's light and dark (#181a1b)
 * surfaces. Three light steps sit under 3:1 on white, so the page carries the visible table. Each slot also has its
 * own point shape, so a line never relies on colour alone.
 */
export const LADDER_COLORS = {
    light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
    dark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
};
export const LADDER_POINT_STYLES = ['circle', 'triangle', 'rect', 'rectRot', 'star', 'crossRot', 'rectRounded', 'cross'] as const;

/** Every conference a line is drawn for, 2004-2026: the hub's (/conference/<slug>) conferences. */
export const CONFERENCE_LINES: readonly string[] = [...new Set([...ORDER.p4, ...ORDER.g6])];

export interface LadderTeamRow {
    season: number
    team_id?: number | string | null
    pos_team?: string | null
    conference?: string | null
    net_adj_epa_rank?: number | null
    adj_off_epa_rank?: number | null
    adj_def_epa_rank?: number | null
    net_adj_epa?: number | null
    adj_off_epa?: number | null
    adj_def_epa?: number | null
}

/** One conference in one season: its FBS teams, and each metric's plain average over (and count of) the teams that have one. */
export interface ConferenceSeason {
    season: number
    conference: string
    tier: Tier
    teams: number
    values: Record<LadderMetric, number | null>
    counts: Record<LadderMetric, number>
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * The fewest FBS teams a conference's average must rest on for it to be ranked that season, on the ladder and on the
 * hub alike (both rank through ladder() below). A conference under the bar keeps its average but is shown as not
 * ranked, and its peers are ranked among themselves.
 *
 * Picked from the data (team_summaries 2004-2026, FBS rows): every conference-season has 7 to 18 FBS teams except the
 * Pac-12's 2 in 2024 and 2025, and the smallest of the rest had 7 (the Big East in 2004, the Western Athletic in
 * 2012). Any bar from 3 to 7 separates them; 7 is a choice, the largest that keeps every other conference-season of
 * 2004-2026, so it also bars any later stub of up to six. The cost is no margin: a conference that falls to six after
 * realignment goes unranked (the ladder test that pins "only the Pac-12 of 2024 and 2025 fall under it" fails on a
 * capture that has one, so the bar gets a second look then).
 *
 * The count is per metric: the teams with a value, the sample the average is over (`counts`), not the members, so a
 * nine-member conference with three rated teams early in a season is not ranked on three. On 2004-2026 the two agree
 * at seven (every conference-season has at least seven rated teams but the Pac-12's two). A conference with no rated
 * team has no average at all and is a plain gap, as before.
 */
export const MIN_RANKED_TEAMS = 7;
export const isRanked = (s: Pick<ConferenceSeason, 'counts'>, metric: LadderMetric): boolean => s.counts[metric] >= MIN_RANKED_TEAMS;
/** An average on too few teams to rank: shown as "not ranked" (a conference with no average is a plain gap). */
export const isNotRanked = (s: Pick<ConferenceSeason, 'counts'>, metric: LadderMetric): boolean => s.counts[metric] > 0 && !isRanked(s, metric);
/** The rule in a sentence, for each page's method caption. */
export const MIN_RANKED_RULE = `A conference whose average rests on fewer than ${MIN_RANKED_TEAMS} FBS teams in a season is not ranked that season.`;

export function conferenceSeasons(rows: readonly LadderTeamRow[]): ConferenceSeason[] {
    const groups = new Map<string, { season: number; raw: string; rows: LadderTeamRow[] }>();
    for (const r of rows) {
        const raw = r.conference ?? '';
        if (!raw || raw === INDEPENDENTS || !finite(Number(r.season))) continue;
        const key = `${r.season}|${conferenceLine(raw)}`;
        if (!groups.has(key)) groups.set(key, { season: Number(r.season), raw, rows: [] });
        groups.get(key)!.rows.push(r);
    }
    return [...groups.values()].map(({ season, raw, rows: members }) => {
        const values = {} as Record<LadderMetric, number | null>;
        const counts = {} as Record<LadderMetric, number>;
        for (const m of LADDER_METRIC_KEYS) {
            const vs = members.map((r) => r[m]).filter(finite);
            values[m] = vs.length ? vs.reduce((a, b) => a + b, 0) / vs.length : null;
            counts[m] = vs.length;
        }
        return { season, conference: conferenceLine(raw), tier: tierOf({ conference: raw }, season), teams: members.length, values, counts };
    }).sort((a, b) => a.season - b.season || a.conference.localeCompare(b.conference));
}

/** `teams`: the teams the average is over (those with a value for the metric) */
export interface LadderPoint { rank: number; of: number; value: number; teams: number }
/**
 * `notRanked`: per season, the count of teams the conference's average rests on when it was in the preset but too
 * small to rank (isNotRanked), else null; its point that season is null.
 */
export interface LadderLine { conference: string; slot: number; points: (LadderPoint | null)[]; notRanked: (number | null)[] }

/** A line's cell in the ladder's "Every season" table: its rank of how many, "not ranked", or "-" for a gap. */
export function ladderCell(line: Pick<LadderLine, 'points' | 'notRanked'>, i: number): string {
    const p = line.points[i];
    if (p) return `${p.rank} of ${p.of}`;
    return line.notRanked[i] !== null ? 'not ranked' : '-';
}

function slotOf(conference: string, tier: Tier): number {
    const at = ORDER[tier].indexOf(conference);
    // ponytail: a conference founded after 2026 takes the last slot until it gets one of its own
    return at >= 0 ? at : ORDER[tier].length - 1;
}

/**
 * The preset's lines: per season, each of its conferences ranked 1 (best) to `of` among the preset's conferences
 * that season whose average rests on at least MIN_RANKED_TEAMS teams; a tie shares the better rank. A season a
 * conference is not in the preset is a gap; a season it is in the preset but too small is a gap marked in `notRanked`.
 */
export function ladder(stats: readonly ConferenceSeason[], metric: LadderMetric, tier: Tier): { seasons: number[]; lines: LadderLine[] } {
    const seasons = [...new Set(stats.map((s) => s.season))].sort((a, b) => a - b);
    const lower = LADDER_METRICS[metric].lowerIsBetter;
    const byConference = new Map<string, Omit<LadderLine, 'conference' | 'slot'>>();
    const line = (conference: string) => {
        if (!byConference.has(conference)) byConference.set(conference, { points: seasons.map(() => null), notRanked: seasons.map(() => null) });
        return byConference.get(conference)!;
    };
    seasons.forEach((season, i) => {
        const inPreset = stats.filter((s) => s.season === season && s.tier === tier);
        for (const s of inPreset) if (isNotRanked(s, metric)) line(s.conference).notRanked[i] = s.counts[metric];
        const peers = inPreset.filter((s) => isRanked(s, metric) && finite(s.values[metric]));
        for (const s of peers) {
            const v = s.values[metric]!;
            const rank = 1 + peers.filter((p) => (lower ? p.values[metric]! < v : p.values[metric]! > v)).length;
            line(s.conference).points[i] = { rank, of: peers.length, value: v, teams: s.counts[metric] };
        }
    });
    const lines = [...byConference.entries()].map(([conference, l]) => ({ conference, slot: slotOf(conference, tier), ...l }));
    return { seasons, lines: lines.sort((a, b) => a.slot - b.slot || a.conference.localeCompare(b.conference)) };
}

/** The preset buttons' names; the page says how the presets ran before 2024. */
export const PRESET_LABELS: Record<Tier, string> = { p4: 'Power 4', g6: 'Group of 6' };
/** A preset in a sentence, any era: "the Power conferences". */
export const PRESET_NOUNS: Record<Tier, string> = { p4: 'Power', g6: 'Group' };

/** The conference ladder's page: /conferences (college football). */
export function isConferenceLadderPath(path: string): boolean {
    return path.replace(/\/$/, '') === '/conferences';
}
