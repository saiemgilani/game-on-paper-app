import { liveNbaRoute } from './evidence-route-match.mjs';

// Only IDs from today's public schedule can change the live sample. Never forward
// credentials or accept an upstream URL. A final alone cannot prove the live panel.
export function liveGame(schedule) {
    if (!Array.isArray(schedule?.events)) return null;
    for (const event of schedule.events) {
        if (event?.status?.type?.state !== 'in' || !['number', 'string'].includes(typeof event.id)) continue;
        const path = '/nba/game/' + event.id;
        if (liveNbaRoute(path)) return path;
    }
    return null;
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

function sourceFollowUp({ read, status, http, missingGames, partialGames, unexpectedGames, parity }) {
    if (read.startsWith('cfb/game_story_summary?') && http === 400) {
        return 'Verify n_periods, periods_agree and pbp_partial in the served schema, then recheck the partial-game markers.';
    }
    if (read === 'cfb/game_locations' && http === 404) return 'Verify the location table release and both travel seasons before profiling the page.';
    if (http === 404 && /^(nba_stats|wnba_stats|nba|wnba|mbb|wbb)\/(game_player_box_splits|player_season_ranks|ncaa_tournament_games|preseason_outlook|projected_box|projected_box_grades)$/.test(read)) {
        return 'Check the basketball table release and schema mapping, then replay the season sample before testing the preview.';
    }
    if (read === 'nfl/player_props' || read.startsWith('nfl/player_props?')) return 'Verify the licensed publisher, closing lines and Pro access before release.';
    if (/^(nba|wnba|mbb|wbb)\/postseason coverage /.test(read) && status === 'warn') return 'Recheck after the first eligible final.';
    if (read === 'nfl/coordinator_seasons' && http === 404) return 'Check the coordinator release, catalog and serving table before retesting all three views.';
    if (read.startsWith('nfl/usage_players?')) {
        // Public evidence stays aggregate-only. The operator check lists game IDs.
        const counts = [missingGames, partialGames, unexpectedGames];
        const detail = counts.every(n => Number.isSafeInteger(n) && n >= 0)
            ? ' Schedule gaps: ' + missingGames + ' missing, ' + partialGames + ' one-sided, ' + unexpectedGames + ' unexpected.' : '';
        return 'Verify the NFL season rebuild and ingestion against counted game credits before promoting the board or tiles.' +
            detail + (parity === 'pass' ? ' Player totals agree only for credited games.' : '');
    }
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
    // Date.parse silently carries February 30 into March and 24:00 into tomorrow.
    const day = value.slice(0, 10);
    const start = Date.parse(day + 'T00:00:00Z');
    if (!Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== day || Number(value.slice(11, 13)) > 23) return 'unknown';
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

// Return only fixed owner actions. The underlying errors can contain
// provider URLs or protected page details and do not belong in Actions.
export function verificationNeeds({ flag, checks }) {
    const needs = new Set();
    if (checks.E5?.complete === false && checks.E5.shots?.some(s => s.error?.includes('private visual review'))) {
        needs.add('private visual review');
    }
    const loads = checks.E2.loads;
    if (flag === 'bball-latest-strip' && checks.E2.reason?.includes('no live NBA game')) needs.add('live game');
    for (const load of loads) {
        if (load.ok !== null) continue;
        for (const reason of load.problems ?? []) {
            if (reason.startsWith('not measured: preview redirects to admin login by design;')) needs.add('owner login');
            if (reason.startsWith('not measured: needs an entitlement the job does not hold') ||
                /^not measured: needs a verified (plus|pro) test session$/i.test(reason)) needs.add('entitled test session');
        }
    }
    if (['nba-team-cap-sheet', 'nba-cap-value'].includes(flag) && loads.some(l => l.http === 404)) {
        needs.add('cap token, release and team mapping');
    }
    if (flag === 'nfl-props' && checks.E1.status === 'fail') needs.add('NFL props publisher');
    return [...needs];
}

// Rank whole observations, never splice a CLS maximum from one trial
// onto the timing or failure counts of a different one.
function stronger(sample, prior) {
    const rank = item => item.runs === 0 ? 0 : ['pass', 'warn', 'fail'].indexOf(item.status) + 1;
    const difference = rank(sample) - rank(prior);
    if (difference) return difference > 0;
    for (const key of ['failed_runs', 'failed_cls', 'failed_lcp', 'cls', 'lcp_ms', 'runs']) {
        const a = sample[key] ?? -1, b = prior[key] ?? -1;
        if (a !== b) return a > b;
    }
    return false;
}

// Keep the observed deployment next to each route in the run artifact.
// Even for a shared route, never attach a build from just one of its cards.
function routeBuild(index, flags, route) {
    if (index?.method !== 'production-preview') return null;
    const builds = flags.map(flag => {
        const observed = index.flags[flag]?.servedVersions?.[route];
        return Array.isArray(observed) && observed.length === 1 ? observed[0] : null;
    });
    const first = builds[0];
    return typeof first === 'string' && /^[a-f0-9]{40}-[0-9]+$/.test(first)
        && first.startsWith(index.commit + '-') && builds.every(build => build === first) ? first : null;
}

/** @param {{ method: string, commit: string, flags: Record<string, { servedVersions?: Record<string, string[]> }> } | null} [index] */
export function reviewQueue(cards, groups, index = null) {
    const rows = [], affected = new Map(), sources = new Map();
    const observations = new Map();
    for (const card of cards) {
        const { flag, manifest, checks } = card;
        rows.push({ ...reviewEntry(flag, manifest, groups), verification: verificationNeeds(card), state: card.automated_state, data: checks.E1.status, tests: checks.E4.status });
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
        // A partial measurement may omit only some of the manifest. Keep
        // those paths visible, including failures found by the browser probe.
        const measured = new Map();
        const incomplete = new Set();
        for (const sample of checks.E3.routes) {
            if (!sample.status || sample.runs === 0) incomplete.add(sample.route);
            const stored = measured.get(sample.route);
            if (!stored || stronger(sample, stored)) measured.set(sample.route, sample);
        }
        const routes = new Set([...manifest.routes, ...measured.keys()]);
        const failures = checks.E3.routes.filter(item => item.status === 'fail');
        const failed = new Set(failures.map(item => item.route));
        const withoutTrials = new Set(failures.filter(r => r.runs === 0).map(r => r.route));
        for (const route of routes) {
            const item = measured.get(route) ?? { route };
            const row = affected.get(route) ?? { route, flags: [], failures: [], unmeasured: [] };
            // Keep the trial counts and timings from one observation. A
            // missing or passing sibling card must not mask a failed sample.
            // An HTTP failure with zero Lighthouse runs is still a failing
            // preview. Do not let it displace actual trials on a shared URL.
            const previous = observations.get(route);
            if (!previous || stronger(item, previous)) {
                observations.set(route, item);
                row.lcp_ms = item.lcp_ms;
                row.cls = item.cls;
                row.failed_runs = item.failed_runs ?? null;
                if (index) {
                    row.runs = item.runs ?? null;
                    row.failed_cls = item.failed_cls ?? null;
                    row.failed_lcp = item.failed_lcp ?? null;
                }
            }
            row.flags.push(flag);
            const loads = checks.E2.loads.filter(l => l.route === item.route);
            if (failed.has(route) || loads.some(l => l.ok === false)) row.failures.push(flag);
            if (!item.status || incomplete.has(route) || !loads.length || loads.some(l => l.ok == null)) row.unmeasured.push(flag);
            if (withoutTrials.has(route)) {
                row.noTrialFailures ??= [];
                row.noTrialFailures.push(flag);
                const codes = loads.map(l => l.http).filter(http => Number.isInteger(http) && http >= 400 && http < 600);
                row.httpErrors = [...new Set([...(row.httpErrors ?? []), ...codes])].sort();
            }
            affected.set(item.route, row);
        }
    }
    if (index) for (const row of affected.values()) row.servedBuild = routeBuild(index, row.flags, row.route);
    return { flags: rows, ...reviewBatches(rows, groups), sources: [...sources.values()].sort((a, b) => b.flags.length - a.flags.length), routes: [...affected.values()].sort((a, b) => b.failures.length - a.failures.length) };
}

// Group related release tasks without changing individual data or route grades.
// The same table can fail both a season probe and a filtered sample.
export function followUps(queue) {
    const sources = new Map();
    for (const source of queue.sources) {
        const table = source.read.split('?')[0];
        // The NFL checks can fail on both the historical and current season.
        // Keep each season's credit totals together without printing query strings.
        const season = /^nfl\/usage_players\?season=(\d{4})$/.exec(source.read)?.[1];
        const key = season ? source.read : table;
        const prior = sources.get(key);
        const strongest = !prior || (source.status === 'fail' && prior.status !== 'fail') ? source : prior;
        sources.set(key, {
            ...strongest, read: table, ...(season ? { checkedSeason: Number(season) } : {}), probes: (prior?.probes ?? 0) + 1,
            flags: [...new Set([...(prior?.flags ?? []), ...source.flags])].sort(),
        });
    }
    const grades = { pass: 0, warn: 0, fail: 0, unmeasured: 0 };
    const manual = new Map();
    const otherChecks = [];
    for (const row of queue.flags) {
        if (['pass', 'fail', 'warn'].includes(row.data)) grades[row.data]++;
        else {
            grades.unmeasured++;
            otherChecks.push(row.flag);
        }
        if (!row.gates.length) continue;
        const owner = row.owner ?? 'unassigned';
        if (!manual.has(owner)) manual.set(owner, []);
        manual.get(owner).push({ flag: row.flag, gates: row.gates });
    }
    return { grades, sources: [...sources.values()], manual: Object.fromEntries(manual), otherChecks };
}

export function reviewSummary(index, queue, now = Date.now()) {
    const actions = followUps(queue);
    const failed = queue.routes.filter(r => r.failures.length);
    const noTrials = failed.filter(r => r.noTrialFailures?.length);
    const verification = new Map();
    const incomplete = new Map();
    for (const row of queue.flags) {
        // Group each incomplete flag once even if it needs both a private
        // review and a signed-in session. Preserve independent data failures.
        if (row.state === 'incomplete') {
            const reasons = [...(row.verification ?? [])].sort().join(' + ') || 'inspect missing checks';
            if (!incomplete.has(reasons)) incomplete.set(reasons, []);
            incomplete.get(reasons).push(row.flag);
            continue;
        }
        for (const need of row.verification ?? []) {
            if (!verification.has(need)) verification.set(need, []);
            verification.get(need).push(row.flag);
        }
    }
    const count = name => queue.flags.filter(f => f.state === name).length;
    return [
        '### Evidence for ' + index.commit + ' (' + index.method + ')',
        'Started ' + index.generated_at + ', ' + Math.round((now - Date.parse(index.generated_at)) / 60000) + ' min ago.',
        count('failing') + ' failing flags, ' + count('incomplete') + ' incomplete. ' +
            queue.flags.filter(f => f.gates.length).length + ' flags require manual gates.',
        'Data checks: ' + actions.grades.pass + ' passed, ' + actions.grades.warn + ' warned, ' +
            actions.grades.fail + ' failed, ' + actions.grades.unmeasured + ' without a grade.',
        'Failing routes: ' + failed.length + ', ' + queue.routes.filter(r => r.unmeasured.length).length + ' partially or fully unmeasured.',
        'Mobile trials above failure thresholds by route (shared routes counted once): ' +
            queue.routes.filter(r => r.failed_runs > 0).length + ' affected, ' +
            queue.routes.filter(r => r.failed_runs == null).length + ' without trial counts.',
        ...(noTrials.length ? [
            'Flags with a failed Lighthouse check and zero trials, grouped by route (' + noTrials.length + '):',
            ...noTrials.slice(0, 20).map(r => '- `' + r.route + '` (' +
                (r.httpErrors.length ? 'preview HTTP ' + r.httpErrors.join('/') : 'check the browser run') +
                ', ' + r.noTrialFailures.join(', ') + '). ' +
                (r.failed_runs != null || r.runs > 0
                    ? 'Other flags have measurements. Recheck only the listed failures.'
                    : 'Check page access and data before measuring vitals.')),
        ] : []),
        ...queue.routes.filter(r => r.failed_runs > 0).slice(0, 20)
            .map(r => '- `' + r.route + '` (' + r.failed_runs + ' failed mobile trial' + (r.failed_runs === 1 ? '' : 's')
                + (r.failed_cls == null ? '' : ', CLS ' + r.failed_cls)
                + (r.failed_lcp == null ? '' : ', LCP ' + r.failed_lcp)
                + (r.runs > 0 ? ', out of ' + r.runs + ' measured' : '') + ')'),
        ...[...incomplete].map(([need, flags]) => '- Incomplete (' + flags.length + ') — ' + need + ' — ' + flags.sort().join(', ')),
        ...[...verification].map(([need, flags]) => '- Verify ' + need + ' (' + flags.length + ') for ' + flags.sort().join(', ')),
        ...failed.slice(0, 15).map(r => '- `' + r.route + '` affects ' + r.failures.length + ' flags'),
        ...actions.sources.map(s => '- `' + s.read + '` (' + s.status + ', ' + s.probes + ' probes, ' + s.flags.join(', ') + ', season ' +
            (s.checkedSeason ?? (Number.isInteger(s.newest_season) ? s.newest_season : 'unknown')) + ', ingested ' + ingestionTime(s.ingested_at) + '). ' + s.followUp),
        'Manual reviews by owner (some flags have multiple gates):',
        ...Object.entries(actions.manual).map(([owner, tasks]) => '- ' + owner + ' (' + tasks.length + '): ' +
            tasks.map(t => t.flag + ' [' + t.gates.join(', ') + ']').join(', ')),
        'No API grade. Verify other evidence: ' + (actions.otherChecks.join(', ') || 'none'),
        ...(queue.unresolvedPrerequisites.length ? [
            'Hold flags affected by a prerequisite cycle: ' + queue.unresolvedPrerequisites.join(', '),
        ] : []),
        queue.reviewBatches.length + ' dependency rounds for review only. Verify actual plans in the owner matrix before release.',
        'See review.json in the run artifact for all routes, sources, registry owners, gates, dependencies and follow-ups.',
        '',
    ].join('\n');
}
