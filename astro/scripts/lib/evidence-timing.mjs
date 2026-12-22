// This is a cost report for recorded samples, including interrupted runs.
// Never include query strings or untrusted Markdown from a route in a job summary.
export function timingSummary(text) {
    const rows = [];
    let invalid = 0;
    for (const line of text.split('\n')) {
        if (!line.trim()) continue;
        try {
            const row = JSON.parse(line);
            if (['page', 'lighthouse'].includes(row?.phase) && typeof row.route === 'string'
                && Number.isSafeInteger(row.ms) && row.ms >= 0) {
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
            const path = sample.route.split(/[?#]/)[0];
            const label = /^\/[\w./-]*$/.test(path) ? path : '(other)';
            const runs = Number.isSafeInteger(sample.runs) ? ' · ' + sample.runs + ' measured runs' : '';
            output.push('- `' + label + '` · ' + (sample.ms / 1000).toFixed(1) + ' s' + runs);
        }
        output.push('');
    }
    if (invalid) output.push('Incomplete or invalid timing records omitted · ' + invalid);
    return output.join('\n');
}
