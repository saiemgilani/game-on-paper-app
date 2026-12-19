import type { Row, TableCheck } from '../../../resources/sdv/response';
import { isDay } from '../../../resources/sdv/rowChecks';
import type { Snapshot } from '../../../utils/bracketology';

const positive = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const countValue = (value: unknown) => nonnegative(value) && Number.isSafeInteger(value);
const estimate = (value: unknown) => value === null || nonnegative(value);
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
function snapshotRows(key: (row: Row) => string | number, valid: (row: Row) => boolean): TableCheck {
    return ({ data, count, next }) => next == null && (count === undefined || count === data.length)
        && data.every(valid) && new Set(data.map(key)).size === data.length;
}

function teams(day: Snapshot, valid: (row: Row) => boolean): TableCheck {
    return snapshotRows(row => Number(row.team_id), row => positive(row.team_id)
        && row.season === day.season && row.as_of_date === day.as_of_date && valid(row));
}

const record = (row: Row) => countValue(row.wins) && countValue(row.losses);
const odds = (row: Row) => probability(row.p_top6) && probability(row.p_playoffs);
const simOdds = ['p_top4', 'p_play_in', 'p_lottery', 'p_pick_1', 'p_drawn_pick', 'p_division',
    ...Array.from({ length: 15 }, (_, i) => `p_seed_${i + 1}`)];

export const weekCheck = (day: Snapshot) => teams(day, odds);
export const simsCheck = (day: Snapshot) => teams(day, row =>
    record(row) && countValue(row.games_remaining) && odds(row) && simOdds.every(key => probability(row[key]))
    && nonnegative(row.proj_wins) && nonnegative(row.proj_losses)
    && estimate(row.proj_wins_p10) && estimate(row.proj_wins_p90) && estimate(row.proj_wins_se)
    && estimate(row.p_playoffs_se)
    && Object.entries(row).every(([key, value]) => !key.startsWith('p_')
        || (key.endsWith('_se') ? estimate(value) : probability(value))));

export function standingsCheck(day: Snapshot): TableCheck {
    const valid = teams(day, row => record(row) && positive(row.seed) && countValue(row.games)
        && probability(row.win_pct) && (row.conference === null || typeof row.conference === 'string'));
    return body => valid(body)
        && new Set(body.data.map(row => JSON.stringify([row.conference, row.seed]))).size === body.data.length;
}

export const lotteryCheck = (season: number) => snapshotRows(row => `${row.lottery_slot}:${row.pick}`, row =>
    row.season === season && positive(row.lottery_slot) && positive(row.pick) && probability(row.probability)
    && (row.chances === null || (countValue(row.chances) && Number(row.chances) <= 1000)));
