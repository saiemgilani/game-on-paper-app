/** What a season wall reads out: one row's lead and the clock at the minute under the finger, or at the one its game menu and minute slider are on, which the
 * keyboard reaches. The page's script; components/nba/SeasonWall.astro. */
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
    const game = doc.querySelector('#wall-game') as unknown as HTMLSelectElement, slider = doc.querySelector('#wall-minute') as unknown as HTMLInputElement;
    // the menu lists the rows that have cells, in the table's order
    const rows = [...root.querySelectorAll<SVGElement>('svg[data-cells]')];
    const read = (row: number, minute: number) => {
        const svg = rows[row], cells = svg.dataset.cells!.split(',').map(Number);
        const text = readCell(cells, minute, Number(root.dataset.periods), Number(root.dataset.minutes), Number(svg.dataset.digits ?? 0));
        if (!text) return;
        out.textContent = `${svg.dataset.game}. ${text}.`;
        game.value = String(row);
        slider.max = String(cells.length);
        slider.value = String(minute + 1);
    };
    const show = (e: PointerEvent | MouseEvent) => {
        const svg = (e.target as Element | null)?.closest<SVGElement>('svg[data-cells]');
        if (!svg) return;
        const box = svg.getBoundingClientRect();
        read(rows.indexOf(svg), Math.floor(((e.clientX - box.left) / box.width) * Number(svg.dataset.width)));
    };
    slider.addEventListener('input', () => read(Number(game.value), Number(slider.value) - 1));
    // a game without the overtime the slider is in is read at its own end
    game.addEventListener('change', () => read(Number(game.value), Math.min(Number(slider.value), rows[Number(game.value)].dataset.cells!.split(',').length) - 1));
    root.addEventListener('click', show);
    root.addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') show(e); });
}
