/**
 * The CFB season leaderboards' conference and Power / Group filter (ACC-2026-0092, behind
 * 'leaderboard-conference-filter'): `?conference=<slug>` and `?tier=p4|g6` on /year/N/players[/category]
 * and /year/N/teams[/category]. The NFL player boards read `?conference=` behind 'nfl-leaderboard-division-filter'
 * (parity Q3): AFC and NFC, then the eight divisions, each division a ConferenceOption whose `column` is 'division'; no tier.
 *
 * Season-correct by construction: every producer row (team_summaries, passing, rushing, receiving)
 * carries its team's conference IN THAT SEASON, so 2023 Oregon is Pac-12 and 2024 Oregon is Big Ten
 * without a lookup. The conference list a season offers comes from that season's rows too.
 *
 * Power / Group (owner's decision, 2026-11-30):
 * - from 2024: Power 4 is the ACC, Big Ten, Big 12 and SEC plus Notre Dame; Group of 6 is every other
 *   FBS team, including the 2024-25 two-team Pac-12, the rebuilt Pac-12 from 2026 and other independents.
 * - before 2024: the Power 5 (those four plus the Pac-12, the Pac-10 before 2011) plus Notre Dame.
 *   The Big East (to 2012) is not one of the five, so it is Group of 5 here, though the producer's
 *   fbs_class calls it P5 (the only team-seasons where the two disagree; test/conferenceFilter.test.ts).
 */

export type Tier = 'p4' | 'g6';
export const TIERS: readonly Tier[] = ['p4', 'g6'];

/** The first season of the Power 4 (the Pac-12's 2024 departures). */
const POWER_FOUR_FROM = 2024;
const NOTRE_DAME_ID = 87;
const POWER_FOUR = ['ACC', 'Big Ten', 'Big 12', 'SEC'];
/** the fifth Power conference before 2024, under both of its names */
const PAC = ['Pac-12', 'Pac-10'];
/** the producer's fbs_class counts the Big East (last season 2012) as P5; the rule here does not */
const BIG_EAST = 'Big East';
const BIG_EAST_LAST_SEASON = 2012;

type ConferenceRow = { team_id?: string | number | null; conference?: string | null; division?: string | null };

/** A row's Power / Group tier in `season`, from its own season's conference. */
export function tierOf(row: ConferenceRow, season: number): Tier {
    if (Number(row.team_id) === NOTRE_DAME_ID) return 'p4';
    const conference = row.conference ?? '';
    if (POWER_FOUR.includes(conference)) return 'p4';
    if (season < POWER_FOUR_FROM && PAC.includes(conference)) return 'p4';
    return 'g6';
}

export function tierLabel(tier: Tier, season: number): string {
    const four = season >= POWER_FOUR_FROM;
    return tier === 'p4' ? (four ? 'Power 4' : 'Power 5') : (four ? 'Group of 6' : 'Group of 5');
}

export interface ConferenceOption {
    /** the URL value: the name, lowercased, with every run of other characters a dash */
    slug: string;
    /** the producer's name, which is what a row carries and what the Data API filters on */
    name: string;
    /** the row column the name is in: `conference` when absent; an NFL division option says 'division' */
    column?: 'division';
}

export const conferenceSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The conferences a season's rows played in, by name; with `column` 'division', the NFL's divisions instead. */
export function conferenceOptions(rows: readonly ConferenceRow[], column?: 'division'): ConferenceOption[] {
    const names = [...new Set(rows.map((r) => r[column ?? 'conference']).filter((c): c is string => typeof c === 'string' && c.length > 0))];
    // a college option carries no `column` key at all, so its serialized island props stay today's
    return names.sort((a, b) => a.localeCompare(b)).map((name) => ({ slug: conferenceSlug(name), name, ...(column ? { column } : {}) }));
}

/**
 * The NFL's options: its two conferences, then its eight divisions, as the producer names them. Fixed since the 2002
 * realignment, the boards' first season, so they are not read from the API: a slow or failed read can neither hold the
 * board nor drop a `?conference=` from it.
 */
const NFL_CONFERENCES = ['AFC', 'NFC'];
export const NFL_FILTER_OPTIONS: ConferenceOption[] = [
    ...conferenceOptions(NFL_CONFERENCES.map((conference) => ({ conference }))),
    ...conferenceOptions(NFL_CONFERENCES.flatMap((c) => ['East', 'North', 'South', 'West'].map((d) => ({ division: `${c} ${d}` }))), 'division'),
];

export interface BoardFilter {
    conference?: ConferenceOption;
    tier?: Tier;
}

/**
 * The filter a request asks for. `conference` must be one of the season's own conferences
 * (`options`), so a slug from another season (`big-east` on a 2024 board) is ignored rather than
 * rendering an empty board; `tier` takes p4 / g6 and the pre-2024 spellings p5 / g5. A conference
 * is the narrower of the two and wins: `?conference=sec&tier=g6` is the SEC board, as the selects
 * (which clear one another) would have made it.
 */
