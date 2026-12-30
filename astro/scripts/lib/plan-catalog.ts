/** Offline review. No account, network, rendering or published pricing changes. */
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { pivotDefenseVsPosition } from '../../src/resources/sdv/rankings';
import { ALL_TIME_PLAYER_LIMIT } from '../../src/utils/constants';
import { rankedPlayerRows, rankedTeamRows } from '../../src/utils/boardRows';
import { guestScoring } from './guest-scoring';
import { audiences, basketballPlayers, inspect, nflSample, outlookPath, samples, surfaces, type Access, type Selection } from '../../src/admin/accessPolicy';
import { isNcaaDashboards } from '../../src/basketball/dashboards';
import { MBB_FINAL, NBA_FINAL } from '../../src/features/flags/evidence/shared';
import { isFeatureEnabled, isFlagLive, isFlagName } from '../../src/utils/features';
import { FLAG_EVIDENCE } from '../../src/utils/flagEvidence';
import { alertsLive, alertTypes, ALERT_LABELS } from '../../src/utils/followAlerts';
import { BASKETBALL_LEAGUES, PRO_LEAGUES, splitLeague, type League } from '../../src/utils/league';
import { impactShown } from '../../src/utils/playerImpact';
import {
    BBALL_EXPORT_FLAG, BBALL_MY_TEAMS_FLAG, playerSectionLocked, plusCardItems,
    plusExportHref, plusPieceLive, PLUS_EXPORT_LEAGUES, PLUS_TEASER_ROWS, plusTeamBoard,
} from '../../src/utils/plus';
import { PROPS_LEAGUES } from '../../src/utils/playerProps';
import { isProPath, PRO_ADDONS } from '../../src/utils/pro';

type Sample = typeof samples[number];
type Scope = League | 'site' | 'pro';
type Feature = Sample & {
    scope: Scope;
    note?: string;
    panel?: (locals: Partial<App.Locals>) => boolean;
    requiresPro?: boolean;
    available?: (locals: Partial<App.Locals>) => boolean;
};

function route(sample: Sample): Feature {
    const { pathname, searchParams } = new URL(sample.path, 'https://gameonpaper.com');
    const { league } = splitLeague(pathname);
    if (sample.flags.includes('nfl-ngs')) {
        return { ...sample, scope: league, note: 'Season and week access differ at launch. Both require separate NGS rights review.' };
    }
    const board = searchParams.get('board');
    const team = plusTeamBoard(pathname);
    if (team) return { ...sample, scope: team.league, name: 'Team board · ' + team.slug.replaceAll('-', ' ') };
    if (sample.flags.includes('bball-leaderboards-v2') && board && ['impact', 'value', 'poe', 'lineups'].includes(board)) {
        const name = board === 'impact' ? (league === 'mbb' || league === 'wbb' ? 'College impact board (RAPM)' : 'Impact board (BPM headline)')
            : board === 'value' ? 'WAR and value board' : board === 'poe' ? 'Shot making board' : 'Lineups board';
        return { ...sample, name, scope: league };
    }
    if (sample.flags.includes('nba-team-cap-sheet')) {
        return { ...sample, name: 'Team cap sheet', scope: league, note: 'Requires a private source. Missing sheets can return 404 even for subscribers.' };
    }
    if (pathname.startsWith('/pro/mbb') || pathname.startsWith('/pro/file/pro/mbb/')) return { ...sample, scope: 'mbb' };
    if (pathname.startsWith('/pro/wbb')) return { ...sample, scope: 'wbb' };
    if (pathname.startsWith('/pro')) return { ...sample, scope: 'pro' };
    if (pathname.startsWith('/plus/export/')) {
        const scope = splitLeague(pathname.slice('/plus/export'.length)).league;
        if (pathname.endsWith('/plays.csv')) return { ...sample, scope, name: 'Personal play-by-play CSV', note: personal };
        if (pathname.endsWith('/box.csv')) return { ...sample, scope, name: 'Personal box score CSV', note: personal };
        const flags = pathname.endsWith('/player-seasons.csv') ? ['stat-search', ...sample.flags] : sample.flags;
        return { ...sample, scope, flags, note: personal };
    }
    if (pathname === '/plus/fourth-downs') return { ...sample, scope: searchParams.get('league') === 'nfl' ? 'nfl' : 'cfb' };
    if (pathname.startsWith('/plus') || pathname === '/pricing') return { ...sample, scope: 'site' };
    return { ...sample, scope: league };
}

