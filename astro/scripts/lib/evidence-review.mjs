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

function sourceFollowUp({ read, status }) {
    if (read.startsWith('nfl/usage_players?')) return 'Verify the NFL season rebuild and ingestion against counted game credits before promoting the board or tiles.';
    if (status === 'fail') return 'Check the served endpoint, selected columns and sample rows.';
    if (/^(mbb|wbb)\/ncaa_rapm$/.test(read)) return 'Check the NCAA RAPM release for the requested season before retrying its SDV ingestion. Within-team RAPM is a different model.';
    if (/^(mbb|wbb)\/coach_seasons$/.test(read)) return 'Check NCAA coaching roster coverage and the manual SDV coach season build. The nightly job skips college seasons.';
    if (/^(nba|wnba)\/playoff_series_/.test(read) || /^(mbb|wbb)\/tournament_run_/.test(read)) {
        return 'Compare the first completed postseason game with the SDV series or tournament build before treating this as a late feed.';
    }
    return 'Check the producer release and its SDV ingestion.';
}

// Timestamps come from dataset metadata. Only emit normalized UTC instants
// in the Actions summary, never the raw string received over HTTP.
function ingestionTime(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return 'unknown';
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : 'unknown';
}

// Order reviews by dependencies, never by apparent readiness. A partial run
// cannot grade prerequisites outside its selection. Route labels describe
// sample URLs only; paid panels on open pages still need entitlement checks.
export function reviewBatches(rows, groups) {
    const states = Object.assign({}, ...Object.values(groups));
    const pending = new Map(rows.map(row => [row.flag, row]));
    const batches = [];
    while (pending.size) {
        const batch = [];
        for (const row of pending.values()) {
            const deps = [...new Set([...row.requires, ...row.leagues.filter(league =>
                league !== row.flag && Object.hasOwn(groups.basketball ?? {}, league))])];
            if (deps.some(dep => pending.has(dep))) continue;
            batch.push({
                flag: row.flag, owner: row.owner, leagues: row.leagues, surfaces: row.surfaces,
                prerequisites: deps.map(flag => ({ flag, state: states[flag] ?? 'unknown' })),
                gates: row.gates, decision: null, reason: null,
            });
        }
        // Keep measuring the routes even when a prerequisite cycle prevents
        // a safe review order. Report both the cycle and downstream flags.
        if (!batch.length) break;
        batches.push(batch);
        for (const row of batch) pending.delete(row.flag);
    }
    return { reviewBatches: batches, unresolvedPrerequisites: [...pending.keys()] };
}

export function reviewEntry(flag, manifest, groups) {
    const owner = Object.keys(groups).find(key => Object.hasOwn(groups[key], flag));
    const gates = manifest.gates ?? [];
    const surfaces = [...new Set(manifest.routes.map(route => /^\/(admin|plus|pro)(?:[/?]|$)/.exec(route)?.[1] ?? 'site'))];
    return { flag, owner, leagues: manifest.leagues, surfaces, gates, requires: manifest.requires ?? [], todo: manifest.todo ?? null };
}

export function reviewQueue(cards, groups) {
    const rows = [], affected = new Map(), sources = new Map();
    for (const card of cards) {
        const { flag, manifest, checks } = card;
        rows.push({ ...reviewEntry(flag, manifest, groups), state: card.automated_state, data: checks.E1.status, tests: checks.E4.status });
        // E1 probes a read once, even if several preview flags depend on it.
        // Group the follow-up without changing the original freshness grade.
        for (const read of checks.E1.reads ?? []) {
            if (!read.read || !['warn', 'fail'].includes(read.status)) continue;
            const prior = sources.get(read.read);
            // Keep the details of the strongest observation together, including
            // its ingestion stamp. All individual observations remain on the cards.
            const replace = !prior || (prior.status === 'warn' && read.status === 'fail');
            const source = replace ? { ...read, flags: prior?.flags ?? [], followUp: sourceFollowUp(read) } : prior;
            if (!source.flags.includes(flag)) source.flags.push(flag);
            sources.set(read.read, source);
        }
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
    return { flags: rows, ...reviewBatches(rows, groups), sources: [...sources.values()].sort((a, b) => b.flags.length - a.flags.length), routes: [...affected.values()].sort((a, b) => b.failures.length - a.failures.length) };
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
        ...queue.sources.map(s => '- `' + s.read + '` (' + s.status + ', ' + s.flags.length + ' flags, season ' +
            (Number.isInteger(s.newest_season) ? s.newest_season : 'unknown') + ', ingested ' + ingestionTime(s.ingested_at) + '). ' + s.followUp),
        ...(queue.unresolvedPrerequisites.length ? [
            'Hold flags affected by a prerequisite cycle: ' + queue.unresolvedPrerequisites.join(', '),
        ] : []),
        queue.reviewBatches.length + ' dependency rounds for review only. Verify actual plans in the owner matrix before release.',
        'See review.json in the run artifact for all routes, sources, registry owners, gates, dependencies and follow-ups.',
        '',
    ].join('\n');
}
