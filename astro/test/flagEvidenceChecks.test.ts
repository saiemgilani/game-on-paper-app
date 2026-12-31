import { describe, expect, test } from 'vitest';
import edge from './fixtures/flag-evidence/edge-2026-12-26.json';
import { EventEmitter } from 'node:events';
import { FLAG_EVIDENCE } from '../src/utils/flagEvidence';
import { insightsSummary, watchInsights } from '../scripts/lib/insights-diagnostics.mjs';
import { isPlusGatedPage, PLUS_NFL_TEAM_BOARDS, PLUS_TEAM_BOARDS } from '../src/utils/plus';
import { USAGE_FIRST_SEASON } from '../src/utils/usageBoard';
import {
    automatedState, beaconErrors, entitlementRedirect, expectedSeason, fallbackReason, gradeLocalStoreLoads, gradeRead, gradeVitals, isChallenge,
    lighthouseChallenged, localStores, median, missingRoots, onPreview, ownerLoginRedirect, pageException, panelCookie, panelResult, panelSelector, panelSessionPath, previewLoad, turnstileDiagnostics, prsFromSubjects, readProbe, splitThrottled, testCoverage, throttledNote, verdictDigest, worst,
} from '../scripts/lib/flag-evidence-checks.mjs';

// The nightly flag evidence job's verdict rules (scripts/flag-evidence.mjs); thresholds are the owner's Q3 answers.

describe('shared Cloudflare Insights failures', () => {
    const base = 'https://gameonpaper.com';
    const url = 'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092';
    // Chrome captured on /about, run 51462463992. It can withhold the response after a CORS failure.
    const errors = [{ text: "Access to script at '" + url + "' from origin '" + base + "' has been blocked by CORS policy", url: base }];
    test('preserves the E2 failure and counts a shared load only once', () => {
        const page = new EventEmitter();
        const inspect = watchInsights(page, base);
        page.emit('requestfailed', { url: () => url });
        const insights = inspect(errors);
        expect(insights).toEqual({ cors: true, failed: true, response: null });
        const load = previewLoad('about-page', '/about', 'mobile', {
            status: 200, final: '/preview/about', errors: splitThrottled(errors).errors, insights,
        }, { selector: null });
        expect(load).toMatchObject({ ok: false, insights, errors: [errors[0].text + ' [gameonpaper.com]'] });
        const flags = ['about-page', 'test'].map(flag => ({ flag, checks: { E2: { loads: [load] } } }));
        expect(insightsSummary(flags)).toContain('Affected preview loads: 1 (1 with CORS errors)');
        expect(insightsSummary(flags)).toContain('Affected flags (2): about-page, test');
        expect(insightsSummary([])).toBe('');
    });

    // E2 loads from production run 51866340327, including the paid console boundary.
    test('separates the captured pair, withheld details and mixed failures without changing any grade', () => {
        const daily = edge['bball-daily'];
        const search = edge['bball-season-search'];
        const story = edge['game-story-partial'];
        const summarize = (...loads: unknown[]) => insightsSummary(loads.map((load, index) => ({
            flag: 'flag-' + index, checks: { E2: { loads: [load] } },
        })));
        const before = JSON.stringify(edge);
        const summary = summarize(daily, daily, search, story);
        const lines = summary.split('\n');
        expect(lines).toContain('Affected preview loads: 2 (2 with CORS errors).');
        expect(lines).toContain('HTTP 200 with only the captured beacon error pair: 1.');
        expect(lines).toContain('Redacted console, attribution unverified: 1.');
        expect(lines).toContain('Mixed failures or other signatures: 0.');
        expect(summary).not.toContain(search.route);
        expect(summary).not.toContain('beacon.min.js');
        expect(JSON.stringify(edge)).toBe(before);
        // Another flag on the same page may be missing its own root. Do not
        // attribute that load to the script alone, regardless of card order.
        const missing = { ...story, route: daily.route };
        for (const mixed of [summarize(daily, missing), summarize(missing, daily),
            summarize({ ...daily, problems: [...daily.problems, ...story.problems] }),
            summarize({ ...daily, errors: [daily.errors[0], null] }), summarize({ ...daily, problems: undefined }),
            summarize({ ...daily, http: 503 }), summarize({ ...daily, errors: [daily.errors[0], 'TypeError'] })]) {
            expect(mixed.split('\n')).toContain('Mixed failures or other signatures: 1.');
            expect(mixed.split('\n')).toContain('HTTP 200 with only the captured beacon error pair: 0.');
        }
    });

    test('names independent repairs once across retries without exposing a route', () => {
        const load = edge['bball-daily'];
        const card = (flag: string, loads: unknown[]) => ({ flag, checks: { E2: { loads }, E3: { status: 'fail' } } });
        const a = card('bball-daily', [load, { route: '/private', ok: null }, { route: '/missing', ok: false }]);
        const b = card('other', [{ ...load, insights: null, ok: true }]);
        for (const cards of [[a, a, b], [b, a]]) {
            const result = insightsSummary(cards);
            expect(result).toContain('Affected flags (1): bball-daily');
            expect(result).toContain('Loads with missing or multiple build observations: 1.');
            for (const label of ['Check other failed gates', 'Inspect separate page errors',
                'Complete missing page checks', 'Verify mixed or withheld console evidence']) {
                expect(result).toContain(label + ' (1): bball-daily');
            }
            expect(result).not.toMatch(/private|missing\\b.*route|other,|beacon[.]min/);
        }
    });

    test('keeps conflicting captures and nonstandard scripts out of the isolated pair', () => {
        const daily = edge['bball-daily'];
        const success = { route: daily.route, device: daily.device, ok: true };
        const card = (load: unknown) => ({ flag: 'daily', checks: { E2: { loads: [load] } } });
        for (const cards of [[card(success), card(daily)], [card(daily), card(success)]]) {
            expect(insightsSummary(cards)).toContain('Mixed failures or other signatures: 1.');
        }
        for (const suffix of ['/extra', '?token=private', '.js']) {
            const bad = JSON.parse(JSON.stringify(daily).replaceAll(url, url + suffix));
            expect(insightsSummary([card(bad)])).toContain('Mixed failures or other signatures: 1.');
        }
    });

    test('reports the device split, distinct builds and flags with other failed checks without printing details', () => {
        const daily = edge['bball-daily'];
        const card = {
            flag: 'daily', servedVersions: { [daily.route]: ['private-build'] },
            checks: { E2: { loads: ['mobile', 'desktop', 'private-device'].map(device => ({ ...daily, device })) },
                E1: { status: 'fail' }, E3: { status: 'fail' } },
        };
        const summary = insightsSummary([card, { ...card, flag: 'second', checks: { E2: card.checks.E2 } }]);
        expect(summary).toContain('Mobile: 1. Desktop: 1. Unknown device: 1.');
        expect(summary).toContain('Distinct recorded builds on affected routes: 1.');
        expect(summary).toContain('Affected flags also failing checks outside E2: 1.');
        expect(summary).not.toContain('private-');
    });

    test('only shares response classifications for the exact script host', () => {
        const page = new EventEmitter();
        const inspect = watchInsights(page, base);
        page.emit('response', {
            url: () => url + '?secret', status: () => 403,
            headers: () => ({ 'cf-mitigated': 'challenge', 'access-control-allow-origin': 'https://private.example', 'set-cookie': 'secret' }),
            request: () => ({ redirectedFrom: () => null }),
        });
        expect(inspect([{ text: 'resource error', url: url + '?secret' }])).toEqual({
            cors: false, failed: false, response: { status: 403, challenge: true, allowed: 'other', redirect: false },
        });
        expect(inspect([{ text: 'resource error', url: 'https://static.cloudflareinsights.com.invalid/beacon.min.js' }])).toBeNull();
        expect(inspect([])).toBeNull();
    });
});

