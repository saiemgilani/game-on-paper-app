// This is a cost report for recorded samples, including interrupted runs.
// Never include query strings or untrusted Markdown from a route in a job summary.
function pathLabel(route) {
    const path = route.split(/[?#]/, 1)[0];
    return /^\/(?!\/)[\w./-]{0,159}$/.test(path) ? path : '(other)';
}

// Variants share a pathname. Keep their total cost separate from the
// slowest single sample so the largest family cannot crowd out the rest.
function repeatedCosts(samples) {
    const paths = new Map();
    for (const row of samples) {
        const label = pathLabel(row.route);
        if (label === '(other)') continue;
        const group = paths.get(label) ?? { label, count: 0, ms: 0 };
        group.count++;
        group.ms += row.ms;
        paths.set(label, group);
    }
    const repeated = [...paths.values()].filter(group => group.count > 1)
        .sort((a, b) => b.ms - a.ms || a.label.localeCompare(b.label));
    if (!repeated.length) return [];
    return ['', 'Repeated paths by total cost', '', ...repeated.slice(0, 5).map(group =>
        '- ' + '`' + group.label + '`' + ' · ' + group.count + ' samples · ' + (group.ms / 1000).toFixed(1) + ' s')];
}

export function timingSummary(text) {
    const rows = [];
    let invalid = 0;
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            const row = JSON.parse(line);
            if (['page', 'lighthouse'].includes(row?.phase) && typeof row.route === 'string'
                && Number.isSafeInteger(row.ms) && row.ms >= 0
                && (row.runs === undefined || (Number.isSafeInteger(row.runs) && row.runs >= 0))) {
                rows.push(row);
                continue;
            }
        } catch { /* interrupted append */ }
        invalid++;
    }
    const output = ['### Recorded route times (independent of publication)', ''];
    for (const phase of ['page', 'lighthouse']) {
        const samples = rows.filter(r => r.phase === phase).sort((a, b) => b.ms - a.ms);
        const seconds = samples.reduce((total, r) => total + r.ms, 0) / 1000;
        output.push(`**${phase}** · ${samples.length} samples · ${seconds.toFixed(1)} cumulative seconds`, '');
        for (const sample of samples.slice(0, 5)) {
            const label = pathLabel(sample.route);
            const runs = Number.isSafeInteger(sample.runs) ? ' · ' + sample.runs + ' measured runs' : '';
            output.push('- `' + label + '` · ' + (sample.ms / 1000).toFixed(1) + ' s' + runs);
        }
        output.push(...repeatedCosts(samples));
        if (phase === 'lighthouse' && samples.length) {
            const zero = samples.filter(row => row.runs === 0);
            const unknown = samples.filter(row => row.runs === undefined).length;
            const ms = zero.reduce((sum, row) => sum + row.ms, 0);
            output.push('', 'Samples without runs · ' + zero.length + ' · ' + (ms / 1000).toFixed(1)
                + ' s · Unknown run counts · ' + unknown);
        }
        output.push('');
    }
    if (invalid) output.push('Incomplete or invalid timing records omitted · ' + invalid);
    return output.join('\n');
}