// The route matrix describes entire pages. Attach the narrower component predicates to their
// parent pages instead of inferring panel access from HTTP 200 or a feature's rollout state.
const player = {
    cfb: '/players/5164313?season=2025', nfl: '/nfl/players/3139477?season=2025',
    ...basketballPlayers,
};
const unlocked = (locals: Partial<App.Locals>) => !playerSectionLocked(locals);
function panels(): Feature[] {
    const features: Feature[] = [];
    for (const scope of ['cfb', 'nfl'] as const) {
        const path = player[scope], flags = scope === 'cfb' ? ['player-pages'] : ['nfl', 'player-pages'];
        // The NFL matrix uses a receiver. Keep this separate QB probe offline.
        if (!samples.some(s => s.path === path)) features.push({ scope, path, flags, name: 'Player profile', matrixOnly: true });
        // PlayerValue.astro locks the college block only, and only populated rows sell.
        features.push(
            { scope, path, name: 'Player WAR', flags: [...flags, scope + '-player-war'], panel: locals => scope === 'nfl' || unlocked(locals),
                note: 'Requires a rated player-season. An empty or failed read is not an upgrade prompt.' },
            { scope, path, name: 'Passing direction', flags: [...flags, 'player-pass-direction'], panel: unlocked,
                note: 'Requires charted pass attempts.' },
        );
    }
    for (const scope of BASKETBALL_LEAGUES) {
        const path = player[scope], pro = PRO_LEAGUES.includes(scope);
        features.push({ scope, path: '/' + scope + '/leaders', name: 'Recent form', flags: [scope] });
        // routes/basketball/player.ts reads BPM even with the rest of impact locked.
        if (impactShown(isNcaaDashboards(scope))) features.push(
            { scope, path, name: 'Player BPM', flags: [scope, 'bball-impact'], panel: () => true },
            { scope, path, name: 'Player impact beyond BPM', flags: [scope, 'bball-impact'], panel: locals => isFeatureEnabled('bball-impact', locals) },
        );
        features.push({ scope, path, name: 'Player WAR', flags: [scope, 'bball-war'], panel: locals => isFeatureEnabled('bball-war', locals) });
        if (pro) {
            const flags = [scope, 'bball-similar-players'];
            features.push(
                { scope, path, flags, name: 'Three similar players', panel: () => true },
                { scope, path: path + '&pool=all', flags, name: 'Similar players across seasons and ages', panel: unlocked },
                { scope, path: '/' + scope + '/leaderboards?board=impact', name: 'Impact board beyond BPM',
                    flags: [scope, 'bball-leaderboards-v2'], panel: unlocked },
            );
        }
    }
    return features;
}

// The same one-season URL can be free or paid depending on the selected metric.
// Extend the reviewed football examples without adding renderable admin routes.
function metricExamples(routes: Feature[]): Feature[] {
    const examples: Feature[] = [];
    for (const route of routes) {
        if (!route.flags.includes('team-leaders') || (route.scope !== 'nfl' && route.scope !== 'cfb')) continue;
        const url = new URL(route.path, 'https://gameonpaper.com');
        if (!url.searchParams.has('season') || url.searchParams.has('sort') || url.searchParams.has('view')) continue;
        for (const [sort, name] of [
            ['havoc_off', 'Team Leaders · overall offensive Havoc'],
            ['line_yards_off_rush', 'Team Leaders · offensive rushing line yards'],
        ]) {
            url.searchParams.set('sort', sort);
            const path = url.pathname + url.search;
            if (!routes.some(sample => sample.path === path)) examples.push({ ...route, name, path, matrixOnly: true });
        }
    }
    return examples;
}

const personal = 'Personal use only. Review source terms independently.';
const games = {
    cfb: '401729745', nfl: nflSample.game, nba: NBA_FINAL.split('/').at(-1)!, wnba: '401856890',
    mbb: MBB_FINAL.split('/').at(-1)!, wbb: '401919954',
};

