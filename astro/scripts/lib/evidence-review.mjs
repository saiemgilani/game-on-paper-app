// Only IDs from today's public schedule can change the live sample. Never forward
// credentials or accept an upstream URL. A final alone cannot prove the live panel.
export function liveGame(schedule) {
    if (!Array.isArray(schedule?.events)) return null;
    const game = schedule.events.find(e => e?.status?.type?.state === 'in' && /^\d{9}$/.test(e.id));
    return game ? '/nba/game/' + game.id : null;
}

export function routeOrder(entries, changed) {
    const priority = new Set(changed.flatMap(f => entries[f]?.routes ?? []));
    const uses = new Map();
    for (const { routes } of Object.values(entries)) {
        for (const route of new Set(routes)) uses.set(route, (uses.get(route) ?? 0) + 1);
    }
    // Stable sort inside each group. Shared slow routes affect many cards.
    return [...uses.keys()].sort((a, b) => Number(priority.has(b)) - Number(priority.has(a)) || uses.get(b) - uses.get(a));
}

export function reviewQueue(cards, groups) {
    const rows = [], affected = new Map();
    for (const card of cards) {
        const { flag, manifest, checks } = card;
        const owner = Object.keys(groups).find(key => Object.hasOwn(groups[key], flag));
        const gates = manifest.gates ?? [];
        rows.push({ flag, owner, state: card.automated_state, gates, requires: manifest.requires ?? [],
            data: checks.E1.status, tests: checks.E4.status, todo: manifest.todo ?? null });
        const routes = checks.E3.routes.length ? checks.E3.routes : manifest.routes.map(route => ({ route }));
        for (const item of routes) {
            const row = affected.get(item.route) ?? { route: item.route, flags: [], failures: [], unmeasured: [],
                lcp_ms: item.lcp_ms, cls: item.cls };
            row.flags.push(flag);
            const loads = checks.E2.loads.filter(l => l.route === item.route);
            if (item.status === 'fail' || loads.some(l => l.ok === false)) row.failures.push(flag);
            if (!item.status || loads.some(l => l.ok === null)) row.unmeasured.push(flag);
            affected.set(item.route, row);
        }
    }
    return { flags: rows, routes: [...affected.values()].sort((a, b) => b.failures.length - a.failures.length) };
}

export function reviewSummary(index, queue, now = Date.now()) {
    const failed = queue.routes.filter(r => r.failures.length);
    const count = name => queue.flags.filter(f => f.state === name).length;
    return [
        '### Evidence for ' + index.commit + ' (' + index.method + ')',
        'Started ' + index.generated_at + ', ' + Math.round((now - Date.parse(index.generated_at)) / 60000) + ' min ago.',
        count('failing') + ' failing flags, ' + count('incomplete') + ' incomplete. ' +
            queue.flags.filter(f => f.gates.length).length + ' flags require manual gates.',
        'Failing routes: ' + failed.length + ', ' + queue.routes.filter(r => r.unmeasured.length).length + ' partially or fully unmeasured.',
        ...failed.slice(0, 15).map(r => '- `' + r.route + '` affects ' + r.failures.length + ' flags'),
        'See review.json in the run artifact for all routes, registry owners, gates, dependencies and follow-ups.',
        '',
    ].join('\n');
}
