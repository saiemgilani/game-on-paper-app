/**
 * Reads one of our release files. Quoted fields may hold commas, doubled quotes and line breaks. Only the columns asked for are kept, because
 * the roster file is 3 MB and four of its eleven columns are used. A file without one of them throws: a renamed column must fail, not read as blank.
 */
export function readCsv<const C extends string>(text: string, columns: readonly C[]): Record<C, string>[] {
    const rows: Record<C, string>[] = [];
    let at: number[] | null = null;
    let row: string[] = [];
    const endRow = () => {
        if (row.length === 1 && row[0] === '') { row = []; return; }
        if (!at) {
            const head = row;
            at = columns.map((c) => head.indexOf(c));
            const gone = columns.filter((_, i) => at![i] < 0);
            if (gone.length) throw new Error(`the file has no column ${gone.join(', ')}`);
        } else {
            const kept = {} as Record<C, string>;
            for (let i = 0; i < columns.length; i++) kept[columns[i]] = row[at[i]] ?? '';
            rows.push(kept);
        }
        row = [];
    };
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    while (i < text.length) {
        let field = '';
        if (text[i] === '"') {
            i++;
            for (;;) {
                const q = text.indexOf('"', i);
                if (q < 0) throw new Error('the file ends inside a quoted field');
                field += text.slice(i, q);
                i = q + 1;
                if (text[i] !== '"') break;
                field += '"';
                i++;
            }
        }
        const from = i;
        while (i < text.length && text[i] !== ',' && text[i] !== '\n') i++;
        field += text.slice(from, text[i - 1] === '\r' && text[i] !== ',' && i > from ? i - 1 : i);
        row.push(field);
        if (text[i] === ',') {
            i++;
            if (i === text.length) row.push('');
        } else {
            i++;
            endRow();
        }
    }
    if (row.length) endRow();
    if (!at) throw new Error('the file is empty');
    return rows;
}

/** A number, or null for a blank, NA or anything else that is not one. */
export const num = (v: string): number | null => {
    const n = v.trim() === '' ? NaN : Number(v);
    return Number.isFinite(n) ? n : null;
};
