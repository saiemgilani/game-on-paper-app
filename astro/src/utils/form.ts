/**
 * The Form page (S1, 'form'): who is playing best right now, over a player's last N dropbacks, carries or targets, or an
 * offense's last N plays, against the window before it, his form entering the season, or his career before it. Every value
 * is the producer's (`{league}.rolling_windows`, resources/form.ts); this parses the view from the URL, picks and orders
 * the rows, and labels them. Windows count events, not games, so a backup's last 100 dropbacks compare fairly with a
 * starter's, and they cross seasons. Kept free of the Data API client so the middleware can import the path gate.
 */
import { leaguePath } from './league';
import { generateMarginalString, numberOrNull, roundNumber } from './misc';

export const FORM_FLAG = 'form';
export type FormLeague = 'cfb' | 'nfl';

/** One `rolling_windows` row as the page reads it (resources/form.ts FORM_COLUMNS), ids as strings in both leagues. */
export interface FormRow {
    /** ESPN's athlete id, or the team id on a team row */
    entity_id: string;
    entity_name: string;
    /** the team of the entity's latest play */
    team_id: string;
    /** that team as the site's boards name it: the school, or the NFL abbreviation */
    team: string;
    /** the mean over the last N events */
    cur: number | null;
    /** the N events before those; null without a full window of them */
    prev: number | null;
    /** the last N events BEFORE the season began (the producer's name is older than its meaning); null without a full window of them */
    season_start: number | null;
    /** every event before the last N; null without a full window of them */
    career_baseline: number | null;
    delta_prev: number | null;
    delta_season: number | null;
    delta_career: number | null;
    /** 1 = the biggest rise on delta_prev, among every row with a full window before the last one (FCS teams included) */
    delta_prev_rank: number | null;
    last_event_date: string;
    /** the newest play in the season's data, the same on every row */
    as_of_date: string;
}

export const FORM_UNITS = {
    dropback: { label: 'Dropbacks', entity: 'player', windows: [50, 100, 300] },
    carry: { label: 'Carries', entity: 'player', windows: [50, 100] },
    target: { label: 'Targets', entity: 'player', windows: [30, 60] },
    play: { label: 'Team Plays', entity: 'team', windows: [150, 300] },
} as const satisfies Record<string, { label: string; entity: 'player' | 'team'; windows: readonly number[] }>;
export type FormUnit = keyof typeof FORM_UNITS;

/** The producer's metric names; a change is in EPA, or in percentage points. */
export const FORM_METRICS = {
    epa: { label: 'EPA/Play', unit: 'EPA', pct: false },
    success_rate: { label: 'Success Rate', unit: 'pp', pct: true },
} as const;
export type FormMetric = keyof typeof FORM_METRICS;

export const FORM_BASES = {
    prev: { column: 'prev', delta: 'delta_prev', label: (n: number) => `Previous ${n}`, hover: (n: number, unit: string) => `The ${n} ${unit} before the last ${n}` },
    season: { column: 'season_start', delta: 'delta_season', label: () => 'Entering Season', hover: (n: number, unit: string) => `The last ${n} ${unit} before the season began` },
    career: { column: 'career_baseline', delta: 'delta_career', label: () => 'Career', hover: (n: number, unit: string) => `All ${unit} before the last ${n}` },
} as const;
export type FormBasis = keyof typeof FORM_BASES;

export const FORM_VIEWS = { hottest: 'Hottest', improved: 'Most Improved', coldest: 'Coldest' } as const;
export type FormView = keyof typeof FORM_VIEWS;

/**
 * Per-play standard deviation of EPA, for the noise rule (deltaClass). Measured 2026-12-16 on the 2025 ESPN play-by-play
 * (cfb and nfl `play_by_play_2025.parquet`), over the plays the producer's windows count: downs 1-4 from scrimmage with an
 * EPA, regular season and postseason, a named player; college on FBS offenses, as the page is. 56,671 / 58,231 / 50,667 /
 * 115,235 college and 20,009 / 14,962 / 17,473 / 35,018 NFL dropbacks / carries / targets / plays. Success's was
 * 0.495 to 0.500 on all eight.
 */
