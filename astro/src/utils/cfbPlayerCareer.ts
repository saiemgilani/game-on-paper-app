/**
 * A college player's career, season by season ('cfb-player-careers'): how much of the offense ran through him, how well it went,
 * the school, and where he went next. The season tables above it on the page hold the raw lines; this holds the role. Pure:
 * resources/cfbPlayerCareer.ts reads the rows.
 */
import type { SeasonRow } from './players';
import { numberOrNull } from './numberDisplay';
import { LOW_ATTRIBUTION_SEASONS } from './targetEpaShade';

/** The all-star games' teams: their rows are one exhibition, not a season at a school. */
export const ALL_STAR_TEAM_IDS: readonly number[] = [3144, 3145, 3146, 3147, 3193, 3194, 125290, 125291];

export interface CareerUsageRow {
    season: number; pos_team_id: number | string; pos_team: string; position_group: string | null; games: number | null;
    rushes: number | null; targets: number | null; receptions: number | null; touches: number | null; opportunities: number | null;
    rush_epa: number | null; epa_per_rush: number | null; target_epa: number | null; epa_per_target: number | null;
    touch_share: number | null; target_share: number | null; first_down_share: number | null;
}
export const CAREER_USAGE_COLUMNS = ['season', 'pos_team_id', 'pos_team', 'position_group', 'games', 'rushes', 'targets', 'receptions', 'touches',
    'opportunities', 'rush_epa', 'epa_per_rush', 'target_epa', 'epa_per_target', 'touch_share', 'target_share', 'first_down_share'] as const;

/** nfl.players by ESPN id, which is the same id in college. */
export interface DraftRow {
    espn_id: string | number; draft_year: number | null; draft_round: number | null; draft_pick: number | null;
    draft_team: string | null; rookie_season: number | null;
}
export const DRAFT_COLUMNS = ['espn_id', 'draft_year', 'draft_round', 'draft_pick', 'draft_team', 'rookie_season'] as const;
export interface CareerRows { usage: CareerUsageRow[]; draft: DraftRow | null }

export type CareerFormat = 'count' | 'percent' | 'epa' | 'total' | 'rate';
export interface CareerColumn { key: string; label: string; hover?: string; format: CareerFormat }
export interface CareerSeason {
    season: number; teamId: string; team: string; games: number | null;
    /** a different school from the season before it in this table */
    moved: boolean;
    values: Record<string, number | null>;
    /** ESPN's text named the receiver on too few incompletions this season to rate his targets */
    thinTargets: boolean;
}
export interface Career { columns: CareerColumn[]; seasons: CareerSeason[]; next: string | null; schools: number }

const GAMES: CareerColumn = { key: 'games', label: 'Games', format: 'count' };
const FIRST_DOWNS: CareerColumn = { key: 'firstDowns', label: '1st Down %', hover: "Share of the team's rushing and receiving first downs", format: 'percent' };
const COLUMNS: Record<'QB' | 'RB' | 'WR', CareerColumn[]> = {
    QB: [GAMES, { key: 'dropbacks', label: 'Dropbacks', format: 'count' }, { key: 'dropbacksGame', label: 'DB/G', hover: 'Dropbacks per game', format: 'rate' },
        { key: 'epaDropback', label: 'EPA/DB', hover: 'EPA per dropback', format: 'epa' }, { key: 'rushes', label: 'Rushes', format: 'count' },
        { key: 'epaRush', label: 'EPA/Rush', format: 'epa' }, { key: 'epa', label: 'Total EPA', hover: 'Dropbacks and rushes together', format: 'total' }],
    RB: [GAMES, { key: 'rushes', label: 'Rushes', format: 'count' }, { key: 'receptions', label: 'Catches', format: 'count' },
        { key: 'touchShare', label: 'Touch %', hover: "Share of the team's carries and catches", format: 'percent' }, FIRST_DOWNS,
        { key: 'epaRush', label: 'EPA/Rush', format: 'epa' }, { key: 'rushEpa', label: 'Rush EPA', hover: 'Total EPA on his rushes', format: 'total' }],
    WR: [GAMES, { key: 'targets', label: 'Targets', format: 'count' }, { key: 'receptions', label: 'Catches', format: 'count' },
        { key: 'targetShare', label: 'Target %', hover: "Share of the team's targets", format: 'percent' }, FIRST_DOWNS,
        { key: 'epaTarget', label: 'EPA/Target', format: 'epa' }, { key: 'targetEpa', label: 'Target EPA', hover: 'Total EPA on his targets', format: 'total' }],
};

