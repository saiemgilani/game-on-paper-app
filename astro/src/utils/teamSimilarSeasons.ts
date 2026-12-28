/**
 * The past team-seasons most like a team's ('similar-team-seasons', ACC-2026-0299), college and NFL. Each measure is put on the scale
 * of its own season (how many standard deviations from that year's average team), so 2008 and 2026 compare fairly, and every measure
 * counts the same. Pure: resources/teamSimilarSeasons.ts reads the pool.
 *
 * The match percent is 100 when the two seasons are the same on every measure and 0 when they are as far apart as two teams picked at
 * random (utils/cfbSimilarSeasons.ts has the same scale for players). It is a distance, not a forecast.
 *
 * The measures were picked for how little the list moves when one of them goes. With these 18, on every season in the pool, four of
 * the five stay when any one is dropped (3.95 of 5 college, 4.10 NFL; 3.4 and 3.6 without plays per game, the worst), and the closest is still in the five 99% of the time. Principal
 * components of the same measures did worse, and so did 12, 14, 16 and 20 of them (test/teamSimilarSeasons.test.ts holds a sample to these figures).
 */
import type { League } from './league';
import { numberOrNull } from './numberDisplay';

export type SimilarTeamLeague = Extract<League, 'cfb' | 'nfl'>;
/** College starts in 2008: the opponent adjustment of 2004 to 2007 is less reliable. */
export const SIMILAR_TEAMS_FIRST_SEASON: Record<SimilarTeamLeague, number> = { cfb: 2008, nfl: 1999 };
/** The page's own list, and the longer one for Plus (ACC-2026-0688). */
export const SIMILAR_TEAMS = 5;
export const SIMILAR_TEAMS_PLUS = 25;
/** Offensive plays, about five games: below it a season is mostly noise (only 2020's shortest college seasons and a new season's first weeks). */
export const SIMILAR_TEAMS_MIN_PLAYS = 350;
/** a season with fewer teams than this past the floor has no scale to stand on */
const MIN_COHORT = 24;

export type SimilarTeamFormat = 'percent' | 'epa';
export interface SimilarTeamMeasure { key: string; label: string; format: SimilarTeamFormat; shown?: true }
/** What the seasons are compared on. `shown` ones are the short table's columns; the longer list has them all. */
export const SIMILAR_TEAM_MEASURES: readonly SimilarTeamMeasure[] = [
    { key: 'adj_off_epa', label: 'Adj Off EPA', format: 'epa', shown: true },
    { key: 'adj_def_epa', label: 'Adj Def EPA', format: 'epa', shown: true },
    { key: 'EPAplay_off_pass', label: 'EPA/Pass', format: 'epa', shown: true },
    { key: 'EPAplay_off_rush', label: 'EPA/Rush', format: 'epa', shown: true },
    { key: 'EPAplay_def_pass', label: 'Def EPA/Pass', format: 'epa', shown: true },
    { key: 'EPAplay_def_rush', label: 'Def EPA/Rush', format: 'epa', shown: true },
    { key: 'success_off_pass', label: 'Pass Success %', format: 'percent' },
    { key: 'success_off_rush', label: 'Rush Success %', format: 'percent' },
    { key: 'success_def_pass', label: 'Def Pass Success %', format: 'percent' },
    { key: 'success_def_rush', label: 'Def Rush Success %', format: 'percent' },
    { key: 'explosive_off', label: 'Explosive Plays', format: 'percent' },
    { key: 'explosive_def', label: 'Def Explosive Plays', format: 'percent' },
    { key: 'line_yards_off', label: 'Line Yards', format: 'epa' },
    { key: 'line_yards_def', label: 'Def Line Yards', format: 'epa' },
    { key: 'havoc_off', label: 'Havoc Allowed', format: 'percent' },
    { key: 'havoc_def', label: 'Def Havoc', format: 'percent' },
    { key: 'passrate_off', label: 'Pass Rate', format: 'percent', shown: true },
    { key: 'playsgame_off', label: 'Plays/Game', format: 'epa' },
];