export const PLAY_SD: Record<FormLeague, Record<FormUnit, number>> = {
    cfb: { dropback: 1.68, carry: 1.18, target: 1.51, play: 1.46 },
    nfl: { dropback: 1.60, carry: 1.00, target: 1.56, play: 1.39 },
};
export const SUCCESS_SD = 0.5;

export interface FormState {
    unit: FormUnit;
    metric: FormMetric;
    windowN: number;
    basis: FormBasis;
    view: FormView;
    /** ?active=: only those who played in the last activeDays (1), everyone (0), or the page's default (absent; activeByDefault) */
    active: boolean | null;
}

/** The window a unit opens on: `n` when the unit has it, else 100, else its shortest. */
export function windowFor(unit: FormUnit, n: number): number {
    const windows: readonly number[] = FORM_UNITS[unit].windows;
    return windows.includes(n) ? n : windows.includes(100) ? 100 : windows[0];
}

// own keys only: `in` would accept inherited names like "toString"
const pick = <T extends string>(map: Record<T, unknown>, v: string | null | undefined, fallback: T): T => (v != null && Object.hasOwn(map, v) ? v as T : fallback);

/** The view in the URL. Anything unknown falls back to the default rather than a 404, as `?sort=` does on the boards. */
export function parseFormState(q: URLSearchParams): FormState {
    const unit = pick(FORM_UNITS, q.get('unit'), 'dropback');
    const [n, basis] = (q.get('window') ?? '').split('-');
    const active = q.get('active');
    return {
        unit,
        metric: pick(FORM_METRICS, q.get('metric'), 'epa'),
        windowN: windowFor(unit, Number(n)),
        basis: pick(FORM_BASES, basis, 'prev'),
        view: pick(FORM_VIEWS, q.get('view'), 'hottest'),
        active: active === '1' ? true : active === '0' ? false : null,
    };
}

export function formHref(league: FormLeague, season: number, s: FormState): string {
    const q = new URLSearchParams({ unit: s.unit, metric: s.metric, window: `${s.windowN}-${s.basis}`, view: s.view });
    if (s.active !== null) q.set('active', s.active ? '1' : '0');
    return leaguePath(league, `/year/${season}/form?${q}`);
}

/** The query of a view the URL asked for, as formHref writes it; '' for the default view. Only what parseFormState accepts survives. */
export function formSearch(q: URLSearchParams): string {
    const query = (s: FormState) => new URL(formHref('cfb', 0, s), 'https://gameonpaper.com').search;
    const asked = query(parseFormState(q));
    return asked === query(parseFormState(new URLSearchParams())) ? '' : asked;
}

const DAY = 86_400_000;

/** The months of each league's postseason, by the data's newest play: the bowls and playoff, and the NFL's through the Super Bowl. */
const POSTSEASON_MONTHS: Record<FormLeague, readonly string[]> = { cfb: ['12', '01'], nfl: ['01', '02'] };

/**
 * How many days back "played lately" reaches: the filter (activeRows), its label and the page's default (activeByDefault)
 * all read it here. 14, and 35 once the data's newest play (`asOf`) is in the league's postseason: a college team can wait
 * over four weeks for its bowl, the Super Bowl comes two weeks after the game before it, and most teams are done by then,
 * so 14 days would leave the last few standing (4 of 32 offenses after the 2025 Super Bowl).
 */
export function activeDays(league: FormLeague, asOf: string): number {
    return POSTSEASON_MONTHS[league].includes(asOf.slice(5, 7)) ? 35 : 14;
}

/** Rows whose last play is within activeDays of the data's newest one. It drops anyone who has not played lately, whatever the reason. */
export function activeRows(league: FormLeague, rows: FormRow[]): FormRow[] {
    // a date that does not parse is NaN, which is never within the window
    return rows.filter((r) => Date.parse(r.as_of_date) - Date.parse(r.last_event_date) <= activeDays(league, r.as_of_date) * DAY);
}

/**
 * Whether the page opens on activeRows: while the data's newest play is within activeDays of `now`, so through the season
 * and the 35 days after its last game. From then on nobody has played lately, and the page opens on everyone.
 */