const dec = new Date('2026-12-03T12:00:00Z');
const jun = new Date('2026-06-15T12:00:00Z');

describe('flag evidence checks', () => {
    test('preview destinations require a whole path segment', () => {
        for (const path of ['/preview', '/preview/', '/preview/teams']) expect(onPreview(path)).toBe(true);
        for (const path of [undefined, '/preview-login', '/admin/login', '/glossary']) expect(onPreview(path)).toBe(false);
    });

    test('paid evidence is scoped to the production preview of the matching panel and tier', () => {
        const base = 'https://gameonpaper.com';
        const game = '/nfl/game/401873094';
        const cap = '/nba/team/1610612751/cap';
        expect(panelSessionPath(base, 'nfl-props', 'pro', game)).toBe('/preview' + game);
        expect(panelSessionPath(base, 'nfl-props', 'plus', game)).toBeNull();
        for (const opens of ['plus', 'pro']) expect(panelSessionPath(base, 'nba-team-cap-sheet', opens, cap)).toBe('/preview' + cap);
        expect(panelSessionPath(base, 'nba-team-cap-sheet', null, cap)).toBeNull();
        expect(panelSessionPath(base, 'bball-lines', 'pro', '/mbb/game/401920536')).toBe('/preview/mbb/game/401920536');
        expect(panelSessionPath(base, 'bball-props', 'pro', '/nba/game/401909088')).toBe('/preview/nba/game/401909088');
        for (const path of [game + '?key=1', game + '/../account', '/admin', '/nfl/game/', cap]) {
            expect(panelSessionPath(base, 'nfl-props', 'pro', path)).toBeNull();
        }
        expect(panelSessionPath(base, 'other', 'pro', game)).toBeNull();
        expect(panelSessionPath(base + '.invalid', 'nfl-props', 'pro', game)).toBeNull();
    });

    test('paid checks target the data and keep the cookie host-only and path-bound', () => {
        expect(panelSelector('bball-lines')).toBe('#lines-body');
        expect(panelSelector('bball-props')).toBe('#player-props');
        expect(panelSelector('nfl-props')).toBe('#player-props');
        expect(panelSelector('nba-team-cap-sheet')).toBe('#nba-cap-grid');
        expect(panelSelector('nba-cap-value')).toBe('#nba-cap-grid [data-flag="nba-cap-value"]');
        expect(panelSessionPath('https://gameonpaper.com', 'nba-cap-value', 'plus', '/nba/team/1610612751/cap')).toBe('/preview/nba/team/1610612751/cap');
        const path = '/preview/nba/game/401909088';
        const cookie = panelCookie(path, 'test');
        expect(cookie).toMatchObject({ url: 'https://gameonpaper.com' + path, path, secure: true, httpOnly: true });
        expect(cookie).not.toHaveProperty('domain');
        const load = panelResult({ blocked: true, status: 403 }, '/nba/game/401909088');
        expect(fallbackReason({ loads: [load] })).toContain(path);
    });

    test('entitled finders keep failure counts and withhold private text and URLs', () => {
        const route = '/nfl/games/find?pass_yds=400&from=2025&to=2025';
        const flag = 'game-finder';
        const options = { privateRoute: true, selector: FLAG_EVIDENCE[flag].selector, entitled: true };
        const load = { status: 200, final: '/preview/nfl/games/find', roots: { [flag]: { present: true } } };
        const failed = previewLoad(flag, route, 'mobile', {
            ...load, errors: ['private contents', 'private info'], final: '/preview/private',
            notices: [{ text: 'private', count: 1 }], throttled: ['https://private'], shot_error: 'private',
        }, options);
        expect(failed).toMatchObject({ ok: false, errors: ['paid page console error', 'paid page console error'] });
        expect(JSON.stringify(failed)).not.toContain('private');
        const redirect = { ...load, final: '/preview/nfl/pricing', pricingRedirect: true, redirected: true };
        expect(previewLoad(flag, route, 'mobile', redirect, options).ok).toBe(false);
        expect(previewLoad(flag, route, 'mobile', redirect, { ...options, entitled: false }).ok).toBeNull();
        // a guest page with privateShots holds no entitlement: its text is withheld all the same
        const guest = previewLoad(flag, route, 'mobile', { ...load, errors: ['private contents'], notices: [{ text: 'private', count: 1 }] }, { ...options, entitled: false });
        expect(guest).toMatchObject({ ok: false, errors: ['paid page console error'] });
        expect(JSON.stringify(guest)).not.toContain('private');
    });

    test('a failed paid panel retains only the bounded Insights fields for grouped reporting', () => {
        const route = '/nba/game/401909088';
        const guest = { status: 200, final: '/preview' + route, roots: { 'bball-lines': { present: false } } };
        const insights = { cors: true, failed: true, response: { status: 403, challenge: true, allowed: 'absent', redirect: false } };
        const paid = panelResult({
            ...guest, roots: { 'bball-lines': { present: true, tables: 1, rows: 3 } }, errors: ['private'],
            insights: { ...insights, detail: 'private', response: { ...insights.response, url: 'private' } },
        }, route);
        const load = previewLoad('bball-lines', route, 'mobile', guest, { selector: '#lines-body', paid });
        expect(load).toMatchObject({ ok: false, errors: ['paid page console error'], insights });
        expect(JSON.stringify(load)).not.toContain('private');
        expect(insightsSummary([{ flag: 'bball-lines', checks: { E2: { loads: [load] } } }])).toContain('bball-lines');
    });

    test('the paid probe keeps counts and failures without publishing page or console content', () => {
        const route = '/nfl/game/401873094';
        const roots = { 'nfl-props': { present: true, tables: 1, rows: 5 } };
        const load = { roots, status: 200, blocked: false, final: '/preview' + route, shot: 'private', notices: ['private'] };
        expect(panelResult(load, route)).toMatchObject({ roots, final: load.final, errors: [] });
        const failed = panelResult({ ...load, final: '/preview/private', error: 'private', errors: ['private'] }, route);
        expect(failed).toMatchObject({ final: 'unexpected destination', error: 'paid page did not load', errors: ['paid page console error'] });
        expect(JSON.stringify(failed)).not.toContain('private');
    });

    test('expected season follows each sport\'s calendar', () => {
        expect(expectedSeason('cfb', dec)).toBe(2026);
        expect(expectedSeason('nfl', jun)).toBe(2025);
        expect(expectedSeason('nba_stats', dec)).toBe(2027);
        expect(expectedSeason('mbb', jun)).toBe(2026);
        expect(expectedSeason('wnba_stats', dec)).toBe(2026);
        expect(expectedSeason('wnba', new Date('2026-03-01T00:00:00Z'))).toBe(2025);
    });

    test('E1: a failed read or an empty table fails; a lag warns; current passes', () => {
        expect(gradeRead('cfb', { status: 404, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 0, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 200, rows: false }, dec).status).toBe('fail');
        expect(gradeRead('cfb', { status: 200, rows: true, newest: 2026 }, dec).status).toBe('pass');
        expect(gradeRead('mbb', { status: 200, rows: true, newest: 2026 }, dec)).toMatchObject({ status: 'warn' });
        expect(gradeRead('mbb', { status: 200, rows: true, newest: 2026 }, dec).reason).toMatch(/caveat/);
        expect(gradeRead('nba', { status: 200, rows: true }, dec).status).toBe('pass');
    });

    test('E1 probe: newest season first, or the read\'s own query for an endpoint that refuses order=-season', () => {
        const api = 'https://data.sportsdataverse.org/v1/';
        expect(readProbe(api, 'nba_stats/player_on_off')).toEqual({
            schema: 'nba_stats', table: 'player_on_off', season: null, lagUrl: null,
            url: `${api}nba_stats/player_on_off?order=-season&limit=1`, fallback: `${api}nba_stats/player_on_off?limit=1`,
        });
        expect(readProbe(api, 'nba_stats/player_on_off').season).toBeNull();
        // game_finder answers 400 "unknown stat 'season'" to order=-season; a query read's 400 is its answer, with no fallback
        expect(readProbe(api, 'nba/game_finder?unit=team&order=-game_date')).toEqual({
            schema: 'nba', table: 'game_finder', season: null, lagUrl: null, url: `${api}nba/game_finder?unit=team&order=-game_date&limit=1`, fallback: null,
        });
        // {season} is the season the schema should hold that day (the WNBA's calendar year, basketball's end year)
        const q = 'unit=player&season_from={season}&season_to={season}&order=-game_date';
        expect(readProbe(api, `wnba/game_finder?${q}`, dec)).toMatchObject({
            season: 2026, url: `${api}wnba/game_finder?unit=player&season_from=2026&season_to=2026&order=-game_date&limit=1`,
        });
        expect(readProbe(api, `mbb/game_finder?${q}`, dec).url).toContain('season_from=2027&season_to=2027&');
        // a season that has not started reads the one before, which grades as a one-season lag (warn), never a fail
        expect(readProbe(api, `mbb/game_finder?${q}`, dec).lagUrl).toBe(`${api}mbb/game_finder?unit=player&season_from=2026&season_to=2026&order=-game_date&limit=1`);
        expect(gradeRead('mbb', { status: 200, rows: true, newest: 2026, season: 2026 }, dec).status).toBe('warn');
        // both seasons empty: the season asked last is named, not called empty in every season
        expect(gradeRead('mbb', { status: 200, rows: false, season: 2027 }, dec)).toEqual({ status: 'fail', reason: 'no rows in season 2027' });
    });

    test('E3: the spec\'s CLS and LCP lines, and a missing number fails', () => {
        expect(gradeVitals(0.05, 2500)).toBe('pass');
        expect(gradeVitals(0.051, 2500)).toBe('warn');
        expect(gradeVitals(0.1, 4000)).toBe('warn');
        expect(gradeVitals(0.0, 4001)).toBe('fail');
        expect(gradeVitals(0.11, 1000)).toBe('fail');
        expect(gradeVitals(null, 1000)).toBe('fail');
        expect(gradeVitals(0, 0)).toBe('fail');
        expect(gradeVitals(-0.01, 1000)).toBe('fail');
        expect(gradeVitals(0.01, Number.NaN)).toBe('fail');
    });

    test('worst and median', () => {
        expect(worst([])).toBe('n/a');
        expect(worst(['pass', 'n/a', 'warn'])).toBe('warn');
        expect(worst(['warn', 'fail', 'pass'])).toBe('fail');
        expect(median([3, 1, 2])).toBe(2);
        expect(median([4, 1, null as unknown as number, 3, 2])).toBe(2.5);
        expect(median([])).toBeNull();
    });

    test('E4: a test covers a flag only when it names it and turns flags on', () => {
        const files = [
            { path: 'a.test.ts', text: `render({ locals: { flagOverrides: { 'game-flow': true } } })` },
            { path: 'b.test.ts', text: `expect(FLAGS['game-flow']).toBe('preview')` },
            { path: 'c.test.ts', text: `render({ locals: { preview: true } }); // 'game-flowx'` },
        ];
        expect(testCoverage('game-flow', files)).toEqual({ covering: ['a.test.ts'], naming: ['a.test.ts', 'b.test.ts'] });
    });

    test('E6: PR numbers come from squash subjects only', () => {
        expect(prsFromSubjects(['feat(x): a (#613)', 'fix: b (#12) (#40)', 'chore: no pr', 'feat: c (#613)'])).toEqual([40, 613]);
    });

    test('state: missing checks or shots are incomplete; a blocking fail is failing', () => {
        const ok = { E1: { status: 'pass' }, E2: { status: 'pass' }, E3: { status: 'warn' }, E4: { status: 'warn' } };
        expect(automatedState(ok, true)).toBe('passing');
        expect(automatedState(ok, false)).toBe('incomplete');
        expect(automatedState({ ...ok, E2: {} }, true)).toBe('incomplete');
        expect(automatedState({ ...ok, E1: { status: 'fail' } }, true)).toBe('failing');
        expect(automatedState({ ...ok, E1: { status: 'n/a' } }, true)).toBe('passing');
    });

    test('digest: statuses, PRs, note and gates move it; raw numbers do not', () => {
        const a = { E1: { status: 'pass', reason: 'x' }, E3: { status: 'pass', routes: [{ cls: 0.01 }] } };
        const b = { E3: { status: 'pass', routes: [{ cls: 0.012 }] }, E1: { status: 'pass', reason: 'y' } };
        const d = verdictDigest(a, [2, 1]);
        expect(verdictDigest(b, [1, 2, 2])).toBe(d);
        expect(verdictDigest({ ...a, E3: { status: 'warn' } }, [1, 2])).not.toBe(d);
        expect(verdictDigest(a, [1, 2, 3])).not.toBe(d);
        expect(verdictDigest(a, [1, 2], 'rev2')).not.toBe(d);
        expect(verdictDigest(a, [1, 2], null, { 'm-luck-review': 'cleared' })).not.toBe(d);
    });

    test('a local-build card never shares a digest with a production card; a production digest is unchanged', () => {
        const a = { E1: { status: 'pass' }, E2: { status: 'pass' } };
        expect(verdictDigest(a, [1], null, {}, 'production-preview')).toBe(verdictDigest(a, [1]));
        expect(verdictDigest(a, [1], null, {}, 'local-build')).not.toBe(verdictDigest(a, [1]));
    });

    test("a local build grades CLS alone: its LCP is the runner's", () => {
        expect(gradeVitals(0.01, 9000, { local: true })).toBe('pass');
        expect(gradeVitals(0.01, null, { local: true })).toBe('pass');
        expect(gradeVitals(0.07, 9000, { local: true })).toBe('warn');
        expect(gradeVitals(null, 1000, { local: true })).toBe('fail');
        expect(gradeVitals(0.01, 9000)).toBe('fail');
    });
});