// Evaluate panels separately from the free game page. The example paths exercise
// policy, not today's game status, populated odds or licensing approval.
function forecastsAndMarkets(): Feature[] {
    // Use games with captured rated priors, independently of games with quoted lines.
    const priorGames = { nba: '401909994', wnba: '401856990', mbb: '401909524', wbb: '401911739' };
    const features: Feature[] = [];
    for (const scope of BASKETBALL_LEAGUES) {
        const path = '/' + scope + '/game/' + games[scope];
        const college = isNcaaDashboards(scope);
        const teamPath = outlookPath(scope);
        features.push({
            scope, path: '/' + scope + '/game/' + priorGames[scope],
            name: 'Pregame win probability', flags: [scope, 'bball-pregame-projection'],
            panel: locals => isFeatureEnabled('bball-pregame-projection', locals),
            note: 'Captured model prior. Available before tip when rated. No sportsbook line required.',
        }, {
            scope, path: teamPath,
            name: 'Projected wins history', flags: [scope, 'bball-odds-history'],
            panel: locals => isFeatureEnabled('bball-odds-history', locals),
            note: 'The season outlook shows projected wins even when tournament odds are gated.',
        }, {
            scope, path: teamPath,
            name: 'Simulated odds history', flags: [scope, 'bball-odds-history', ...(college ? ['bball-bracketology-odds'] : [])],
            panel: locals => !college || isFeatureEnabled('bball-bracketology-odds', locals),
            note: 'Requires simulation history. Separate from market prices.',
        }, {
            scope, path, name: 'Lines and markets', flags: [scope, 'bball-lines'],
            requiresPro: true, panel: locals => isFeatureEnabled('bball-lines', locals),
            note: 'Review market rights and confirm a quote for this game before promising coverage.',
        });
    }
    for (const scope of [...PROPS_LEAGUES, 'nfl'] as const) {
        const flag = scope === 'nfl' ? 'nfl-props' : 'bball-props';
        features.push({
            scope, path: '/' + scope + '/game/' + (scope === 'nba' ? '401705127' : scope === 'mbb' ? '401808271' : games[scope]),
            name: 'Player props', flags: [scope, flag],
            note: scope === 'nba' || scope === 'mbb' ? 'Historical lines captured. Check source rights before use.'
                : 'Policy example only. Verify game coverage and source rights.',
            requiresPro: true, panel: locals => isFeatureEnabled(flag, locals),
        });
    }
    return features;
}

function subscriberTools(routes: Feature[]): Feature[] {
    const extra = PLUS_EXPORT_LEAGUES.flatMap((scope): Feature[] => {
        const piece = (flag: string) => ({
            scope, matrixOnly: true, flags: scope === 'cfb' || scope === 'nfl' ? [] : [flag],
            available: (locals: Partial<App.Locals>) => plusPieceLive(scope, flag, f => isFlagLive(f, locals)),
        });
        const events = (['team', 'player'] as const).flatMap(kind =>
            alertTypes(scope, kind).map(type => kind + ' / ' + ALERT_LABELS[kind][type]));
        return [
            { ...piece(BBALL_MY_TEAMS_FLAG), name: 'My teams sync', path: '/plus/api/teams' },
            ...(['box.csv', 'plays.csv'] as const).map(file => ({
                ...piece(BBALL_EXPORT_FLAG), name: file === 'box.csv' ? 'Personal box score CSV' : 'Personal play-by-play CSV',
                path: plusExportHref(scope, games[scope], file), note: personal,
            })),
            {
                scope, name: 'Follow alerts', path: '/plus/api/alerts', flags: ['follow-alerts'], matrixOnly: true,
                available: locals => alertsLive(f => isFlagLive(f, locals)),
                note: events.join(', ') + '. Delivery not tested.',
            },
        ];
    });
    // The fixed matrix probes one football league per file. Include its twin for plan copy.
    for (const feature of routes) {
        if ((feature.scope !== 'cfb' && feature.scope !== 'nfl') || !feature.path.includes('-seasons.csv?')) continue;
        const scope = feature.scope === 'cfb' ? 'nfl' : 'cfb';
        const flags = feature.flags.filter(flag => flag !== 'nfl');
        if (scope === 'nfl') flags.unshift('nfl');
        extra.push({ ...feature, scope, flags, path: feature.path.replace('/' + feature.scope + '/', '/' + scope + '/') });
    }
    return extra.filter(f => !routes.some(route => route.scope === f.scope && route.name === f.name));
}

function access(feature: Feature, selection: Selection): Access {
    const { access, locals } = inspect(feature, selection);
    if (feature.available && !feature.available(locals)) return 'Off';
    if (access !== 'Open' || !feature.panel) return access;
    return feature.panel(locals) ? 'Open' : feature.requiresPro ? 'Restricted' : 'Plus';
}

