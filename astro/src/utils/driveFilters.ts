import { selectElement } from './selectElement';

// G23 (ACC-2026-0152), 'game-drive-filters': the game page's Drives section gets a filter and sort bar
// (components/game/drives/DrivesTable.astro). Each drive's summary row carries what the bar reads as data attributes;
// the bar's script (DriveFilterBar.astro) hides and reorders the row pairs (summary + chart) in the page. Pure, so the
// markup and the script share one definition and the tests pin it.

/** What one drive's summary row carries for the bar: the attributes are `data-drive-<key>`. */
export interface DriveFacts {
    /** the offense's ESPN team id */
    team: string
    /** the drive's first period: 1-4, 5 and up overtime */
    period: number
    /** the drive's displayResult as printed in the Result column ('' when in progress) */
    result: string
    /** 'score' (TD, FG), 'turnover' (the red rows), or '' : the section's shading guide */
    group: '' | 'score' | 'turnover'
    /** success rate, total EPA and EPA per play, as the row prints them (unrounded) */
    sr: number
    epa: number
    epaPlay: number
    /** the drive's place in game order, 0-based */
    order: number
}

/** The Result column's red and green, the shading guide's groups (DriveRow.astro classText). */
const TURNOVER_RESULTS = ["TURNOVER", "DOWNS", "MISSED FG", "FUMBLE", "SAFETY", "INT"];
const SCORE_RESULTS = ["TD", "FG"];

const GROUPS = ['score', 'turnover'] as const;

export function driveGroup(result: string | undefined): DriveFacts['group'] {
    if (TURNOVER_RESULTS.includes(result ?? '')) return 'turnover';
    if (SCORE_RESULTS.includes(result ?? '')) return 'score';
    return '';
}

/** The period choices: each quarter, each half, overtime. Values are what `periodMatches` reads. */
export const PERIOD_OPTIONS: [string, string][] = [
    ['q1', 'Q1'], ['q2', 'Q2'], ['q3', 'Q3'], ['q4', 'Q4'], ['h1', '1st half'], ['h2', '2nd half'], ['ot', 'OT'],
];

export function periodMatches(choice: string, period: number): boolean {
    if (!choice) return true;
    if (choice === 'ot') return period >= 5;
    if (choice === 'h1') return period === 1 || period === 2;
    if (choice === 'h2') return period === 3 || period === 4;
    return choice === `q${period}`;
}

/** The result choices: the shading guide's two groups (green, red), then each result the game has (as printed), most common first. */
export function resultOptions(results: string[]): [string, string][] {
    const counts = new Map<string, number>();
    for (const r of results) if (r) counts.set(r, (counts.get(r) ?? 0) + 1);
    const each = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([r]) => [`r:${r}`, r] as [string, string]);
    return [['g:score', 'Scoring drives'], ['g:turnover', 'Turnovers'], ...each];
}

function resultMatches(choice: string, d: Pick<DriveFacts, 'result' | 'group'>): boolean {
    if (!choice) return true;
    if (choice.startsWith('g:')) return d.group === choice.slice(2);
    return d.result === choice.slice(2);
}

export interface DriveChoice { team: string; period: string; result: string; sort: string }

export function driveVisible(c: DriveChoice, d: DriveFacts): boolean {
    return (!c.team || c.team === d.team) && periodMatches(c.period, d.period) && resultMatches(c.result, d);
}

/** The sort choices; '' is game order. Every metric sorts best (highest) first, game order breaking a tie. */
export const SORT_OPTIONS: [string, string][] = [['', 'Game order'], ['sr', 'Success rate'], ['epa', 'Total EPA'], ['epaPlay', 'EPA/play']];