export function activeByDefault(league: FormLeague, rows: FormRow[], now: number): boolean {
    return rows.length > 0 && now - Date.parse(rows[0].as_of_date) <= activeDays(league, rows[0].as_of_date) * DAY;
}

/** `pos`: the row's place in the whole ordering, a tie sharing its first place plus .5, which formatRank prints as T-n. */
export interface FormEntry { r: FormRow; pos: number }
const FORM_TABLE_ROWS = 25;
const FORM_SIDE_ROWS = 10;

/**
 * The rows a view shows. Hottest and Coldest: the top 25 by the last window. Most Improved: the 10 biggest rises on the
 * chosen basis, then (`bottom`) the 10 biggest drops, worst last. A row with nothing to compare with on that basis has no
 * change, and no place in any of the three orders.
 */
export function formRows(rows: FormRow[], view: FormView, basis: FormBasis): { top: FormEntry[]; bottom: FormEntry[] } {
    const { delta } = FORM_BASES[basis];
    const key = view === 'improved' ? delta : 'cur';
    const sign = view === 'coldest' ? 1 : -1;
    const sorted = rows.flatMap((r) => { const v = numberOrNull(r[key]); return v === null || numberOrNull(r[delta]) === null ? [] : [{ r, v }]; })
        .sort((a, b) => sign * (a.v - b.v) || a.r.entity_name.localeCompare(b.r.entity_name));
    let first = 0;
    const entries = sorted.map(({ r, v }, i) => {
        if (v !== sorted[first].v) first = i;
        const tied = first !== i || sorted[i + 1]?.v === v;
        return { r, v, pos: first + 1 + (tied ? 0.5 : 0) };
    });
    if (view !== 'improved') return { top: entries.slice(0, FORM_TABLE_ROWS), bottom: [] };
    return { top: entries.filter((e) => e.v > 0).slice(0, FORM_SIDE_ROWS), bottom: entries.filter((e) => e.v < 0).slice(-FORM_SIDE_ROWS) };
}

export function formatValue(metric: FormMetric, v: unknown): string {
    const x = numberOrNull(v);
    if (x === null) return '—';
    return FORM_METRICS[metric].pct ? `${roundNumber(x * 100, 1, 1)}%` : roundNumber(x, 2, 2);
}

/** "+0.12 EPA", "-3.1 pp": the unit is always spelled out, and a change in a rate is never a bare %. */
export function formatDelta(metric: FormMetric, delta: unknown): string {
    const d = numberOrNull(delta);
    if (d === null) return '—';
    const { pct, unit } = FORM_METRICS[metric];
    return `${pct ? generateMarginalString(d * 100, 1, 1) : generateMarginalString(d, 2, 2)} ${unit}`;
}

/**
 * The Change cell's class: gray when the change is under one standard error of the difference between two separate
 * windows of n events, sd * sqrt(2/n); else the site's good and bad, green up and purple down.
 * That is exact for the previous window only. On the other two bases it is an upper bound on the standard error, so a
 * gray change there may still be real: the career side holds n events or more, and the last n events before the season
 * are also in the last window until n have been played this season (the rows do not say how many have), so the two
 * share plays that cancel out of the change.
 */
export function deltaClass(metric: FormMetric, delta: unknown, windowN: number, unit: FormUnit, league: FormLeague): string {
    const d = numberOrNull(delta);
    const sd = metric === 'success_rate' ? SUCCESS_SD : PLAY_SD[league][unit];
    if (d === null || Math.abs(d) < sd * Math.sqrt(2 / windowN)) return 'text-muted';
    return d > 0 ? 'hulk-text-green' : 'hulk-text-purple';
}

export function deltaArrow(delta: unknown): string {
    const d = numberOrNull(delta) ?? 0;
    return d > 0 ? '▲' : d < 0 ? '▼' : '';
}

/** `/form`, `/year/<y>/form` and the `/nfl` twins, segment-exact. */
export function isFormPath(pathname: string): boolean {
    return /^(\/nfl)?(\/year\/[^/]+)?\/form\/?$/.test(pathname);
}
