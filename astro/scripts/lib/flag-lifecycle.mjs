// Scope the first manual pass by file count. A literal is not proof that a gate is safe to remove.
export function lifecycleReport({ shallow, unknown, rows }) {
    const counts = new Map();
    const review = [];
    for (const row of rows) {
        const group = counts.get(row.owner) ?? { on: 0, preview: 0, off: 0, gated: 0 };
        group[row.state]++;
        if (row.resolverGate) group.gated++;
        counts.set(row.owner, group);

        const reasons = [...row.errors];
        if (!row.references) reasons.push('verify dynamic use');
        if (!row.stateSince) reasons.push('check history');
        if (row.state === 'off') reasons.push('check rollback dependencies');
        if (row.state === 'preview' && row.review.includes('preview for at least 90 days')) reasons.push('review preview age');
        if (row.state === 'on' && row.resolverGate) reasons.push('retain entitlement checks');
        if (row.state === 'on' && !row.resolverGate && row.references > 0 && row.references <= 2) {
            reasons.push('inspect fallback');
        }
        if (row.eligible) reasons.push('eligible for a named retirement review');
        if (row.review.includes('review public release age')) reasons.push('on for at least 30 days');
        if (reasons.length) review.push({ ...row, reasons });
    }

    const lines = [
        '# Feature flag lifecycle review', '',
        shallow ? '**Shallow history.** Verify dates in a full clone.' : 'Dates reflect locally recorded state changes.',
        'Review only. Literal references count files and may miss dynamic callers or include comments.',
        'Start with enabled flags in one or two files without a per-flag gate. Check page access and cache behavior separately.',
        '', '| Owner | On | Preview | Off | With resolver gate |', '| --- | ---: | ---: | ---: | ---: |',
    ];
    for (const [owner, c] of counts) lines.push(`| ${owner} | ${c.on} | ${c.preview} | ${c.off} | ${c.gated} |`);
    if (unknown.length) lines.push('', 'Unknown keys needing review — ' + unknown.join(', '));
    lines.push('', '| Owner | Flag | State | Since | Gate | Files | Review |', '| --- | --- | --- | --- | --- | ---: | --- |');
    for (const r of review.sort((a, b) => a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name))) {
        lines.push(`| ${r.owner} | ${r.name} | ${r.state} | ${r.stateSince ?? 'unknown'} | ${r.resolverGate ?? '—'} | ${r.references} | ${r.reasons.join(', ')} |`);
    }
    return lines.join('\n');
}
