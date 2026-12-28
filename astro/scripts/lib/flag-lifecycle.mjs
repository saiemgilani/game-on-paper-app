// Files can be reordered or moved in one commit. Reset the age only when
// a name actually disappears at a commit boundary, even if later re-added 'on'.
export function stateHistory(history) {
    const first = new Map();
    const last = new Map();
    const removed = new Map();
    for (const commit of history.split(/^@(?=\d{4}-\d\d-\d\d )/m).slice(1)) {
        const [header, ...lines] = commit.split('\n');
        const [date, sha] = header.trim().split(' ');
        const added = new Map();
        const deleted = new Set();
        for (const line of lines) {
            const match = /^([+-])\s*['"]([\w-]+)['"]:\s*['"](on|preview|off)['"]/.exec(line);
            if (!match) continue;
            const [, change, name, state] = match;
            if (change === '+') added.set(name, state);
            else deleted.add(name);
        }
        for (const name of deleted) {
            if (added.has(name)) continue;
            last.delete(name);
            removed.set(name, { name, retired: date, sha });
        }
        for (const [name, state] of added) {
            if (!first.has(name)) first.set(name, date);
            if (last.get(name)?.state !== state) last.set(name, { state, date });
            removed.delete(name);
        }
    }
    return { first, last, removed };
}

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
        if (row.state === 'on' && !row.resolverGate && (!row.kind || row.kind === 'release') && row.references > 0 && row.references <= 2) {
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
    const shared = shallow ? [] : rows.filter(r => r.state === 'on' && r.kind === 'release' && r.ageDays >= 30
        && Array.isArray(r.consumers) && r.consumers.length > 1);
    if (shared.length) {
        lines.push('', '## Shared releases observed for at least 30 days', '',
            'Review the callers together. File counts include literal matches and do not authorize removal.', '');
        for (const r of shared.toSorted((a, b) => a.consumers.length - b.consumers.length || a.name.localeCompare(b.name))) {
            lines.push('- ' + r.name + ' (' + r.owner + ', ' + r.consumers.length + ' files) · '
                + r.consumers.slice(0, 3).map(file => '`' + file + '`').join(', '));
        }
    }
    if (unknown.length) lines.push('', 'Unknown keys needing review — ' + unknown.join(', '));
    lines.push('', '| Owner | Flag | State | Since | Gate | Files | Review |', '| --- | --- | --- | --- | --- | ---: | --- |');
    for (const r of review.sort((a, b) => a.owner.localeCompare(b.owner) || a.name.localeCompare(b.name))) {
        lines.push(`| ${r.owner} | ${r.name} | ${r.state} | ${r.stateSince ?? 'unknown'} | ${r.resolverGate ?? '—'} | ${r.references} | ${r.reasons.join(', ')} |`);
    }
    return lines.join('\n');
}