function describe(feature: Feature, surface: Selection['surface']) {
    const tiers = audiences.map(tier => ({ tier, access: access(feature, { surface, tier, addons: [] }) }));
    // Pro is not a single ordered ladder. Keep every eligible audience and single-add-on exception.
    const exceptions = tiers.filter(t => t.access === 'Restricted').flatMap(({ tier }) =>
        PRO_ADDONS.filter(addon => access(feature, { surface, tier, addons: [addon] }) === 'Open').map(addon => tier + ' + ' + addon));
    const eligible = tiers.filter(t => t.access === 'Open').map(t => t.tier);
    const label = eligible.length === audiences.length ? 'Free'
        : eligible.length === audiences.length - 1 && !eligible.includes('guest') ? 'Plus'
        : [...eligible, ...exceptions].join(', ') || (tiers.every(t => t.access === 'Off') ? 'Off' : 'Restricted');
    return { label, tiers, exceptions };
}

// These finals have full game-flow captures. Keep market and forecast examples independent.
const guestGames = { ...games, wnba: '401856902', mbb: '401823353', wbb: '401812873' };

// Keep these probes offline. They exercise the actual guest gates on three steps of
// a visit without adding arbitrary URLs to the admin renderer.
function guestExamples(): Feature[] {
    return PLUS_EXPORT_LEAGUES.flatMap((scope): Feature[] => {
        const football = scope === 'cfb' || scope === 'nfl';
        const prefix = scope === 'cfb' ? '' : '/' + scope;
        const flags = scope === 'cfb' ? [] : [scope];
        const example = (name: string, path: string): Feature => ({ name, scope, flags, path: prefix + path, matrixOnly: true });
        return football ? [example('Compare season teams', '/year/2025/teams')] : [
            example('Scoreboard', '/scoreboard'), example('Compare team shooting', '/teams'),
            ...(scope === 'nba' ? [] : [example('Game', '/game/' + guestGames[scope])]),
        ];
    });
}

// Use the complete 2025 and 2026 college boards to quantify the proposed cut.
function capturedGuestBoards(season: number) {
    const read = (name: string) => JSON.parse(gunzipSync(readFileSync(
        new URL('../../test/fixtures/cfb-' + name + '.json.gz', import.meta.url))).toString())[String(season)];
    const drive = read('drive-efficiency');
    const teams = new Set(drive.team_summaries.map((r: { team_id: number }) => r.team_id));
    const sizes = new Map([
        ['drive-efficiency', rankedTeamRows(drive.ratings.filter((r: { team_id: number }) => teams.has(r.team_id)), 'fei_net').length],
        ['deserved-wins', rankedTeamRows(read('deserved-wins').team_summaries, 'luck_wins').length],
        ['position-defense', rankedTeamRows(pivotDefenseVsPosition(read('defense-vs-position')), 'qb_epa_per_play_allowed').length],
    ]);
    return (slug: string) => {
        const full = sizes.get(slug);
        if (full === undefined) return null;
        const shown = Math.min(full, PLUS_TEASER_ROWS);
        return { season, full, shown, hidden: full - shown };
    };
}

// Season searches have a result count. The all-time endpoint instead
// returns a capped ranking of player-seasons, not career totals.
function capturedPlayerBoards() {
    const read = (name: string) => JSON.parse(readFileSync(new URL('../../test/fixtures/' + name + '.json', import.meta.url), 'utf8'));
    const finder = read('season-finder');
    const search = (league: string, label: string, filter: object) => {
        const answer = finder.answers.find((a: { document: string; variables: { league: string; filter: object } }) =>
            a.document === 'SeasonFinderPlayers' && a.variables.league === league &&
            isDeepStrictEqual(a.variables.filter, filter));
        const page = answer?.body.data.playerSeasons;
        if (!page || page.pageInfo.hasNextPage || page.totalCount !== page.nodes.length) throw new Error('Incomplete search capture: ' + label);
        return { league, label, matches: Number(page.totalCount) };
    };
    const searches = [
        search('CFB', '2010–13 Big 12, 3,600+ passing yards', { season: { gte: 2010, lte: 2013 }, passYards: { gte: 3600 }, conference: { in: ['Big 12'] } }),
        search('NFL', '2018–20 tight ends, 1,350+ receiving yards', { season: { gte: 2018, lte: 2020 }, receivingYards: { gte: 1350 }, position: { eq: 'TE' } }),
    ];
    const samples = read('all-time-passing');
    const passing = (['cfb', 'nfl'] as const).map(league => {
        const limit = ALL_TIME_PLAYER_LIMIT;
        const season = league === 'cfb' ? read('neighbors-ranked-rows').cfb_passing_2024 : [];
        const sample = rankedPlayerRows(samples[league + '_passing'], 'TEPA', true).length;
        // Do not add overlapping captures. One qualifying season alone can fill the board.
        const qualified = Math.max(sample, rankedPlayerRows(season, 'TEPA', true).length);
        return { league, sample, qualified, limit, hidden: qualified >= limit ? Math.max(0, limit - PLUS_TEASER_ROWS) : null };
    });
    return { searches, passing };
}

