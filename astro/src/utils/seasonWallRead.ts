/** What a tap on a season wall reads out: the row's own cells, the minute under the finger and the clock there. The page's script; components/nba/SeasonWall.astro. */
const signed = (v: number, digits: number) => (Number(v.toFixed(digits)) === 0 ? 'level' : `${v > 0 ? 'up' : 'down'} ${Math.abs(v).toFixed(digits)}`);

/** "Q3, 7:00 left: up 12". `minute` counts from 0; the cells hold the lead at the end of each. */
export function readCell(cells: readonly number[], minute: number, periods: number, periodMinutes: number, digits = 0): string | null {
    if (!(minute >= 0 && minute < cells.length)) return null;
    const regulation = periods * periodMinutes, over = minute >= regulation, period = over ? Math.floor((minute - regulation) / 5) : Math.floor(minute / periodMinutes);
    const left = over ? 4 - ((minute - regulation) % 5) : periodMinutes - 1 - (minute % periodMinutes);
    const name = over ? `OT${period ? period + 1 : ''}` : periods === 2 ? `${period ? '2nd' : '1st'} half` : `Q${period + 1}`;
    return `${name}, ${left ? `${left}:00 left` : 'the end'}: ${signed(cells[minute], digits)}`;
}

export function initSeasonWall(doc: Document): void {
    const out = doc.getElementById('wall-read');
    const root = doc.getElementById('season-wall-board');
    if (!out || !root) return;
    const show = (e: PointerEvent | MouseEvent) => {
        const svg = (e.target as Element | null)?.closest<SVGElement>('svg[data-cells]');
        if (!svg) return;
        const box = svg.getBoundingClientRect(), width = Number(svg.dataset.width), cells = svg.dataset.cells!.split(',').map(Number);
        const text = readCell(cells, Math.floor(((e.clientX - box.left) / box.width) * width), Number(root.dataset.periods), Number(root.dataset.minutes), Number(svg.dataset.digits ?? 0));
        if (text) out.textContent = `${svg.dataset.game}. ${text}.`;
    };
    root.addEventListener('click', show);
    root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(e); });
}
