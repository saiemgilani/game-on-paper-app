// All modes take a full audit from the same checkout. Only GitHub Actions
// decides who can run the optional draft step. An audit never approves a flag.
export function validateAudit(report) {
    if (report.shallow !== false || report.unknown.length || !report.rows.length || !Array.isArray(report.retired))
        throw new Error('A full, clean flag audit is required');
    const seen = new Set();
    for (const row of report.rows) {
        if (seen.has(row.name) || !row.owner?.trim() || !row.condition?.trim() || row.errors.length ||
            !['release', 'entitlement', 'operational', 'experiment', 'migration'].includes(row.kind))
            throw new Error('Invalid flag metadata for ' + row.name);
        seen.add(row.name);
    }
}

export function selectedFlags(report, input) {
    validateAudit(report);
    if (!/^[a-z0-9][a-z0-9-]*( [a-z0-9][a-z0-9-]*){0,4}$/.test(input))
        throw new Error('Select one to five flags separated by single spaces');
    const names = input.split(' ');
    if (new Set(names).size !== names.length) throw new Error('Duplicate flag');
    for (const name of names) {
        const row = report.rows.find(r => r.name === name);
        if (row?.eligible !== true || row.state !== 'on' || row.kind !== 'release' || row.resolverGate ||
            row.blockers.length || !Number.isInteger(row.ageDays) || row.ageDays < 30)
            throw new Error('Ineligible flag ' + name);
    }
    return names;
}

export function snapshot(report, today) {
    validateAudit(report);
    return {
        observed: today,
        rows: report.rows.map(({ name, state, kind, stateSince, references, blockers, eligible, ageDays }) =>
            ({ name, state, kind, stateSince, references, blockers, eligible, ageDays })),
        retired: report.retired,
    };
}

export function weeklySummary(report, previous) {
    validateAudit(report);
    const { rows } = report;
    const additions = rows.filter(r => !previous.has(r.name)).length;
    const net = rows.length - previous.size;
    const lines = ['# Flag review', '',
        rows.length + ' current flags. Compared with a week ago, ' + additions + ' added and ' +
        (additions - net) + ' removed (net ' + net + ').', '',
        'Age is advisory. Check dynamic references, access, caching and rollback before selecting any flags.', ''];
    for (const [label, subset] of [
        ['Eligible for a draft', rows.filter(r => r.eligible)],
        ['Release flags enabled for 30+ days', rows.filter(r => r.kind === 'release' && r.state === 'on' && r.ageDays >= 30)],
        ['Preview for 90+ days', rows.filter(r => r.state === 'preview' && r.ageDays >= 90)],
        ['No literal consumers', rows.filter(r => !r.references)],
    ]) {
        lines.push('## ' + label + ' (' + subset.length + ')', '');
        for (const row of subset) {
            lines.push('- ' + row.owner + ' / `' + row.name + '`');
            if (row.state === 'on' && !row.eligible && row.consumers?.length) {
                // Include plain repository paths only. This is a Markdown summary.
                for (const path of row.consumers.filter(p => /^src\/[a-zA-Z0-9_./[\]-]+$/.test(p)).slice(0, 8))
                    lines.push('  - `' + path + '`');
            }
        }
        lines.push('');
    }
    return lines.join('\n');
}