export function parseBoardFilter(params: URLSearchParams, options: readonly ConferenceOption[], tiers = true): BoardFilter {
    const asked = (params.get('conference') ?? '').toLowerCase();
    const conference = asked ? options.find((o) => o.slug === asked) : undefined;
    if (conference) return { conference };
    // the NFL board has no Power / Group split: its ?tier= is never read
    if (!tiers) return {};
    const tier = (params.get('tier') ?? '').toLowerCase();
    if (tier === 'p4' || tier === 'p5') return { tier: 'p4' };
    if (tier === 'g6' || tier === 'g5') return { tier: 'g6' };
    return {};
}

export const isFiltered = (f: BoardFilter): boolean => f.conference !== undefined || f.tier !== undefined;

/** Does a row of `season` belong on the filtered board. Both parts must hold when both are set. */
export function keepRow(f: BoardFilter, season: number): (row: ConferenceRow) => boolean {
    return (row) => (!f.conference || row[f.conference.column ?? 'conference'] === f.conference.name) && (!f.tier || tierOf(row, season) === f.tier);
}

/**
 * The Data API reads (each an extra equality filter on the season table) whose rows, together, are
 * exactly the rows `keepRow` keeps: every row the filter wants is in one of them, and no read returns
 * a row the filter drops, so each read's top N holds the filter's top N and none of its slots go to
 * discarded rows. A tier reads the producer's fbs_class, which agrees with `tierOf` everywhere except
 * the Big East (to 2012, which fbs_class calls P5): those seasons' Power reads go conference by
 * conference plus Notre Dame, and their Group read adds the Big East.
 */
export function filterQueries(f: BoardFilter, season: number): Record<string, string>[] {
    if (f.conference) return [{ [f.conference.column ?? 'conference']: f.conference.name }];
    if (!f.tier) return [];
    const four = season >= POWER_FOUR_FROM;
    const bigEast = season <= BIG_EAST_LAST_SEASON;
    if (f.tier === 'p4') {
        if (!bigEast) return [{ fbs_class: four ? 'P4' : 'P5' }];
        const reads: Record<string, string>[] = [...POWER_FOUR, ...PAC].map((conference) => ({ conference }));
        return [...reads, { team_id: String(NOTRE_DAME_ID) }];
    }
    return [{ fbs_class: four ? 'G6' : 'G5' }, ...(bigEast ? [{ conference: BIG_EAST }] : [])];
}

/**
 * One board from several reads: rows deduped by `key`, kept by `keep`, ordered by `sortBy`
 * (ascending or not, nulls last, as the Data API orders) and cut at `limit`.
 */
export function mergeBoard<T>(lists: readonly T[][], keep: (row: T) => boolean, sortBy: string, ascending: boolean, limit: number, key: (row: T) => string): T[] {
    const seen = new Set<string>();
    const rows: T[] = [];
    for (const row of lists.flat()) {
        const k = key(row);
        if (seen.has(k) || !keep(row)) continue;
        seen.add(k);
        rows.push(row);
    }
    const num = (row: T) => {
        const v = (row as Record<string, unknown>)[sortBy];
        const n = v === null || v === undefined || v === '' ? NaN : Number(v);
        return Number.isFinite(n) ? n : null;
    };
    return rows.toSorted((a, b) => {
        const x = num(a), y = num(b);
        if (x === null || y === null) return x === null ? (y === null ? 0 : 1) : -1;
        return ascending ? x - y : y - x;
    }).slice(0, limit);
}

/**
 * A filter as query parameters to append to a board URL (`&conference=sec`), by slug and tier: the
 * dropdowns keep it across season, category and metric switches.
 */
export function filterSearch(conference?: string | null, tier?: string | null): string {
    return (conference ? `&conference=${encodeURIComponent(conference)}` : '') + (tier ? `&tier=${encodeURIComponent(tier)}` : '');
}

/**
 * The dropdowns' one filter select (All FBS, then Power / Group, then each conference), so a
 * conference and a tier can never both be picked: its option value for a filter is '' (All FBS),
 * `tier:<p4|g6>` or `conference:<slug>`. A conference wins, as in parseBoardFilter.
 */
export function filterChoice(conference?: string | null, tier?: string | null): string {
    if (conference) return `conference:${conference}`;
    return tier ? `tier:${tier}` : '';
}

/** A filter select value back to the query parameters filterSearch writes: one of the two, never both. */
export function filterChoiceSearch(choice: string): string {
    const at = choice.indexOf(':');
    const [kind, value] = at < 0 ? ['', ''] : [choice.slice(0, at), choice.slice(at + 1)];
    if (kind === 'conference') return filterSearch(value, '');
    if (kind === 'tier') return filterSearch('', value);
    return '';
}