describe('Cloudflare and the local-build fallback', () => {
    test("a challenge is cf-mitigated, a 429, or a 403 whose body is Cloudflare's block page", () => {
        expect(isChallenge({ status: 403, headers: { 'cf-mitigated': 'challenge' } })).toBe(true);
        expect(isChallenge({ status: 429 })).toBe(true);
        expect(isChallenge({ status: 403, body: '<title>Attention Required! | Cloudflare</title>' })).toBe(true);
        expect(isChallenge({ status: 403, body: '<span>Cloudflare Ray ID: <strong>abc</strong></span>' })).toBe(true);
        // the site's own 403 (an entitlement check) is the page's answer
        expect(isChallenge({ status: 403, body: '<h1>Pro only</h1>' })).toBe(false);
        expect(isChallenge({ status: 200, headers: { server: 'cloudflare' } })).toBe(false);
    });

    test('Lighthouse counts as challenged only on a 403 or 429 document', () => {
        expect(lighthouseChallenged('Lighthouse was unable to reliably load the page (Status code: 403)')).toBe(true);
        expect(lighthouseChallenged('... (Status code: 429)')).toBe(true);
        expect(lighthouseChallenged('... (Status code: 503)')).toBe(false);
        expect(lighthouseChallenged(undefined)).toBe(false);
    });

    test('KV and R2 sources are the ones a local build has empty', () => {
        expect(localStores({ sources: ['KV: pred:v1:', 'R2: pro/odds/odds.json', "the page's own copy"] })).toEqual(['KV: pred:v1:', 'R2: pro/odds/odds.json']);
        expect(localStores({})).toEqual([]);
    });

    test('a store-reading page on a local build fails only on a broken request, and never passes', () => {
        const load = (problems: string[]) => ({ route: '/predictions', device: 'mobile', ok: !problems.length, problems });
        const stores = ['KV: pred:v1:'];
        expect(gradeLocalStoreLoads([load([])], stores).status).toBeUndefined();
        expect(gradeLocalStoreLoads([load(['no [data-flag="x"]'])], stores)).toMatchObject({ status: undefined, reason: expect.stringContaining('Seen: /predictions') });
        expect(gradeLocalStoreLoads([load(['HTTP 500'])], stores).status).toBe('fail');
        expect(gradeLocalStoreLoads([load(['left the preview surface for /'])], stores).status).toBe('fail');
        expect(gradeLocalStoreLoads([load(['navigation failed: Timeout 90000ms exceeded'])], stores).status).toBe('fail');
    });

    test('any page load or any fully challenged Lighthouse path sends the run to the local build', () => {
        const ok = { url: 'https://gameonpaper.com/preview/nba', status: 200, blocked: false };
        const hit = (path: string, status = 403) => ({ url: `https://gameonpaper.com${path}`, status, blocked: true });
        expect(fallbackReason({ loads: [ok, ok] })).toBeNull();
        const r = fallbackReason({ loads: [ok, hit('/preview/nba/teams'), hit('/mbb', 429)], bypass: true });
        expect(r).toBe('Cloudflare challenged 2 of 3 page loads (HTTP 403/429: /preview/nba/teams, /mbb) even with the bypass cookie');
        const many = fallbackReason({ loads: ['/a', '/b', '/c', '/d', '/e'].map((p) => hit(p)) });
        expect(many).toContain('/a, /b, /c, +2 more');
        expect(many).toContain('secret CF_EVIDENCE_BYPASS');
        // one path fully challenged is enough: a lone survivor elsewhere would grade the night on one run
        expect(fallbackReason({ paths: { '/nba': { cls: 0.01, runs: 1 }, '/mbb': { blocked: true, runs: 0 } } }))
            .toBe('Cloudflare challenged every Lighthouse run on 1 of 2 paths (/mbb) and no bypass cookie was set (secret CF_EVIDENCE_BYPASS)');
        expect(fallbackReason({ paths: { '/nba': { cls: 0.01, runs: 2 } } })).toBeNull();
    });
});