export type SimilarTeamRow = Record<string, unknown> & { season: number; team_id: string | number };
export interface SimilarTeam {
    teamId: string; team: string; season: number;
    /** 0-100; null on the team's own row */
    match: number | null;
    /** the measure the two seasons differ on most, null on the team's own row */
    differs: string | null;
    /** adjusted net EPA rank that season, and the season after (null when there is none in the pool) */
    rank: number | null; nextRank: number | null;
    values: Record<string, number>;
}
export interface SimilarTeams { own: SimilarTeam; matches: SimilarTeam[]; pool: number; firstSeason: number }

interface Scaled { row: SimilarTeamRow; id: string; season: number; v: number[]; z: number[] }

/** Every season past the floor, each measure in standard deviations from its season's average. */
function scale(rows: readonly SimilarTeamRow[], measures: readonly SimilarTeamMeasure[]): Scaled[] {
    const cohorts = new Map<number, Scaled[]>();
    for (const row of rows) {
        const v = measures.map((m) => numberOrNull(row[m.key]));
        if ((numberOrNull(row.plays_off) ?? 0) < SIMILAR_TEAMS_MIN_PLAYS || v.includes(null)) continue;
        const season = Number(row.season);
        if (!cohorts.has(season)) cohorts.set(season, []);
        cohorts.get(season)!.push({ row, id: String(row.team_id), season, v: v as number[], z: [] });
    }
    const scaled: Scaled[] = [];
    for (const cohort of cohorts.values()) {
        if (cohort.length < MIN_COHORT) continue;
        const mean = measures.map((_, i) => cohort.reduce((s, x) => s + x.v[i], 0) / cohort.length);
        const sd = measures.map((_, i) => Math.sqrt(cohort.reduce((s, x) => s + (x.v[i] - mean[i]) ** 2, 0) / (cohort.length - 1)));
        for (const x of cohort) scaled.push({ ...x, z: x.v.map((v, i) => (sd[i] > 0 ? (v - mean[i]) / sd[i] : 0)) });
    }
    return scaled;
}

/**
 * Null when the team's season is not in the pool (under the floor, or too young a season). The pool's newest season is never a match:
 * it has no season after it to show, and until it ends its numbers still move.
 */
export function similarTeams(
    rows: readonly SimilarTeamRow[], teamId: string, season: number, measures: readonly SimilarTeamMeasure[] = SIMILAR_TEAM_MEASURES, count = SIMILAR_TEAMS,
): SimilarTeams | null {
    const scaled = scale(rows, measures);
    const self = scaled.find((x) => x.id === teamId && x.season === season);
    if (!self) return null;
    const ranks = new Map(rows.map((r) => [`${r.team_id}:${r.season}`, numberOrNull(r.net_adj_epa_rank)]));
    const newest = rows.reduce((y, r) => Math.max(y, Number(r.season)), 0);
    const shape = (x: Scaled, match: number | null, differs: string | null): SimilarTeam => ({
        teamId: x.id, team: String(x.row.pos_team ?? ''), season: x.season, match, differs,
        rank: ranks.get(`${x.id}:${x.season}`) ?? null, nextRank: ranks.get(`${x.id}:${x.season + 1}`) ?? null,
        values: Object.fromEntries(measures.map((m, i) => [m.key, x.v[i]])),
    });
    // other teams only: a team is close to its own last season by its roster, which says nothing new
    const past = scaled.filter((x) => x.season < newest && x.id !== teamId);
    const matches = past.map((x) => {
        const gaps = x.z.map((z, i) => Math.abs(z - self.z[i]));
        return { x, distance: Math.sqrt(gaps.reduce((s, g) => s + g * g, 0) / gaps.length), differs: measures[gaps.indexOf(Math.max(...gaps))].label };
    }).sort((a, b) => a.distance - b.distance || b.x.season - a.x.season || a.x.id.localeCompare(b.x.id))
        .slice(0, count).map(({ x, distance, differs }) => shape(x, Math.max(0, Math.round((1 - distance / Math.SQRT2) * 100)), differs));
    return { own: shape(self, null, null), matches, pool: past.length, firstSeason: past.reduce((y, x) => Math.min(y, x.season), newest) };
}

/** What the page gets: `found` is null when the season is not in the pool. */
export interface SimilarTeamsRead { found: SimilarTeams | null }
