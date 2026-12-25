/**
 * Stat leaders by class (ACC-2026-0118, behind 'leaderboard-class-filter'): `?class=fr|so|jr|sr` on the college player
 * boards (/mbb and /wbb leaderboards' player boards, the CFB /year/N/players boards).
 *
 * The class is ESPN's, from the season rosters the Data API already serves (`/v1/{mbb,wbb,cfb}/rosters`,
 * `experience_years` 1-4: Freshman to Senior; text in basketball, a double in CFB, null when ESPN lists none). ESPN has
 * no redshirt flag and no fifth year, so a fifth-year senior is a senior and there are only these four classes. A player
 * whose class is unknown is left off a class board and is never dropped from an unfiltered one. CFB rosters hold each
 * season's own class from ROSTER_DETAIL_FIRST_SEASON (utils/depthChart.ts) on; earlier CFB boards have no class filter.
 */

export type PlayerClass = 'fr' | 'so' | 'jr' | 'sr';
export const CLASSES: readonly PlayerClass[] = ['fr', 'so', 'jr', 'sr'];

/** The roster's `experience_years` for each class. */
export const CLASS_YEARS: Record<PlayerClass, number> = { fr: 1, so: 2, jr: 3, sr: 4 };
export const CLASS_LABEL: Record<PlayerClass, string> = { fr: 'Freshmen', so: 'Sophomores', jr: 'Juniors', sr: 'Seniors' };
/** the singular, for "the SEC freshman class" */
export const CLASS_NOUN: Record<PlayerClass, string> = { fr: 'freshman', so: 'sophomore', jr: 'junior', sr: 'senior' };

/** The class a request asks for; anything else is no class filter. */
export function parseClass(params: URLSearchParams): PlayerClass | undefined {
    const asked = (params.get('class') ?? '').toLowerCase();
    return (CLASSES as readonly string[]).includes(asked) ? (asked as PlayerClass) : undefined;
}

/**
 * An id as the integer key both sides of the join compare on: the rosters' `athlete_id` is text ('5210795'),
 * shot_quality_season's `person_id` a number, ncaa_rapm's `player_id` text. A value that is not a whole number
 * (null, '', a fractional float, a float-cast string like '123.0') has no key, so it can never match; nothing is cast to
 * make it match.
 */
export function idKey(v: unknown): string | null {
    // only a whole number or a string of digits: '1e3', '0x10', ' 5 ', '5.0' and true are not ids
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
    return Number.isSafeInteger(n) ? String(n) : null;
}

export function idSet(values: readonly unknown[]): Set<string> {
    const ids = new Set<string>();
    for (const v of values) {
        const k = idKey(v);
        if (k !== null) ids.add(k);
    }
    return ids;
}

/** Keep a row whose `col` is one of `ids`. */
export const inClass = (ids: ReadonlySet<string>, col: string) => (row: Record<string, unknown>): boolean => {
    const k = idKey(row[col]);
    return k !== null && ids.has(k);
};

/** The board caption's line: what the filter is and where the class comes from. */
export const classNote = (cls: PlayerClass): string =>
    `${CLASS_LABEL[cls]} only: the class is ESPN's season roster listing (no redshirt or fifth-year label), and a player with no listed class is left out.`;
