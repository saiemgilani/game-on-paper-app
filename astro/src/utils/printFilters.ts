/**
 * Paper has no menus, so a section cut to a half or a shooter would print as if it were the whole game. This writes a
 * line under each filter row that is off its first option ("Showing: 1st Half"), and returns what removes it.
 */
// All / Non-garbage, All / Q1 / Q2: only a switch with an "All" cuts the section; the rest (Share / FG%) change its view
const cut = (group: Element) => group.querySelector(':scope > button')?.textContent?.trim() === 'All'
    ? [...group.querySelectorAll(':scope > button[aria-pressed="true"]')].slice(0, 1).map((b) => b.textContent!.trim()).filter((t) => t !== 'All') : [];

export function labelFilters(root: ParentNode): () => void {
    const notes: Element[] = [];
    const inPanel = (selector: string) => [...root.querySelectorAll(`.panel-body ${selector}`)].filter((c) => !c.closest('dialog'));
    const rows = new Set([
        ...inPanel('select').map((s) => s.closest('.flex-wrap')),
        // a switch with no menu in its row is a row of its own (a shot chart's periods)
        ...inPanel('[role="group"]').filter((g) => cut(g).length > 0).map((g) => g.parentElement!.closest('.flex-wrap') ?? g),
        // and so is a ticked box with neither (the lineups' smallest sample)
        ...inPanel('input[type="checkbox"]:checked').map((c) => c.closest('.flex-wrap')),
    ]);
    for (const row of rows) {
        if (!row) continue;
        const words: string[] = [];
        let sort = '';
        for (const select of row.querySelectorAll('select')) {
            if (select.selectedIndex < 1) continue;
            // an order leaves nothing out
            if (select.dataset.driveChoice === 'sort') { sort = `Sorted by: ${select.selectedOptions[0].textContent!.trim()}`; continue; }
            // "With" / "Without" sits in a span with the player it is about, and says nothing on its own
            const unit = select.parentElement?.matches('span') ? [...select.parentElement.querySelectorAll('select')] : [select];
            if (unit.at(-1) !== select) continue;
            words.push(unit.map((s) => s.selectedOptions[0]?.textContent?.trim()).join(' '));
        }
        for (const g of [row, ...row.querySelectorAll('[role="group"]')]) if (g.matches('[role="group"]')) words.push(...cut(g));
        // "Scoring plays", "Big swings": switches that are off by default
        for (const c of row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')) words.push(c.labels?.[0]?.textContent?.trim() ?? '');
        const text = [words.length > 0 && `Showing: ${words.join(', ')}`, sort].filter(Boolean).join('. ');
        if (!text) continue;
        const note = row.ownerDocument.createElement('p');
        note.className = 'small mb-2';
        note.dataset.printFilters = '';
        note.textContent = text;
        row.insertAdjacentElement('afterend', note);
        notes.push(note);
    }
    return () => notes.splice(0).forEach((n) => n.remove());
}
