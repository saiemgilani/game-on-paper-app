/**
 * Paper has no menus, so a section cut to a half or a shooter would print as if it were the whole game. This writes a
 * line under each filter row whose menus are off their first option ("Showing: 1st Half"), and returns what removes it.
 */
export function labelFilters(root: ParentNode): () => void {
    const notes: Element[] = [];
    const rows = new Set([...root.querySelectorAll('.panel-body select')].filter((s) => !s.closest('dialog')).map((s) => s.closest('.flex-wrap')));
    for (const row of rows) {
        if (!row) continue;
        const words: string[] = [];
        for (const select of row.querySelectorAll('select')) {
            if (select.selectedIndex < 1) continue;
            // "With" / "Without" sits in a span with the player it is about, and says nothing on its own
            const unit = select.parentElement?.matches('span') ? [...select.parentElement.querySelectorAll('select')] : [select];
            if (unit.at(-1) !== select) continue;
            words.push(unit.map((s) => s.selectedOptions[0]?.textContent?.trim()).join(' '));
        }
        // a two-way switch (All / Non-garbage): its first button is the default
        for (const b of row.querySelectorAll('[role="group"] > button[aria-pressed="true"]:not(:first-child)')) words.push(b.textContent!.trim());
        // "Scoring plays", "Big swings": switches that are off by default
        for (const c of row.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')) words.push(c.labels?.[0]?.textContent?.trim() ?? '');
        if (words.length === 0) continue;
        const note = row.ownerDocument.createElement('p');
        note.className = 'small mb-2';
        note.dataset.printFilters = '';
        note.textContent = `Showing: ${words.join(', ')}`;
        row.insertAdjacentElement('afterend', note);
        notes.push(note);
    }
    return () => notes.splice(0).forEach((n) => n.remove());
}