// Every load comes from one runner, so an image CDN can answer it 429 where a visitor never sees one (2026-12-05: about
// 20 basketball flags failed E2 on "Failed to load resource: ... status of 429" alone).
describe('entitlementRedirect / missingRoots', () => {
    test('a Pro page sent to /pricing is the pricing page, not the route', () => {
        // the middleware's 302 for /pro/odds without a Pro cookie, kept on the preview surface (2026-12-05)
        expect(entitlementRedirect('/pro/odds', '/preview/pricing')).toBe(true);
        expect(entitlementRedirect('/plus/export?x=1', '/pricing')).toBe(true);
        // the public pages 'gop-plus' gates (#720), which /preview turns on; their free siblings are not
        for (const r of ['/year/2025/teams/deserved-wins', '/search/seasons', '/nfl/search/seasons', '/all-time/players/passing',
            '/nba/search/seasons?pts=2000&ast=500', '/wnba/search/seasons?pts=500', '/mbb/search/seasons', '/wbb/search/seasons?pts=700',
            '/nba/all-time/players/pts', '/wnba/all-time/players/reb', '/mbb/all-time/players/ast_pg', '/wbb/all-time/players/pts_per36',
            '/year/2025/teams/turnover-luck', '/nfl/year/2025/teams/turnover-luck', '/nfl/year/2021/teams/situational/']) {
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(true);
        }
        expect(entitlementRedirect('/year/2025/teams/offensive', '/preview/pricing')).toBe(false);
        // the season Usage boards (src/utils/plus.ts isUsageBoardPage), from USAGE_FIRST_SEASON (the mirror's literal is pinned
        // to the constant here); the other player boards stay free
        // the leaders boards (ACC-2026-0450), held to the gate itself (src/utils/plus.ts isAllTimeLeadersView)
        for (const lg of ['', '/nfl']) for (const v of ['/leaders/teams', '/leaders/teams?sort=success_off_rush', '/leaders/teams?view=programs&season=2025', '/leaders/teams?season=2025',
            '/leaders/special-teams', '/leaders/special-teams?view=punting', '/leaders/special-teams?view=punting&season=2025', '/coaches/pace', '/coaches/pace?view=seasons', '/year/2025/coaches/splits']) {
            const u = new URL(lg + v, 'https://x.y');
            expect(entitlementRedirect(lg + v, '/preview/pricing'), lg + v).toBe(isPlusGatedPage(u.pathname, { preview: true }, u.searchParams));
        }
        for (const r of ['/year/2025/players/usage', '/nfl/year/2025/players/usage/?sort=target_share', `/year/${USAGE_FIRST_SEASON}/players/usage`]) expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(true);
        for (const r of [`/year/${USAGE_FIRST_SEASON - 1}/players/usage`, '/year/2025/players/rushing', '/nfl/year/2025/players/usages']) expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(false);
        // the Form page, held to the gate itself (src/utils/plus.ts isFormPlusPage)
        for (const r of ['/form', '/nfl/form/', '/year/2025/form', '/nfl/year/2025/form/?view=coldest', '/nba/form', '/year/2025/form/x', '/year/2025/formation']) {
            const u = new URL(r, 'https://x.y');
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(isPlusGatedPage(u.pathname, { preview: true }, u.searchParams));
        }
        // the live games page, held to the gate itself (src/utils/plus.ts isGameWatchPage)
        for (const r of ['/watch', '/nfl/watch/', '/watch?games=401869533', '/nba/watch', '/watch/x', '/watchlist']) {
            const u = new URL(r, 'https://x.y');
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(isPlusGatedPage(u.pathname, { preview: true }, u.searchParams));
        }
        // a week's NFL Next Gen Stats board is a Plus page (src/utils/ngs.ts isNgsPlusView); the season board and an invalid week are free
        for (const r of ['/nfl/year/2025/ngs/receiving?week=3', '/nfl/year/2016/ngs/rushing/?week=21&sort=efficiency']) {
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(true);
        }
        for (const r of ['/nfl/year/2025/ngs/receiving', '/nfl/year/2025/ngs/receiving?week=0', '/nfl/year/2025/ngs/receiving?week=23',
            '/nfl/year/2015/ngs/passing?week=3', '/nfl/year/2019/ngs/passing?week=22', '/nfl/year/2099/ngs/passing?week=3', '/nfl/year/2025/ngs/defense?week=3']) {
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(false);
        }
        expect(entitlementRedirect('/nfl/year/2025/teams/luck', '/preview/pricing')).toBe(false);
        // college Situational is a Plus board too (parity Q4, 'cfb-situational'); a slug no board has is the route's own failure
        expect(entitlementRedirect('/year/2025/teams/tendencies', '/preview/pricing')).toBe(false);
        // the harness keeps its own copy of the Plus team boards: every board in utils/plus.ts must be in it
        for (const b of PLUS_TEAM_BOARDS) expect(entitlementRedirect(`/year/2025/teams/${b}`, '/preview/pricing'), b).toBe(true);
        for (const b of PLUS_NFL_TEAM_BOARDS) expect(entitlementRedirect(`/nfl/year/2025/teams/${b}`, '/preview/pricing'), `nfl ${b}`).toBe(true);
        // the chart builder: a Plus stat on an axis or Players mode (#721); any other chart is the route's own failure
        for (const r of ['/charts/builder?x=line_yards_off&y=adj_def_epa', '/nfl/charts/builder?entity=player&category=passing']) {
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(true);
        }
        expect(entitlementRedirect('/charts/builder?x=EPAplay_off&y=success_def', '/preview/pricing')).toBe(false);
        // the game finder of every league ('game-finder', src/utils/plus.ts isGameFinderPage)
        for (const r of ['/games/find', '/nfl/games/find?pass_yds=300', '/nba/games/find/', '/wnba/games/find', '/mbb/games/find', '/wbb/games/find?unit=team&pts=90']) {
            expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(true);
        }
        for (const r of ['/games', '/nfl/games/finder', '/nhl/games/find']) expect(entitlementRedirect(r, '/preview/pricing'), r).toBe(false);
        expect(entitlementRedirect('/pricing', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/pricing?plan=pro', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/pro/odds', '/preview/pro/odds')).toBe(false);
        expect(entitlementRedirect('/nba/game/1', '/preview/nba/game/1')).toBe(false);
        expect(entitlementRedirect('/pro/odds', '/preview/pricing-faq')).toBe(false);
        expect(entitlementRedirect('/pro/odds', undefined)).toBe(false);
    });

    test('only a gated Pro or Plus route counts: any other route landing on /pricing is its own failure', () => {
        expect(entitlementRedirect('/nba/game/1', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/about', '/pricing')).toBe(false);
        expect(entitlementRedirect('/pro/methodology', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/pro/login?next=/pro', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/promo', '/preview/pricing')).toBe(false);
        expect(entitlementRedirect('/pro', '/preview/pricing')).toBe(true);
        expect(entitlementRedirect('/plus', '/preview/pricing')).toBe(true);
    });

    test('names only the roots looked for and not found', () => {
        expect(missingRoots({ a: { present: true, tables: 0, rows: 0 }, b: { present: false }, c: null, d: { present: false } })).toEqual(['b', 'd']);
        expect(missingRoots({})).toEqual([]);
        expect(missingRoots(undefined)).toEqual([]);
    });
});

describe('splitThrottled', () => {
    const base = 'http://127.0.0.1:4321';
    const e429 = (url: string) => ({ text: 'Failed to load resource: the server responded with a status of 429 (Too Many Requests)', url });

    test('private loads count excluded CDN responses without retaining any resource URL', () => {
        const flag = 'season-finder-v2';
        const { selector, routes } = FLAG_EVIDENCE[flag];
        const route = routes[0]!;
        const resource = e429('https://a.espncdn.com/subscriber/only.png?token=secret');
        const options = { privateRoute: true, selector, entitled: true, seeded: false };
        const load = { status: 200, final: '/preview' + route.split('?')[0], roots: { [flag]: { present: true, tables: 1, rows: 2 } } };
        const clean = previewLoad(flag, route, 'mobile', { ...load, ...splitThrottled([resource, resource]) }, options);
        expect(clean).toMatchObject({ ok: true, redacted_429s: 2 });
        expect(clean).not.toHaveProperty('throttled');
        expect(throttledNote([clean])).toContain('2 private resource 429 responses');
        const mixed = splitThrottled([resource, e429('https://api.sportsdataverse.org/subscriber')]);
        const failed = previewLoad(flag, route, 'desktop', { ...load, ...mixed }, options);
        expect(failed).toMatchObject({ ok: false, redacted_429s: 1, errors: ['paid page console error'] });
        const note = throttledNote([clean, failed, { throttled: ['https://a.espncdn.com/public'] }]);
        expect(note).toContain('3 private resource 429 responses');
        expect(note).toContain('a.espncdn.com');
        expect(JSON.stringify([clean, failed, note])).not.toMatch(/subscriber|secret|only.png/);
    });

    test("ESPN's image CDN's 429 is set aside, with its URL", () => {
        const img = 'https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/1.png';
        expect(splitThrottled([e429(img)])).toEqual({ errors: [], throttled: ['https://a.espncdn.com/combiner/i'] });
    });

    test("a first-party API on another host or port, the CDN on a non-default port, and any message that is not a failed resource, stay the page's", () => {
        const api = e429('https://api.sportsdataverse.org/v1/nba_stats/shot_zones');
        const processor = e429('http://127.0.0.1:5177/nba/401811022/process');
        const text = { text: 'fetch failed: status of 429', url: 'https://a.espncdn.com/x.png' };
        const port = e429('https://a.espncdn.com:8443/x.png');
        const e4290 = { text: 'Failed to load resource: the server responded with a status of 4290 ()', url: 'https://a.espncdn.com/x.png' };
        const r = splitThrottled([api, processor, text, e4290, port]);
        expect(r.throttled).toEqual([]);
        expect(r.errors).toHaveLength(5);
    });

    test("the site's own 429, a 429 with no URL, and every other error stay the page's", () => {
        const own = e429(`${base}/api/client-log`);
        const js = { text: 'TypeError: x is undefined', url: '' };
        const cdn500 = { text: 'Failed to load resource: the server responded with a status of 500 ()', url: 'https://a.espncdn.com/x.png' };
        const noUrl = e429('');
        // a failed resource kept as an error names its URL: Chrome's text alone does not say which request failed
        expect(splitThrottled([own, js, cdn500, noUrl])).toEqual({
            errors: [`${own.text} ${own.url}`, js.text, `${cdn500.text} ${cdn500.url}`, noUrl.text], throttled: [] });
    });
});

describe('beaconErrors', () => {
    const js = (name: string) => JSON.stringify({ type: 'js_error', name, path: '/nba/players/1', game_id: null });

    test("counts a js_error only the page's beacon saw, and leaves out web vitals and unparsable bodies", () => {
        const vital = JSON.stringify({ type: 'web_vital', name: 'CLS', value: 0.01 });
        expect(beaconErrors([vital, 'not json', js('Uncaught TypeError: x is undefined')], [])).toEqual({
            errors: [{ text: "js error (from the page's error beacon): TypeError: x is undefined", url: '' }], notices: [] });
    });

    test('does not count an error twice when pageerror already saw it', () => {
        const seen = [{ text: 'boom-throw', url: '', src: 'pageerror' }, { text: 'boom-rej', url: '', src: 'pageerror' }];
        expect(beaconErrors([js('Uncaught Error: boom-throw'), js('unhandledrejection: Error: boom-rej')], seen))
            .toEqual({ errors: [], notices: [] });
        // a console error or a set-aside 429 is no pageerror: an error that merely contains its text still counts
        const console_ = [{ text: 'undefined', url: '' }];
        expect(beaconErrors([js("TypeError: Cannot read properties of undefined (reading 'x')")], console_).errors).toHaveLength(1);
        // and a pageerror is the same error only by its whole message: a short one never swallows a different error
        expect(beaconErrors([js('Uncaught TypeError: y is x')], [{ text: 'x', url: '', src: 'pageerror' }]).errors).toHaveLength(1);
        expect(beaconErrors([js('Uncaught TypeError: x is undefined')], [{ text: 'x is undefined', url: '', src: 'pageerror' }]).errors).toHaveLength(0);
    });

    test("sets ResizeObserver's loop notice aside by its whole message, with a count, and nothing that merely contains it", () => {
        const notice = 'ResizeObserver loop completed with undelivered notifications.';
        const tail = `${notice} TypeError: chart is null`;
        const r = beaconErrors([js(notice), js(notice), js('ResizeObserver loop limit exceeded'), js('Error: my ResizeObserver loop broke'), js(tail)], []);
        expect(r.notices).toEqual([{ text: notice, count: 2 }, { text: 'ResizeObserver loop limit exceeded', count: 1 }]);
        expect(r.errors.map((e) => e.text)).toEqual([
            "js error (from the page's error beacon): Error: my ResizeObserver loop broke", `js error (from the page's error beacon): ${tail}`]);
    });
});

test.each(['/admin/login', '/admin/access?admin_view=preview', '/admin/flag-lifecycle?admin_view=preview', '/admin/dataset-impact?admin_view=preview'])('the %s bounce needs owner evidence, and errors stay blocking', route => {
    const load = { final: '/admin/login', status: 200, errors: [] };
    expect(ownerLoginRedirect(route, load)).toBe(true);
    for (const problem of [{ status: 403 }, { status: 500 }, { final: '/preview/admin/login' }, { final: 'another origin' },
        { final: '/pricing' }, { final: '/admin/access' }, { final: '/preview/admin/access' },
        { error: 'timeout' }, { errors: ['uncaught'] }, { blocked: true }]) {
        expect(ownerLoginRedirect(route, { ...load, ...problem })).toBe(false);
    }
    expect(ownerLoginRedirect('/admin/accounts', load)).toBe(false);
});

test('the game finder console diagnostic still fails and identifies its script without request details', () => {
    const text = '%c%d font-size:0;color:transparent NaN';
    expect(splitThrottled([{ text, url: 'https://gameonpaper.com/_astro/app.js?token=private#hash', line: 12 },
        { text, url: 'https://example.org/private/route#hash' }, { text, url: '' }])).toEqual({
        errors: [text + ' [gameonpaper.com/app.js:13]', text + ' [example.org]', text], throttled: [],
    });
});

test('the NFL game finder keeps its pricing bounce on the same league', () => {
    expect(entitlementRedirect('/nfl/games/find', '/preview/nfl/pricing')).toBe(true);
    expect(entitlementRedirect('/nfl/games/find', '/preview/nba/pricing')).toBe(false);
    expect(entitlementRedirect('/nfl/game/401873094', '/preview/nfl/pricing')).toBe(false);
});

test('failed resources and page exceptions omit credentials, queries, fragments and stack contents', () => {
    const url = 'https://user:private@example.org/assets/widget.js?key=private#secret';
    const error = pageException({ message: 'Uncaught', stack: `Error: Uncaught\n at draw (${url}:15:23)\n at private` });
    const failed = { text: 'Failed to load resource: HTTP 500', url };
    expect(splitThrottled([error, failed]).errors).toEqual([
        'Uncaught [example.org/widget.js:15]', 'Failed to load resource: HTTP 500 https://example.org/assets/widget.js',
    ]);
});

describe('production preview E2 context', () => {
    const pricing = { status: 200, final: '/preview/pricing' };
    const probes = ['%c%d font-size:0;color:transparent NaN', '%c%o font-size:0;color:transparent {}']
        .map(text => ({ text, url: 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/' }));
    test('only the observed Turnstile console diagnostics on a mounted pricing page become counted notices', () => {
        const real = [
            { ...probes[0], src: 'pageerror' },
            { ...probes[1], text: 'Failed to load resource: the server responded with a status of 404' },
            { ...probes[1], text: 'TurnstileError' },
            { ...probes[0], url: 'https://gameonpaper.com/pricing' },
            { ...probes[0], url: 'https://challenges.cloudflare.com.example/cdn-cgi/challenge-platform/' },
            { ...probes[0], url: 'https://challenges.cloudflare.com/turnstile/v0/api.js' },
            { ...probes[0], url: '' },
        ];
        const errors = [...probes, ...real];
        expect(turnstileDiagnostics(pricing, errors, true)).toMatchObject({ errors: real, notices: [{ count: 2 }] });
        expect(turnstileDiagnostics(pricing, errors, false).errors).toEqual(errors);
        for (const load of [{ ...pricing, status: 403 }, { ...pricing, blocked: true }, { ...pricing, final: '/preview/game/1' }]) {
            expect(turnstileDiagnostics(load, errors, true).errors).toEqual(errors);
        }
    });
    test('the Dec 26 report form probes are notices only on the direct, mounted preview', () => {
        const report = { status: 200, final: '/preview/report-error' };
        const captured = [probes[0], probes[0], probes[1], probes[1]];
        const check = (changes: object) => previewLoad('data-error-report', '/report-error', 'mobile',
            { ...report, roots: { 'data-error-report': { present: true } }, ...changes }, { selector: '[data-flag="data-error-report"]' });
        expect(check({}).ok).toBe(true);
        expect(check({ redirected: true }).ok).toBe(false);
        expect(check({ roots: {} }).ok).toBe(false);
        const failure = { ...probes[1], src: 'pageerror' };
        expect(turnstileDiagnostics(report, [...captured, failure], true)).toMatchObject({
            errors: [failure], notices: [{ count: 4 }],
        });
        expect(turnstileDiagnostics(report, captured, false).errors).toEqual(captured);
        for (const changes of [{ redirected: true }, { blocked: true }, { status: 403 }, { final: '/report-error' }, { final: '/preview/report-error/other' }]) {
            expect(turnstileDiagnostics({ ...report, ...changes }, captured, true).errors).toEqual(captured);
        }
    });
    test('pricing is measured directly, never substituted for a gated page', () => {
        const notices = [{ text: 'Cloudflare Turnstile console probe', count: 4 }];
        const load = { ...pricing, pricingRedirect: true, notices, roots: { 'gop-plus': { present: true } } };
        const check = (route: string, data: object, entitled = false) =>
            previewLoad('gop-plus', route, 'desktop', data, { selector: '[data-flag="gop-plus"]', entitled });
        expect(check('/pricing', load).ok).toBe(true);
        expect(check('/search/seasons', load)).toMatchObject({ ok: null, notices });
        expect(check('/search/seasons', load, true).ok).toBe(false);
        expect(check('/about', load).ok).toBe(false);
        expect(check('/search/seasons', { ...load, pricingRedirect: false }).ok).toBe(false);
        expect(check('/search/seasons', { ...load, final: '/preview/another-board' }).ok).toBe(false);
        expect(previewLoad('gop-plus', '/all-time/players/passing', 'desktop', load, { board: true, selector: 'table.table-responsive' }).ok).toBe(false);
        for (const change of [{ errors: ['client crash'] }, { status: 500 }, { final: '/pricing' }, { final: '/preview/nfl/pricing' }]) {
            expect(check('/search/seasons', { ...load, ...change }).ok).toBe(false);
        }
        expect(check('/pricing', { ...load, errors: ['client crash'] }).ok).toBe(false);
        expect(check('/pricing', pricing).ok).toBe(false);
    });
    test('a guest teaser proves five actual board rows and both links, a paid board must render more', () => {
        const route = '/all-time/players/passing';
        const root = { present: true, teaser: true, links: true, rows: 5 };
        const guest = { status: 200, final: '/preview' + route, roots: { 'gop-plus': root } };
        const options = { selector: 'table.table-responsive', board: true, paid: { status: 200, final: '/preview' + route } };
        const check = (changes: object, entitled = false) => previewLoad('gop-plus', route, 'mobile',
            { ...guest, roots: { 'gop-plus': { ...root, ...changes } } }, { ...options, entitled }).ok;
        for (const change of [{ final: '/preview/another-board' }, { redirected: true }]) {
            expect(previewLoad('gop-plus', route, 'mobile', { ...guest, ...change }, options).ok).toBe(false);
        }
        expect(check({})).toBe(true);
        for (const rejected of [{ rows: 0 }, { rows: 6 }, { teaser: false }, { links: false }]) expect(check(rejected)).toBe(false);
        expect(check({}, true)).toBe(false);
        expect(check({ rows: 100, teaser: false }, true)).toBe(true);
    });
    test('a missing Pro session is unmeasured, never evidence for a missing or exposed paid panel', () => {
        const route = '/nba/game/401909088';
        const guest = { status: 200, final: '/preview' + route, roots: { 'bball-lines': { present: false } } };
        const check = (changes: object, paid = false) => previewLoad('bball-lines', route, 'mobile',
            { ...guest, ...changes }, { selector: '#lines-body', seeded: paid }).ok;
        const populated = { roots: { 'bball-lines': { present: true, tables: 1, rows: 3 } } };
        expect(check({})).toBeNull();
        for (const rejected of [populated, { errors: ['exception'] }, { status: 404 }, { final: '/preview' }]) expect(check(rejected)).toBe(false);
        expect(check({}, true)).toBe(false);
        expect(check({ roots: { 'bball-lines': { present: true, tables: 1, rows: 0 } } }, true)).toBe(false);
        expect(check(populated, true)).toBe(true);
        const both = (changes: object, probe: object = {}) => previewLoad('bball-lines', route, 'mobile',
            { ...guest, ...changes }, { selector: '#lines-body', paid: { ...guest, ...populated, ...probe } }).ok;
        expect(both({})).toBe(true);
        expect(both({ blocked: true })).toBeNull();
        for (const failed of [populated, { errors: ['exception'] }, { status: 404 }, { final: '/preview' }, { redirected: true }]) {
            expect(both(failed)).toBe(false);
        }
        expect(both({}, { redirected: true })).toBe(false);
        expect(both({}, { final: '/preview' })).toBe(false);
        expect(both({}, { errors: ['paid page console error'] })).toBe(false);
    });
});
