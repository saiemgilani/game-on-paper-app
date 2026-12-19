import type { Row, TableCheck } from '../../../resources/sdv/response';
import { isDay, rowsWhere } from '../../../resources/sdv/rowChecks';
import type { Snapshot } from '../../../utils/bracketology';

const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const probability = (value: unknown) =>
    value === null || (typeof value === 'number' && value >= 0 && value <= 1);

export function snapshotCheck(season?: number, through?: string): TableCheck {
    // The lookup requests one row. The table count can be larger.
    return ({ data }) => data.length <= 1 && data.every(row =>
        positive(row.season) && (season === undefined || row.season === season)
        && isDay(row.as_of_date) && (!through || row.as_of_date <= through));
}

// An empty snapshot is a legitimate response. Partial pages, duplicate teams
// and rows from a different day must not populate the snapshot cache.
function teams(valid: (row: Row) => boolean): TableCheck {
    return ({ data, count, next }) => next == null && (count === undefined || count === data.length)
        && new Set(data.map(row => row.team_id)).size === data.length
        && data.every(row => positive(row.team_id) && valid(row));
}

const odds = (row: Row) => probability(row.p_top6) && probability(row.p_playoffs);
const record = (row: Row, day: Snapshot) => row.season === day.season && row.as_of_date === day.as_of_date
    && nonnegative(row.wins) && nonnegative(row.losses);

export const weekCheck = teams(odds);
export const simsCheck = (day: Snapshot) => teams(row =>
    record(row, day) && odds(row) && nonnegative(row.proj_wins) && nonnegative(row.proj_losses)
    && Object.entries(row).every(([key, value]) => !key.startsWith('p_') || key.endsWith('_se') || probability(value)));
export const standingsCheck = (day: Snapshot) => teams(row =>
    record(row, day) && positive(row.seed) && nonnegative(row.games) && probability(row.win_pct));
export const lotteryCheck = (season: number) => rowsWhere(row =>
    row.season === season && positive(row.lottery_slot) && positive(row.pick) && probability(row.probability));