const ordinal = (n: number) => {
    const tens = n % 100;
    return `${n}${tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
};

/** What happened after college, in one sentence, or null while nothing has. */
export function nextStop(draft: DraftRow | null): string | null {
    if (!draft) return null;
    const { draft_year: year, draft_round: round, draft_pick: pick, draft_team: team, rookie_season: rookie } = draft;
    if ([year, round, pick].some(v => v != null) || team) {
        if (!year || !round || !pick || ![year, round, pick].every(v => Number.isSafeInteger(v) && v > 0)) return null;
        return `Drafted in the ${ordinal(round)} round of the ${year} NFL Draft, ${ordinal(pick)} overall${team ? `, by ${team}` : ''}.`;
    }
    return rookie && Number.isSafeInteger(rookie) && rookie > 0 ? `Undrafted. His first NFL season was ${rookie}.` : null;
}

const most = <T>(rows: T[], use: (r: T) => number) => rows.reduce<T | null>((best, r) => (best === null || use(r) > use(best) ? r : best), null);
const isSchool = (id: unknown) => /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id)) && !ALL_STAR_TEAM_IDS.includes(Number(id));
const seasonYear = (year: unknown) => /^[1-9]\d{3}$/.test(String(year));
const gamesPlayed = (n: unknown) => {
    const games = numberOrNull(n);
    return games !== null && Number.isSafeInteger(games) && games > 0 ? games : 0;
};

/**
 * One row a season, oldest first. A player has one school a season: a second team's row is a play or two the text credited to
 * the wrong team (49 player-seasons since 2014, none with more than two plays), so the row with more work stands.
 * The columns are his latest position's. Null when he has no season to show.
 */
export function playerCareer(rows: CareerRows, seasonRows: SeasonRow[], position: string | null): Career | null {
    const passing = new Map<number, SeasonRow>();
    const passRows = seasonRows.filter((r) => r.category === 'passing' && seasonYear(r.season) && isSchool(r.team_id));
    for (const y of new Set(passRows.map((r) => Number(r.season)))) {
        passing.set(y, most(passRows.filter((r) => Number(r.season) === y), (r) => numberOrNull(r.dropbacks) ?? 0)!);
    }
    const usage = new Map<number, CareerUsageRow>();
    const schoolRows = rows.usage.filter((r) => seasonYear(r.season) && isSchool(r.pos_team_id));
    for (const y of new Set(schoolRows.map((r) => Number(r.season)))) {
        usage.set(y, most(schoolRows.filter((r) => Number(r.season) === y), (r) => r.opportunities ?? 0)!);
    }
    const years = [...usage.keys()].sort((a, b) => b - a);
    const latest = years.map((y) => usage.get(y)!.position_group).find((g) => g && g !== 'other') ?? position;
    const kind = latest === 'QB' ? 'QB' : latest === 'RB' || latest === 'FB' ? 'RB' : latest === 'WR' || latest === 'TE' ? 'WR' : null;
    if (kind === null) return null;
    // a receiver who threw one pass has a passing row: only a quarterback's seasons come from it
    const seasons = [...new Set([...usage.keys(), ...(kind === 'QB' ? passing.keys() : [])])].sort((a, b) => a - b);
    const out: CareerSeason[] = [];
    for (const season of seasons) {
        const p = kind === 'QB' ? passing.get(season) : undefined;
        const candidate = usage.get(season);
        // Never attach another school's carries or games to the passing line.
        const u = p && String(p.team_id) !== String(candidate?.pos_team_id) ? undefined : candidate;
        const teamId = String(p?.team_id ?? u?.pos_team_id ?? '');
        const games = Math.max(gamesPlayed(p?.games), gamesPlayed(u?.games)) || null;
        const thinTargets = kind === 'WR' && (LOW_ATTRIBUTION_SEASONS.cfb ?? []).includes(season);
        const dropbacks = numberOrNull(p?.dropbacks), passEpa = numberOrNull(p?.TEPA);
        const rushEpa = u?.rushes ? numberOrNull(u.rush_epa) : null;
        // A combined total needs both units, including explicit evidence of no carries.
        const rushing = u?.rushes === 0 ? 0 : rushEpa;
        out.push({
            season, teamId, team: String(p?.pos_team ?? u?.pos_team ?? ''), games, thinTargets,
            moved: out.length > 0 && out[out.length - 1].teamId !== teamId,
            values: {
                games, dropbacks, dropbacksGame: dropbacks !== null && games ? dropbacks / games : null, epaDropback: numberOrNull(p?.EPAplay),
                epa: passEpa === null || rushing === null ? null : passEpa + rushing,
                rushes: u?.rushes ?? null, epaRush: u?.rushes ? u.epa_per_rush : null, rushEpa,
                receptions: u?.receptions ?? null, targets: u?.targets ?? null, touchShare: u?.touch_share ?? null, targetShare: u?.target_share ?? null,
                firstDowns: u?.first_down_share ?? null, epaTarget: thinTargets ? null : u?.epa_per_target ?? null, targetEpa: thinTargets ? null : u?.target_epa ?? null,
            },
        });
    }
    if (out.length === 0) return null;
    return { columns: COLUMNS[kind], seasons: out, next: nextStop(rows.draft), schools: new Set(out.map((s) => s.teamId)).size };
}
