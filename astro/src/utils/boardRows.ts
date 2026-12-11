import { retrieveValue } from './misc';

// The rows a leaderboard table actually shows for a metric. The tables and the 'plus-teasers'
// pages share these, so a page never offers "the rest" of a board the table drops.

const present = (v: unknown): boolean => v != null && v != "NA";

/** A team board's rows that have the metric and its rank (an opponent-adjusted metric keeps every row). */
export function rankedTeamRows<T>(rows: T[], metric: string): T[] {
    if (metric.includes("_adj_") || metric.startsWith("adj_")) return rows;
    return rows.filter((p) => present(retrieveValue(p, metric)) && present(retrieveValue(p, `${metric}_rank`)));
}

/** A player board's rows that have the metric (and its rank, when the board ranks it). */
export function rankedPlayerRows<T>(rows: T[], metric: string, ranked: boolean): T[] {
    return rows.filter((p) => present(retrieveValue(p, metric)) && (!ranked || present(retrieveValue(p, `${metric}_rank`))));
}