export function planCatalog() {
    const routes = samples.map(route);
    const features = [...routes, ...guestExamples(), ...metricExamples(routes), ...panels(), ...forecastsAndMarkets(), ...subscriberTools(routes)];
    const rows = features.map(feature => {
        const { scope, path, name, flags, note } = feature;
        const gates = new Set<string>();
        for (const flag of flags) {
            if (!isFlagName(flag)) throw new Error('Unknown flag on ' + path + ': ' + flag);
            for (const gate of FLAG_EVIDENCE[flag]?.gates ?? []) gates.add(gate);
        }
        return { scope, path, name, flags, note, gates: [...gates], kind: feature.panel ? 'panel' : feature.matrixOnly ? 'policy' : 'route',
            public: describe(feature, 'public'), preview: describe(feature, 'preview'), launch: describe(feature, 'launch') };
    });
    // Ask the actual pricing copy which flags it reads. A flag missing here is a review
    // lead, not proof that the related words are missing (some copy covers a whole family).
    const consulted = new Set<string>();
    const copy = plusCardItems(flag => { consulted.add(flag); return isFlagLive(flag, { preview: true }); });
    // Exercise OR branches (for example each flag in the WAR group) that short-circuit
    // when every preview is live. Keep league namespaces available for those probes.
    plusCardItems(flag => { consulted.add(flag); return PLUS_EXPORT_LEAGUES.some(scope => scope === flag); });
    // Samples list outer route flags before the specific feature, such as coaches then coach-all-time.
    const review = [...new Set(rows.filter(row => row.launch.label === 'Plus')
        .flatMap(row => row.flags.slice(-1).filter(flag => !consulted.has(flag) && flag !== row.scope)))].sort();
    const descriptions = PLUS_EXPORT_LEAGUES.map(scope => {
        const items = rows.filter(row => row.scope === scope && row.launch.label === 'Plus');
        const names = [...new Set(items.map(item => item.name))];
        return { scope, names, text: scope.toUpperCase() + ' · ' + (names.join(', ') || 'No Plus examples available') };
    });
    // Compare the headline sample separately from full access. A teaser may
    // already cover part of a review target. Never use targets for enforcement.
    const headlineReview = rows.filter(r => ['Player WAR', 'Player BPM', 'Form', 'Recent form'].includes(r.name))
        .map(r => ({
            scope: r.scope, name: r.name, full: r.launch.label,
            guest: r.launch.tiers.find(t => t.tier === 'guest')!.access,
            target: r.name.endsWith('orm') ? 'Free snapshot' : 'Free headline',
        }));
    // Match the player headline to its actual board. A college RAPM table is not a BPM board.
    const guestAccess = (row: typeof rows[number]) => {
        const guest = (surface: Selection['surface']) => row[surface].tiers.find(t => t.tier === 'guest')!.access;
        return { public: guest('public'), preview: guest('preview'), launch: guest('launch') };
    };
    const summarize = (row: typeof rows[number]) => {
        const guests = guestAccess(row);
        return { name: row.name, path: row.path, full: row.launch.label, guest: guests.launch, guests,
            plus: row.launch.tiers.find(t => t.tier === 'plus')!.access };
    };
    const launchExample = (scope: Scope, name: string) => {
        const row = rows.find(r => r.scope === scope && r.name === name);
        return row ? summarize(row) : null;
    };
    const valueReview = PLUS_EXPORT_LEAGUES.map(scope => {
        const sample = (name: string) => launchExample(scope, name);
        const war = sample('Player WAR')!;
        const page = rows.find(r => r.kind !== 'panel' && r.scope === scope && r.path === war.path);
        if (!page) throw new Error('Missing profile for ' + war.path);
        const form = (sample('Form') ?? sample('Recent form'))!;
        const rapm = sample('College impact board (RAPM)');
        return { scope, profile: summarize(page), war, form, warBoard: sample('WAR and value board'), bpm: sample('Player BPM'),
            impact: rapm ?? sample('Impact board (BPM headline)'),
            action: [
                war.guest === 'Open' ? 'Retain the open WAR view.' : 'Review a free WAR headline separately from components.',
                form.guest === 'Teaser' ? 'Check the visible rows for a useful form snapshot.' : 'Preserve current form access.',
                ...(rapm ? ['Review RAPM separately from player BPM.'] : []),
            ].join(' ') };
    });
    const nflProps = launchExample('nfl', 'Player props');
    const marketReview = BASKETBALL_LEAGUES.map(scope => ({
        scope, forecast: launchExample(scope, 'Pregame win probability')!,
        wins: launchExample(scope, 'Projected wins history')!,
        history: launchExample(scope, 'Simulated odds history')!,
        lines: launchExample(scope, 'Lines and markets')!,
        props: launchExample(scope, 'Player props'),
    }));
    // Exercise both add-ons together as well as individually. Never infer a union of
    // permissions: team, market and licensed downloads have independent tier rules.
    const combinations = [[], ...PRO_ADDONS.map(addon => [addon]), [...PRO_ADDONS]];
    const professional = routes.filter(r => isProPath(r.path)).map(r => ({
        name: r.name, path: r.path,
        choices: combinations.map(addons => ({
            addons, allowed: audiences.filter(tier => access(r, { surface: 'launch', tier, addons }) === 'Open'),
        })),
    }));
    // Compare actual guest access separately from a plan label. A teaser
    // still removes full access, and a preview-only example is not a loss.
    const captured = [2025, 2026].map(capturedGuestBoards);
    const guestChanges = rows.flatMap(row => {
        const current = row.public.tiers.find(t => t.tier === 'guest')!.access;
        const proposed = row.launch.tiers.find(t => t.tier === 'guest')!.access;
        if (current !== 'Open' || proposed === 'Open') return [];
        // A nearby free view is a narrower option, never a promise of equivalent coverage.
        const team = plusTeamBoard(row.path);
        const path = (row.scope === 'nfl' ? '/nfl' : '') + '/year/2025/' + (team ? 'teams' : 'players/passing');
        const sample = { name: 'Season example', path, flags: row.scope === 'nfl' ? ['nfl'] : [] };
        const alternative = (row.scope === 'nfl' || row.scope === 'cfb') && surfaces.every(surface =>
            inspect(sample, { tier: 'guest', surface, addons: [] }).access === 'Open') ? path : null;
        const action = proposed === 'Teaser'
            ? 'Review the first ' + PLUS_TEASER_ROWS + ' rows before restricting longer boards. Shorter boards stay open.'
            : 'Decide whether to keep ' + row.name.toLowerCase() + ' open to guests.';
        // Reuse the ranking and pivot before counting. A second season
        // illustrates the policy without claiming the release is current.
        const seasons = proposed === 'Teaser' && team?.league === 'cfb'
            ? captured.map(read => read(team.slug)).filter(r => r !== null) : [];
        return [{ scope: row.scope, name: row.name, kind: row.kind, path: row.path, action, alternative,
            guest: proposed, full: row.launch.label, gates: row.gates,
            exampleRows: seasons.find(r => r.season === team?.year) ?? null, seasons }];
    });
    const guestBaseline = PLUS_EXPORT_LEAGUES.map(scope => {
        const football = scope === 'cfb' || scope === 'nfl';
        const prefix = scope === 'cfb' ? '' : '/' + scope;
        const paths = [football ? prefix || '/' : prefix + '/scoreboard', prefix + '/game/' + guestGames[scope],
            prefix + (football ? '/year/2025/teams' : '/teams')];
        const steps = paths.map(path => {
            const row = rows.find(r => r.scope === scope && r.kind !== 'panel' && r.path === path);
            if (!row) throw new Error('Missing guest example: ' + path);
            return { path, ...guestAccess(row) };
        });
        // Football scoring plays live on the game page. Basketball game flow is a separate panel.
        const timeline = football ? 'Scoring plays' : 'Game flow';
        const { locals } = inspect({ name: timeline, path: paths[1], flags: [] }, { tier: 'guest', surface: 'launch', addons: [] });
        const timelineOpen = steps[1].launch === 'Open' && (football || isFeatureEnabled('bball-game-flow', locals));
        const text = timelineOpen && steps.every(step => step.launch === 'Open')
            ? 'Follow scores, review ' + timeline.toLowerCase() + ' and compare ' + (football ? 'season team rankings.' : 'team shooting lines.')
            : 'Review guest access before describing this plan.';
        return { scope, steps, text, timeline, timelineOpen, scoring: guestScoring(scope, guestGames[scope]) };
    });
    // Compare guest access to like-for-like examples, including NFL props.
    // Missing examples are not evidence that a league is open or restricted.
    const policies = [
        ['Player WAR'], ['Form', 'Recent form'], ['Pregame win probability'],
        ['Projected wins history'], ['Simulated odds history'], ['Lines and markets'], ['Player props'],
    ];
    const guestParity = [
        ...['Scores', 'Game', 'Compare teams'].map((name, i) => ({
            name, examples: guestBaseline.map(r => ({ scope: r.scope, ...r.steps[i] })),
        })),
        ...policies.map(names => ({
            name: names[0], examples: rows.filter(row => names.includes(row.name)).map(row => ({
                scope: row.scope, path: row.path, ...guestAccess(row),
            })),
        })),
    ].map(({ name, examples }) => ({
        name, examples,
        differences: surfaces.filter(surface => new Set(examples.map(r => r[surface])).size > 1),
        changes: examples.filter(r => r.preview !== r.launch).map(r => r.scope),
    }));
    return { playerBoards: capturedPlayerBoards(), rows, copy, review, descriptions, headlineReview, professional, guestChanges, guestBaseline, valueReview, marketReview, nflProps, guestParity };
}