export function compareDrives(sort: string, a: DriveFacts, b: DriveFacts): number {
    if (sort === 'sr' || sort === 'epa' || sort === 'epaPlay') {
        // a drive without the number (NaN) sorts after every drive with one, so the comparator stays consistent
        const [x, y] = [a[sort], b[sort]];
        if (Number.isFinite(x) !== Number.isFinite(y)) return Number.isFinite(x) ? -1 : 1;
        const d = y - x;
        if (d !== 0 && Number.isFinite(d)) return d;
    }
    return a.order - b.order;
}

/** The facts as the row's attributes, for the markup; `readFacts` is its inverse, for the script. */
export function driveDataAttributes(d: DriveFacts): Record<string, string> {
    return {
        'data-drive-team': d.team, 'data-drive-period': String(d.period), 'data-drive-result': d.result,
        'data-drive-group': d.group, 'data-drive-sr': String(d.sr), 'data-drive-epa': String(d.epa),
        'data-drive-epa-play': String(d.epaPlay), 'data-drive-order': String(d.order),
    };
}

export function readFacts(row: { getAttribute(name: string): string | null }): DriveFacts {
    // A missing value must not outrank a real negative EPA.
    const n = (k: string) => Number(row.getAttribute(k)?.trim() || NaN);
    return {
        team: row.getAttribute('data-drive-team') ?? '', period: n('data-drive-period'), result: row.getAttribute('data-drive-result') ?? '',
        group: GROUPS.find((g) => g === row.getAttribute('data-drive-group')) ?? '',
        sr: n('data-drive-sr'), epa: n('data-drive-epa'), epaPlay: n('data-drive-epa-play'), order: n('data-drive-order'),
    };
}

/**
 * Wires every filter bar under `root` (DriveFilterBar.astro): each drive is its summary row and the chart row after it,
 * and they move and hide together. Applied once at load too, so a select the browser restored matches the table.
 */
export function wireDriveFilters(root: ParentNode): void {
    for (const bar of root.querySelectorAll<HTMLElement>('[data-drive-filters]')) {
        const count = bar.querySelector<HTMLElement>('[data-drive-count]');
        const choice = (k: keyof DriveChoice) => selectElement(bar, `[data-drive-choice="${k}"]`)?.value ?? '';
        const apply = () => {
            // A live refresh can replace the entire body or supply a summary
            // without its chart. Never consume the next drive as a detail row.
            const tbody = bar.parentElement?.querySelector(':scope > .table tbody');
            if (!tbody) return;
            const placed = [...tbody.querySelectorAll<HTMLTableRowElement>(':scope > tr[data-drive-order]')];
            const pairs = placed.map(row => ({
                row, chart: row.nextElementSibling?.matches('tr:not([data-drive-order])')
                    ? row.nextElementSibling as HTMLTableRowElement : null, facts: readFacts(row),
            }));
            const c: DriveChoice = { team: choice('team'), period: choice('period'), result: choice('result'), sort: choice('sort') };
            let shown = 0;
            const sorted = [...pairs].sort((a, b) => compareDrives(c.sort, a.facts, b.facts));
            // rows already in place stay put: moving one takes the keyboard focus out of it, and a live page applies this each minute
            const move = sorted.some((p, i) => p.row !== placed[i]);
            for (const p of sorted) {
                const visible = driveVisible(c, p.facts);
                shown += visible ? 1 : 0;
                for (const row of [p.row, p.chart]) {
                    if (!row) continue;
                    if (row.hidden === visible) row.hidden = !visible;
                    if (move) tbody.appendChild(row);
                }
            }
            const message = shown === pairs.length ? '' : `Showing ${shown} of ${pairs.length} drives`;
            if (count && count.textContent !== message) count.textContent = message;
        };
        bar.addEventListener('change', apply);
        apply();
        // a live page's refresh (utils/liveRefresh.ts) adds drives and changes the one under way
        bar.ownerDocument.addEventListener('gop:refreshed', apply);
        bar.ownerDocument.defaultView?.addEventListener('pageshow', event => { if (event.persisted) apply(); });
    }
}
