/**
 * A team's season outlook, day by day ('bball-odds-history', ACC-2026-0529): the projected wins and the odds each daily simulation gave, from
 * sdv-db's `season_sims`. Every number is the producer's; the page only draws them.
 */
import { isNcaaDashboards } from '../basketball/dashboards';
import type { BasketballLeague } from './league';

export type SimDay = Record<string, number | string | null | undefined> & { as_of_date: string };
export interface OddsLine { key: string; label: string }

const PRO_ODDS: OddsLine[] = [{ key: 'p_playoffs', label: 'Playoffs' }, { key: 'p_top6', label: 'Top 6' }, { key: 'p_top4', label: 'Top 4' }];
const WNBA_ODDS: OddsLine[] = [{ key: 'p_playoffs', label: 'Playoffs' }, { key: 'p_top4', label: 'Top 4' }];
const COLLEGE_ODDS: OddsLine[] = [{ key: 'bid_prob', label: 'NCAA tournament bid' }, { key: 'reg_season_title_prob', label: 'Conference regular season' }, { key: 'conf_tourney_title_prob', label: 'Conference tournament' }];
export const oddsLines = (league: BasketballLeague): OddsLine[] => (isNcaaDashboards(league) ? COLLEGE_ODDS : league === 'wnba' ? WNBA_ODDS : PRO_ODDS);
/** The pros' sims carry the middle 80% of the win totals; college's have the projection alone. */
export const winColumns = (league: BasketballLeague): string[] => (isNcaaDashboards(league) ? ['proj_wins'] : ['proj_wins', 'proj_wins_p10', 'proj_wins_p90']);

const DAY = 86_400_000;
export const dayNumber = (iso: string): number => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY);
export const dayOf = (n: number): string => new Date(n * DAY).toISOString().slice(0, 10);

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export interface DayPoint { x: number; value: number }
/** One column over the season, a point a day, oldest first; a day without it is left out. */
export const series = (days: readonly SimDay[], key: string): DayPoint[] =>
    days.flatMap((d) => { const value = num(d[key]); return value === null ? [] : [{ x: dayNumber(d.as_of_date), value }]; }).sort((a, b) => a.x - b.x);

interface WinBand { low: DayPoint[]; high: DayPoint[] }

/** Only a pair from the same simulation describes a range. A missing
 * bound breaks the shading, but the central estimate can still be shown. */
export function winHistory(days: readonly SimDay[]) {
    const wins: DayPoint[] = [];
    const bands: WinBand[] = [];
    let band: WinBand | undefined;
    let interval: { lo: number; hi: number } | undefined;
    for (const day of days) {
        const value = num(day.proj_wins);
        if (value === null) {
            band = undefined;
            continue;
        }
        const x = dayNumber(day.as_of_date);
        wins.push({ x, value });
        const lo = num(day.proj_wins_p10), hi = num(day.proj_wins_p90);
        if (lo === null || hi === null || lo < 0 || lo > hi) {
            band = undefined;
            interval = undefined;
            continue;
        }
        interval = { lo, hi };
        if (!band) {
            band = { low: [], high: [] };
            bands.push(band);
        }
        band.low.push({ x, value: lo });
        band.high.push({ x, value: hi });
    }
    return { wins, interval, bands: bands.filter(b => b.low.length > 1) };
}

/** Shares outside the probability scale cannot be charted as percentages. */
export const probabilitySeries = (days: readonly SimDay[], key: string) =>
    series(days, key).filter(p => p.value >= 0 && p.value <= 1);

/** The first of each month inside the span, for the axis. */
export function monthTicks(first: number, last: number): number[] {
    const out: number[] = [], d = new Date(first * DAY);
    for (let m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)); m.getTime() / DAY <= last; m = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1))) if (m.getTime() / DAY >= first) out.push(m.getTime() / DAY);
    return out;
}