export function markdown({ playerBoards, rows, copy, review, descriptions, headlineReview, professional, guestChanges, guestBaseline, valueReview, marketReview, nflProps, guestParity }: ReturnType<typeof planCatalog>) {
    const example = (row: typeof valueReview[number]['war'] | null) => row
        ? row.full + ' · Guest ' + [row.guests.public, row.guests.preview, row.guest].join(' → ') +
            ' · Plus ' + row.plus + ' `' + row.path + '`' : 'No example';
    const lines = [
        '# Access and plan review', '',
        'Full access for each example. Off means the feature is unavailable on that surface. Launch simulates Plus with preview flags still enabled.',
        'These are policy checks, not sales, data availability or rights clearance. Free applies only to the named view or panel.',
        'Guest teaser means limited access. See --json for each audience and individual add-on exceptions.', '',
        '## Draft free descriptions by league', '',
        'Each step shows public, preview and modeled launch access. Scoring plays and game flow use captured finals. Check live coverage separately.', '',
        '| League | At launch | Captured final (home–away) | Scores | Game | Compare teams |', '|---|---|---|---|---|---|',
        ...guestBaseline.map(r => '| ' + [r.scope.toUpperCase(), r.text, r.scoring.home + '–' + r.scoring.away + ' · ' + r.scoring.scores + ' scores · ' + r.scoring.changes + ' lead changes · ' + r.scoring.ties + ' ties · largest leads ' + r.scoring.homeLead + ' / ' + r.scoring.awayLead, ...r.steps.map(s =>
            '`' + s.path + '` ' + surfaces.map(surface => s[surface]).join(' / '))].join(' | ') + ' |'), '',
        '## Guest policy differences', '',
        'Each example shows public / preview / modeled launch. Omitted leagues have no example here.', '',
        '| View | Guest access by league | Differences across leagues | Changes from preview to launch |',
        '|---|---|---|---|',
        ...guestParity.map(r => '| ' + [r.name, r.examples.map(e => e.scope.toUpperCase() + ' ' +
            surfaces.map(s => e[s]).join(' / ')).join(', '), r.differences.join(', ') || 'None',
            r.changes.join(', ').toUpperCase() || 'None'].join(' | ') + ' |'), '',
        '## Draft Plus descriptions by league', '', 'Modeled launch only. Review exceptions and prerequisites below.', '',
        ...descriptions.map(d => '- ' + d.text), '',
        '## Full guest access at risk', '',
        'Currently open examples that lose full guest access at modeled launch. Review each before promising plan coverage.', '',
        'Shown and hidden team rows use complete 2025 captures with the default ranking. Player examples follow separately.', '',
        '| League | Feature | Guest at launch | Full access | Example | Shown / hidden | Review | Related free view |', '|---|---|---|---|---|---|---|---|',
        ...guestChanges.map(r => '| ' + [r.scope.toUpperCase(), r.name + ' (' + r.kind + ')', r.guest, r.full, '`' + r.path + '`',
            r.exampleRows ? r.exampleRows.shown + ' / ' + r.exampleRows.hidden : r.guest === 'Teaser' ? 'See passing comparison' : 'Search gated',
            r.action, r.alternative ? '`' + r.alternative + '`' : 'Verify separately'].join(' | ') + ' |'), '',
        '## Captured player searches and all-time passing', '',
        'Season Search would require Plus. The row limits below are comparisons only. All-time passing ranks player-seasons by total EPA, not cumulative careers.', '',
        '| Search | Matches | Hidden with ' + PLUS_TEASER_ROWS + ' rows | Hidden with 25 rows |', '|---|---|---|---|',
        ...playerBoards.searches.map(s => '| ' + [s.league + ' ' + s.label, s.matches, Math.max(0, s.matches - PLUS_TEASER_ROWS),
            Math.max(0, s.matches - 25)].join(' | ') + ' |'), '',
        'Both all-time captures stop after five rows. The CFB comparison also checks the 2024 passing qualifiers alone against the board cap.', '',
        '| Passing | Confirmed qualifiers, at least | Board cap | Hidden if the capture fills the cap |', '|---|---|---|---|',
        ...playerBoards.passing.map(s => '| ' + [s.league.toUpperCase(), s.qualified, s.limit, s.hidden ?? 'Unknown'].join(' | ') + ' |'), '',
        '## Captured team board coverage', '',
        'Default ranking only. The 25-row option is a comparison for review. Neither option changes the live plan.', '',
        '| Board | Season | Ranked teams | Shown | Hidden | Hidden with 25 rows |', '|---|---|---|---|---|---|',
        ...guestChanges.flatMap(r => r.seasons.map(s => '| ' + [r.name, s.season, s.full, s.shown, s.hidden,
            Math.max(s.full - 25, 0)].join(' | ') + ' |')), '',
        '## Player pages and boards at modeled launch', '',
        'Guest access reads public → preview → modeled launch. Plus shows modeled launch access. Off means unavailable, even with an eligible plan.', '',
        '| League | Player profile | Player WAR | WAR board | Player BPM | Impact board | Form | Review |', '|---|---|---|---|---|---|---|---|',
        ...valueReview.map(r => '| ' + [r.scope.toUpperCase(), example(r.profile), example(r.war), example(r.warBoard), example(r.bpm),
            r.impact ? r.impact.name + ' ' + example(r.impact) : 'No example', example(r.form), r.action].join(' | ') + ' |'), '',
        '## Basketball forecasts and markets at modeled launch', '',
        'A model forecast does not require market quotes. Check simulation history separately. Confirm source rights and game coverage before offering lines, props or reports.', '',
        '| League | Pregame model | Projected wins history | Simulated odds history | Market lines | Player props |', '|---|---|---|---|---|---|',
        ...marketReview.map(r => '| ' + [r.scope.toUpperCase(), example(r.forecast), example(r.wins), example(r.history), example(r.lines),
            r.props ? example(r.props) : PROPS_LEAGUES.includes(r.scope) ? 'Verify coverage' : 'Unavailable'].join(' | ') + ' |'), '',
        'NFL player props · ' + example(nflProps), '',
        '## Headline access for review', '',
        'Targets are proposals. Check whether a teaser gives a usable snapshot before changing it. Keep existing free views intact.',
        'Evaluate components, uncertainty, model history, custom windows and comparisons separately.', '',
        '| League | Feature | Full at launch | Guest at launch | Target |', '|---|---|---|---|---|',
        ...headlineReview.map(r => '| ' + [r.scope.toUpperCase(), r.name, r.full, r.guest, r.target].join(' | ') + ' |'), '',
        '## Professional access by add-on at modeled launch', '',
        'Each cell lists the tiers with access. Contract scope, source availability and rights still apply.', '',
        '| Feature | Base | Portal | Dossier | Both |', '|---|---|---|---|---|',
        ...professional.map(r => '| ' + [r.name, ...r.choices.map(c => c.allowed.join(', ') || 'None')].join(' | ') + ' |'), '',
        '## Current Plus description with preview flags', '', ...copy.map(line => '- ' + line), '',
        '## Check these flags against the copy', '',
        'The Plus description did not consult these trailing flags in either probe. Check for grouped wording before changing it.', '', review.join(', ') || 'None',
    ];
    for (const scope of new Set(rows.map(row => row.scope))) {
        lines.push('', '## ' + scope.toUpperCase(), '', '| Feature | Public | Preview | Launch | Example | Notes |', '|---|---|---|---|---|---|');
        for (const row of rows.filter(row => row.scope === scope)) {
            const notes = [row.launch.tiers[0].access === 'Teaser' ? 'Guest teaser' : '', row.note, ...row.gates].filter(Boolean);
            lines.push('| ' + [row.name + ' (' + row.kind + ')', ...surfaces.map(surface => row[surface].label), '`' + row.path + '`', notes.join(' · ')].join(' | ') + ' |');
        }
    }
    return lines.join('\n');
}
