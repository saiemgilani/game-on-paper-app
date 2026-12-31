/**
 * What Plus sells goes below what is free, in every list that mixes them (Jack Purdy's preview feedback, 2026-12-31). `plus` is the
 * list's own " (Plus)" mark, so a list with no marks (every public page until Plus opens) keeps its order and its bytes. No imports: the
 * dropdown islands use this too.
 */
export function freeFirst<T>(items: readonly T[], plus: (item: T) => unknown): T[] {
    return [...items.filter((i) => !plus(i)), ...items.filter((i) => plus(i))];
}

/** The same for a rendered Header menu (components/PlusLast.astro): Plus lines last under their heading, and a heading with only Plus lines last. */
export function plusLinesLast(html: string): string {
    const marked = (s: string) => s.includes('(Plus)');
    if (!marked(html)) return html;
    const groups = html.split(/(?=<h6 class="dropdown-header")/).map((group) => {
        const lines = group.match(/<li\b[\s\S]*?<\/li>/g) ?? [];
        const head = lines.length ? group.slice(0, group.indexOf(lines[0]!)) : group;
        return { html: head + freeFirst(lines, marked).join(''), plus: lines.length > 0 && lines.every(marked) };
    });
    return freeFirst(groups, (g) => g.plus).map((g) => g.html).join('');
}
