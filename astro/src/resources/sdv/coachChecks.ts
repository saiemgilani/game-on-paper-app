import type { TableCheck } from './response';
import { COORDINATOR_COLUMNS, COORDINATOR_LIMIT } from './footballChecks';

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const countOf = (v: unknown): v is number => v === 0 || positive(v);
const named = (v: unknown) => typeof v === 'string' && v.trim() !== '';

// One row per career or per team and coach. Midseason changes and
// partial-season coaches are legitimate. An empty season stays unpublished.
export function coachBoardCheck(season: number | null, limit: number, select: string): TableCheck {
    const fields = select.split(',');
    const metrics = fields.filter(key => key.endsWith('_rank')).map(key => key.slice(0, -5));
    return ({ data, count, next }) => {
        if (next !== null || count !== data.length || data.length >= limit) return false;
        const seen = new Set<string>();
        const teams = new Map<number, { total: number; credited: number }>();
        for (const r of data) {
            if (!fields.every(key => Object.hasOwn(r, key)) || !positive(r.coach_id) || !named(r.coach)
                || !countOf(r.games) || !countOf(r.wins) || !countOf(r.losses) || r.wins + r.losses !== r.games) return false;
            // A partial coach can have a value but no published rank. Ties can
            // have fractional ranks. Missing or mismatched shading is ambiguous.
            for (const metric of metrics) {
                const value = r[metric], rank = r[metric + '_rank'], pct = r[metric + '_pct'];
                if (value !== null && !Number.isFinite(value)) return false;
                if (rank === null && pct === null) continue;
                if (value === null || typeof rank !== 'number' || !Number.isFinite(rank) || rank < 1
                    || typeof pct !== 'number' || !Number.isFinite(pct) || pct < 0 || pct > 100) return false;
            }
            // College seasons can have a valid win/loss record without
            // play-by-play. A career may also skip years between stops.
            if (r.pbp_games !== null && (!countOf(r.pbp_games) || r.pbp_games > r.games)) return false;
            // The producer uses the full credited record for win percentage,
            // including games without play-by-play. It publishes the full ratio.
            if (r.games > 0 && (typeof r.win_pct !== 'number' || !Number.isFinite(r.win_pct)
                || Math.abs(r.win_pct - r.wins / r.games) > Number.EPSILON)) return false;
            if (season === null) {
                if (!named(r.teams) || !positive(r.first_season) || !positive(r.last_season)
                    || !positive(r.seasons) || r.seasons > r.last_season - r.first_season + 1 || r.seasons > r.games) return false;
            } else {
                if (r.season !== season || !positive(r.team_id) || !named(r.team) || !countOf(r.team_games)) return false;
                // A midseason change can leave uncredited games. It cannot
                // credit the same team with more games than it played.
                const team = teams.get(r.team_id) ?? { total: r.team_games, credited: 0 };
                team.credited += r.games;
                if (team.total !== r.team_games || team.credited > team.total) return false;
                teams.set(r.team_id, team);
            }
            const key = season === null ? String(r.coach_id) : r.team_id + '/' + r.coach_id;
            if (seen.has(key)) return false;
            seen.add(key);
        }
        return true;
    };
}

// A shared assignment has multiple people but only one set of unit
// ratings. Fail before caching if row order would change a displayed value.
const unitFields = ['team', 'adj_epa', 'rating', 'change', 'talent', 'expected', 'above_expected', 'rank', 'last_rank', 'talent_rank'];
const nflPlace = (value: unknown) => positive(value) && value <= 32;
const coordinatorFields = COORDINATOR_COLUMNS.split(',');
export const coordinatorCheck: TableCheck = ({ data, count, next }) => {
    if (next !== null || count !== data.length || data.length >= COORDINATOR_LIMIT) return false;
    const units = new Map<string, Record<string, unknown>>();
    const assignments = new Set<string>();
    for (const r of data) {
        if (!r || !coordinatorFields.every(k => Object.hasOwn(r, k))
            || ![r.rank, r.last_rank, r.talent_rank].every(v => v === null || nflPlace(v))
            || (r.weeks !== null && !named(r.weeks))
            || (r.head_coach !== null && !named(r.head_coach))
            || (r.is_interim !== null && typeof r.is_interim !== 'boolean')
            || !positive(r.season) || !positive(r.team_id) || !named(r.team)
            || (r.side !== 'offense' && r.side !== 'defense') || !Number.isFinite(r.rating)
            || !Number.isFinite(r.adj_epa) || !positive(r.rank)
            || !['last_rank', 'talent_rank'].every(k => r[k] === null || positive(r[k]))
            || !['change', 'talent', 'expected', 'above_expected'].every(k => r[k] === null || Number.isFinite(r[k]))
            || (r.coach_name !== null && !named(r.coach_name))
            || (r.coach_id !== null && (!named(r.coach_id) || r.coach_name === null))
            || (r.share !== null && !(typeof r.share === 'number' && r.share >= 0 && r.share <= 1))) return false;
        // Each of the three published terms is rounded separately to
        // five decimals. A missing model estimate also has no residual.
        const { expected, above_expected: residual } = r;
        if ((expected === null) !== (residual === null)
            || (typeof expected === 'number' && typeof residual === 'number'
                && Math.abs(Number(r.rating) - expected - residual) > 0.000015)) return false;
        const key = [r.season, r.team_id, r.side].join('/');
        const unit = units.get(key);
        if (unit && unitFields.some(k => unit[k] !== r[k])) return false;
        units.set(key, r);
        const assignment = key + '/' + (r.coach_id ?? r.coach_name ?? '');
        if (assignments.has(assignment)) return false;
        assignments.add(assignment);
    }
    return true;
};
