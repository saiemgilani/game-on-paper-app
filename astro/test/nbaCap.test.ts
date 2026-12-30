// 'nba-team-cap-sheet' (ACC-0375): the admin-only strip, the private release read, the middleware gate, the route's
// viewer split (owner D5) and the render, on the synthetic fixture (test/fixtures/nba-team-cap.json).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const secrets: Record<string, string | undefined> = vi.hoisted(() => ({ ADMIN_PASS: 'test-secret' }));
vi.mock('astro:env/server', () => ({ getSecret: (k: string) => secrets[k] }));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
const PLUS_VIEWER = { tier: 'plus', email: 'reader@example.test' };
const plusViewer = vi.hoisted(() => vi.fn());
vi.mock('../src/resources/pro', async (orig) => ({ ...(await orig<object>()), plusViewer }));

import { CAP_RELEASE_URL, CAP_TTL_MS, inspectCapFile, readCapFile, resetCapMemo } from '../src/resources/nbaCap';
import { CAP_UNAVAILABLE, CAP_UNCONFIGURED, evidenceFixtureOn, prepareNbaTeamCap } from '../src/routes/nba/teamCap';
import {
    ADMIN_FIELD_PATHS, adminFieldPaths, depthChart, fmtMoney, isNbaTeamCapPath, overUnder, picksNeedReview, playerBadges, salaryCell,
    salaryKnown, sheetFor, STATUS_BADGE, stripAdminOnly, teamSalaryLabel, tradeKicker, unknownAdminFields, type CapFile,
} from '../src/utils/nbaCap';
import { FLAGS } from '../src/utils/features';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { withTokens } from './helpers/gopTokens';

const FIXTURE = readFileSync(new URL('./fixtures/nba-team-cap.json', import.meta.url), 'utf8');
const file = (): CapFile => JSON.parse(FIXTURE);
const TOKEN = 'github_pat_TESTONLY';
const NETS = '1610612751';
const ASSET_URL = 'https://api.github.com/repos/sportsdataverse/nba-cap-data/releases/assets/42';
const STORAGE_URL = 'https://objects.githubusercontent.com/signed/gop_team_cap.json?sig=x';
const release = { tag_name: 'nba_cap_sheets', draft: false };
const uploaded = { name: 'gop_team_cap.json', url: ASSET_URL, state: 'uploaded', size: 1 };

/** A GitHub that serves `body` as the asset: the release JSON, a 302 from the asset URL, the signed storage URL. */
function github(body: unknown, opts: { releaseStatus?: number; assetUrl?: string; digest?: string | null } = {}) {
    const calls: { url: string; headers: Record<string, string>; redirect?: string }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, headers: { ...(init?.headers as Record<string, string>) }, redirect: init?.redirect });
        if (url === CAP_RELEASE_URL) {
            return opts.releaseStatus ? new Response('nope', { status: opts.releaseStatus })
                : Response.json({ ...release, assets: [{ name: 'other.json', url: `${ASSET_URL}0` },
                    { ...uploaded, url: opts.assetUrl ?? ASSET_URL, digest: opts.digest, size: new TextEncoder().encode(JSON.stringify(body)).length }] });
        }
        if (url === (opts.assetUrl ?? ASSET_URL)) return new Response(null, { status: 302, headers: { Location: STORAGE_URL } });
        if (url === STORAGE_URL) return Response.json(body);
        return new Response('unexpected', { status: 599 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { calls, fetchMock };
}

beforeEach(() => { resetCapMemo(); secrets.NBA_CAP_DATA_TOKEN = TOKEN; secrets.NBA_CAP_EVIDENCE_FIXTURE = undefined; secrets.PYTHON_HTTP_URL = undefined; plusViewer.mockReset().mockResolvedValue(PLUS_VIEWER); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the path the flag gates', () => {
    test('only /nba/team/<id>/cap', () => {
        expect(isNbaTeamCapPath(`/nba/team/${NETS}/cap`)).toBe(true);
        expect(isNbaTeamCapPath(`/nba/team/${NETS}/cap/`)).toBe(true);
        for (const p of [`/nba/team/${NETS}`, `/nba/team/${NETS}/card.png`, `/wnba/team/1/cap`, `/nba/team/abc/cap`, `/nba/team/${NETS}/cap/x`]) {
            expect(isNbaTeamCapPath(p), p).toBe(false);
        }
    });
});

describe('admin_only_fields (one mapping, ADMIN_FIELD_PATHS)', () => {
    const nets = () => sheetFor(file(), 17, 'BKN')!;
    test('players.trade_value removes both trade values and nothing else', () => {
        const before = nets();
        const after = stripAdminOnly(before, ['players.trade_value']);
        for (const p of after.team.players!) {
            expect(p).not.toHaveProperty('outgoing_trade_value');
            expect(p).not.toHaveProperty('incoming_trade_value');
            expect(p.salary_by_season).toBeDefined();
            expect(p).toHaveProperty('trade_kicker_pct');
        }
        expect(before.team.players![0].outgoing_trade_value, 'the cached file is never mutated').toBe(42000000);
    });
    test('every field_sources name has a mapping, and each mapping removes something real', () => {
        const f = file();
        for (const name of Object.keys(f.field_sources)) {
            expect(ADMIN_FIELD_PATHS[name], name).toBeDefined();
            expect(JSON.stringify(stripAdminOnly(nets(), [name])), name).not.toBe(JSON.stringify(nets()));
        }
    });
    test('the other names strip their fields; an unmapped dotted name is its own path', () => {
        const s = stripAdminOnly(nets(), ['players.trade_kicker', 'picks', 'cap_lines', 'team_salary', 'players.age']);
        expect(s.team.players![0]).not.toHaveProperty('trade_kicker_pct');
        expect(s.team.players![0]).not.toHaveProperty('age');
        expect(s.team.players![0].years_with_team).toBe(3);
        expect(s.team.picks).toBeUndefined();
        expect(s.cap_lines).toBeUndefined();
        expect(s.team.by_season![0]).not.toHaveProperty('team_salary');
        expect(s.team.by_season![0]).not.toHaveProperty('cap_space');
        expect(s.team.by_season![0], 'the status chip is read off the payroll').not.toHaveProperty('status');
        expect(s.team.by_season![0].season).toBe(2027);
        expect(adminFieldPaths('players.age')).toEqual(['team.players.age']);
        expect(adminFieldPaths('as_of_date')).toEqual(['as_of_date']);
    });
    test('a name the mapping lacks still lands on the sheet: team fields under team, a teams. prefix dropped', () => {
        expect(adminFieldPaths('players')).toEqual(['team.players']);
        expect(adminFieldPaths('depth_position')).toEqual(['team.depth_position']);
        expect(adminFieldPaths('teams.players.age')).toEqual(['team.players.age']);
        for (const name of ['players.age', 'teams.players.age', 'players.position', 'by_season.status', 'picks.protection', 'as_of_date', 'logo']) {
            expect(JSON.stringify(stripAdminOnly(nets(), [name])), name).not.toBe(JSON.stringify(nets()));
        }
    });
    test('a name that strips nothing is reported, so the route fails closed', () => {
        const f = (names: string[]) => unknownAdminFields({ ...file(), admin_only_fields: names });
        expect(f(Object.keys(file().field_sources))).toEqual([]);
        expect(f(['players.age', 'teams.players.age', 'logo', 'as_of_date'])).toEqual([]);
        expect(f(['players.contract', 'toString', 'constructor', 'players.age'])).toEqual(['players.contract', 'toString', 'constructor']);
        expect(f(['team', 'teams']), 'the team itself cannot be stripped').toEqual(['team', 'teams']);
        const moved = file();
        for (const p of moved.teams.flatMap((t) => t.players ?? [])) { (p as any).trade = { out: p.outgoing_trade_value }; delete p.outgoing_trade_value; }
        expect(unknownAdminFields({ ...moved, admin_only_fields: ['players.trade_value'] }), 'a mapped group whose fields moved').toEqual(['players.trade_value']);
    });
    test('an empty list strips nothing', () => {
        expect(stripAdminOnly(nets(), [])).toEqual(nets());
    });
});

describe('the cells', () => {
    const p1 = () => sheetFor(file(), 17, 'BKN')!.team.players![0];
    test('amount, under contract, blank', () => {
        expect(salaryCell(p1(), 2027)).toEqual({ kind: 'amount', amount: 40000000 });
        expect(salaryCell(p1(), 2030)).toEqual({ kind: 'under-contract' });
        expect(salaryCell(p1(), 2031)).toEqual({ kind: 'blank' });
        expect(salaryCell(p1(), 2040)).toEqual({ kind: 'blank' });
    });
    test('money, over/(under), the totals label', () => {
        expect(fmtMoney(40000000)).toBe('$40,000,000');
        expect(fmtMoney(-29000000)).toBe('($29,000,000)');
        expect(overUnder(-1000000)).toBe(1000000); // $1M over the cap
        expect(overUnder(29000000)).toBe(-29000000); // $29M under the tax
        expect(overUnder(null)).toBeNull();
        const rows = sheetFor(file(), 17, 'BKN')!.team.by_season!;
        expect(teamSalaryLabel(rows[0])).toBe('$151,000,000');
        expect(teamSalaryLabel(rows[3])).toBe('3 under contract');
        expect(teamSalaryLabel(undefined)).toBe('');
        expect(salaryKnown(rows[0])).toEqual({ known: 8, rostered: 9, lowerBound: true });
        expect(salaryKnown(rows[1]), 'future seasons carry no roster count').toBeNull();
        expect(salaryKnown(sheetFor(file(), 1, 'ATL')!.team.by_season![0])).toEqual({ known: 2, rostered: 2, lowerBound: false });
        for (const [r, m] of [[8, -1], [8, 9], [0, 0], [8.5, 1], [8, null]] as const) expect(salaryKnown({ ...rows[0], rostered: r, players_without_salary: m }), `${r}/${m}`).toBeNull();
    });
    test('badges, kicker, depth chart, pick note', () => {
        const players = sheetFor(file(), 17, 'BKN')!.team.players!;
        expect(playerBadges(players[3])).toEqual(['Poison pill', 'Base year']);
        expect(playerBadges(players[8])).toEqual(['No contract on file']);
        expect(tradeKicker(players[0])).toBe('15% ($2,000,000)');
        expect(tradeKicker(players[2])).toBe('5%');
        expect(tradeKicker(players[1])).toBe('');
        expect(depthChart(players).map((g) => [g.position, g.players.map((p) => p.name)])).toEqual([
            ['PG', ['Player One', 'Player Six']], ['SG', ['Player Two']], ['SF', ['Player Three', 'Player Seven']], ['PF', ['Player Four']], ['C', ['Player Five', 'Player Eight']],
        ]);
        expect(picksNeedReview([])).toBe(true);
        expect(picksNeedReview(undefined)).toBe(true);
        expect(picksNeedReview(sheetFor(file(), 17, 'BKN')!.team.picks)).toBe(true);
        expect(picksNeedReview(sheetFor(file(), 17, 'BKN')!.team.picks!.map((k) => ({ ...k, reviewed: true })))).toBe(false);
    });
    test('status chips use the house ramp, green to purple, never Bootstrap red, yellow or blue (owner, 12-13)', () => {
        expect(STATUS_BADGE).toEqual({
            under_cap: 'hulk-bg-green', under_minimum: 'bg-secondary', over_cap: 'hulk-bg-level-3', over_tax: 'hulk-bg-level-2',
            over_first_apron: 'hulk-bg-level-1', over_second_apron: 'hulk-bg-purple',
        });
        expect(Object.values(STATUS_BADGE).join(' ')).not.toMatch(/bg-(danger|warning|info|primary)/);
        // each hulk class has a light rule (nav-header.css) and a dark one (dark-game.css), both with black text: AA on every step
        for (const file of ['nav-header.css', 'dark-game.css']) {
            const css = withTokens(readFileSync(new URL(`../public/assets/css/${file}`, import.meta.url), 'utf8'));
            for (const cls of Object.values(STATUS_BADGE).filter((c) => c.startsWith('hulk-'))) {
                // the bare class as a whole selector (not .x:hover or .x .y), so a pseudo-class rule cannot stand in for it
                const body = css.match(new RegExp(`\\.${cls}(?=\\s*[,{])[^{]*\\{([^}]*)\\}`))?.[1];
                expect(body, `${file} ${cls}`).toMatch(/background:\s*#[0-9a-f]{6}/i);
                expect(body, `${file} ${cls}`).toMatch(/color:\s*black/);
            }
        }
    });
    test('a conflicting club identifier cannot substitute another franchise even in a partial release', () => {
        expect(sheetFor(file(), 17, 'ATL')).toBeNull();
        const partial = file();
        const nets = partial.teams.find(t => t.espn_team_id === 17)!;
        partial.teams = [{ ...nets, espn_team_id: 1 }];
        expect(sheetFor(partial, 17, 'BKN')).toBeNull();
        expect(sheetFor(partial, 1, 'ATL')).toBeNull();
        partial.teams = [{ ...nets, abbr: 'NJN' }];
        expect(sheetFor(partial, 17, 'BKN')?.team.espn_team_id).toBe(17);
    });
    test('a team is found by ESPN id, then abbreviation', () => {
        expect(sheetFor(file(), 1, 'XXX')!.team.abbr).toBe('ATL');
        expect(sheetFor(file(), 999, 'ATL')!.team.espn_team_id).toBe(1);
        expect(sheetFor(file(), 999, 'XXX')).toBeNull();
    });
});

describe('readCapFile: the private release asset', () => {
    test('no token: unconfigured, and no request at all', async () => {
        secrets.NBA_CAP_DATA_TOKEN = undefined;
        const { fetchMock } = github(file());
        expect(await readCapFile()).toEqual({ ok: false, reason: 'unconfigured' });
        expect(fetchMock).not.toHaveBeenCalled();
    });
    test('removing configuration stops a cached sheet from being served', async () => {
        const { fetchMock } = github(file());
        expect((await readCapFile(1_000)).ok).toBe(true);
        secrets.NBA_CAP_DATA_TOKEN = undefined;
        expect(await readCapFile(2_000)).toEqual({ ok: false, reason: 'unconfigured' });
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    test('rejects a matching filename linked to another repository', async () => {
        const { fetchMock } = github(file(), { assetUrl: ASSET_URL.replace('nba-cap-data', 'other') });
        expect(await inspectCapFile()).toMatchObject({ ok: false, failure: 'asset-lookup' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    test('reads the asset by name, follows the redirect without the token, and keeps it 6 hours', async () => {
        const { calls, fetchMock } = github(file());
        const r = await readCapFile(1_000);
        expect(r.ok && r.file.teams.length).toBe(2);
        expect(calls.map((c) => c.url)).toEqual([CAP_RELEASE_URL, ASSET_URL, STORAGE_URL]);
        expect(calls[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
        expect(calls[1].headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/octet-stream' });
        expect(calls[0].redirect, 'the token-bearing release read follows no redirect').toBe('error');
        expect(calls[1].redirect).toBe('manual');
        expect(calls[2].redirect).toBe('error');
        expect(calls[2].headers.Authorization, 'the signed storage URL never sees the token').toBeUndefined();
        expect(await readCapFile(1_000 + CAP_TTL_MS - 1)).not.toHaveProperty('stale');
        expect(fetchMock).toHaveBeenCalledTimes(3);
        await readCapFile(1_000 + CAP_TTL_MS);
        expect(fetchMock).toHaveBeenCalledTimes(6);
    });
    test('a failed read is unavailable, logs no token, waits a minute, then retries', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        github(file(), { releaseStatus: 404 });
        expect(await readCapFile(1_000)).toEqual({ ok: false, reason: 'unavailable' });
        expect(JSON.stringify(err.mock.calls)).not.toContain(TOKEN);
        const { fetchMock } = github(file());
        expect(await readCapFile(1_000 + 59_999)).toEqual({ ok: false, reason: 'unavailable' });
        expect(fetchMock, 'no GitHub round trip per view during an outage').not.toHaveBeenCalled();
        expect((await readCapFile(1_000 + 60_000)).ok).toBe(true);
        expect(fetchMock).toHaveBeenCalled();
    });
    test('owner diagnostics separate HTTP failures without exposing the response or changing the public read', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const [status, remaining, failure] of [
            [401, '1', 'release-denied'], [403, '1', 'release-denied'], [403, '0', 'release-limited'],
            [429, '1', 'release-limited'], [404, '1', 'release-not-found'], [503, '1', 'release-read'],
        ] as const) {
            resetCapMemo();
            const { fetchMock } = github(file());
            fetchMock.mockResolvedValueOnce(new Response('private body', { status, headers: { 'x-ratelimit-remaining': remaining } }));
            expect(await inspectCapFile(100)).toEqual({ ok: false, reason: 'unavailable', failure });
            expect(await readCapFile(101)).toEqual({ ok: false, reason: 'unavailable' });
            expect(fetchMock).toHaveBeenCalledTimes(1);
        }
        expect(JSON.stringify(err.mock.calls)).not.toContain('private body');
    });
    test('ambiguous asset listings never trigger a download', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fetchMock } = github(file());
        fetchMock.mockResolvedValueOnce(Response.json({ ...release, assets: [uploaded, uploaded] }));
        expect(await inspectCapFile(100)).toMatchObject({ failure: 'asset-lookup' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
    test('an equally sized replacement cannot supersede the verified asset', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const healthy = file();
        const digest = 'sha256:' + createHash('sha256').update(JSON.stringify(healthy)).digest('hex');
        github(healthy, { digest });
        expect(await inspectCapFile(100)).toEqual({ ok: true, file: healthy, digestVerified: true });
        expect(await readCapFile(101)).toEqual({ ok: true, file: healthy });
        expect(await inspectCapFile(102)).toMatchObject({ digestVerified: true });
        const changed = { ...healthy, as_of_date: '2026-12-14' };
        github(changed, { digest });
        expect(await inspectCapFile(100 + CAP_TTL_MS)).toEqual({ ok: true, file: healthy, stale: true, failure: 'asset-read', digestVerified: true });
        expect(JSON.stringify(err.mock.calls)).not.toContain(digest);
        const { fetchMock } = github(changed, { digest: digest.slice(0, -1) });
        expect(await inspectCapFile(100 + CAP_TTL_MS + 60_000)).toMatchObject({ stale: true, failure: 'asset-lookup', digestVerified: true });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        github(changed, { digest: null });
        expect(await inspectCapFile(100 + CAP_TTL_MS + 120_000)).toEqual({ ok: true, file: changed, digestVerified: false });
    });
    test('out-of-window years cannot replace a memo that includes a shorter team history', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const healthy = file();
        github(healthy);
        expect(await inspectCapFile(100)).toEqual({ ok: true, file: healthy, digestVerified: false });
        const malformed = file();
        malformed.teams[0].by_season![0].season = 2026;
        github(malformed);
        expect(await inspectCapFile(100 + CAP_TTL_MS)).toEqual({ ok: true, file: healthy, digestVerified: false, stale: true, failure: 'invalid-file' });
    });
    test('an explicitly unverified report stays unverified when a malformed refresh is rejected', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const healthy = { ...file(), cap_rules_verified: false };
        github(healthy);
        expect(await inspectCapFile(100)).toEqual({ ok: true, file: healthy, digestVerified: false });
        github({ ...healthy, cap_rules_verified: 'false' });
        expect(await inspectCapFile(100 + CAP_TTL_MS)).toEqual({ ok: true, file: healthy, digestVerified: false, stale: true, failure: 'invalid-file' });
    });
    test('only a published release and a complete upload can populate the cache', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const [metadata, failure, count] of [
            [{ ...release, tag_name: 'other' }, 'release-read', 1],
            [{ ...release, draft: true }, 'release-read', 1],
            [{ ...release, assets: [{ ...uploaded, state: 'starter' }] }, 'asset-lookup', 1],
            [{ ...release, assets: [uploaded] }, 'asset-read', 3],
        ] as const) {
            resetCapMemo();
            const { fetchMock } = github(file());
            fetchMock.mockResolvedValueOnce(Response.json(metadata));
            expect(await inspectCapFile(100)).toMatchObject({ failure });
            expect(fetchMock).toHaveBeenCalledTimes(count);
        }
    });
    test.each(['http://objects.githubusercontent.com/a', 'https://objects.githubusercontent.com.evil.example/a',
        'https://user@objects.githubusercontent.com/a'])('rejects unexpected storage %s before fetching it', async location => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fetchMock } = github(file());
        fetchMock.mockResolvedValueOnce(Response.json({ ...release, assets: [uploaded] }))
            .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location } }));
        expect(await inspectCapFile(100)).toMatchObject({ failure: 'asset-read' });
        expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    test.each(['release-read', 'asset-read'])('interrupted body stays in %s', async stage => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fetchMock } = github(file());
        const interrupted = new Response(new ReadableStream({ start(controller) { controller.error(new Error('interrupted')); } }));
        if (stage === 'asset-read') {
            fetchMock.mockResolvedValueOnce(Response.json({ ...release, assets: [uploaded] }));
        }
        fetchMock.mockResolvedValueOnce(interrupted);
        expect(await inspectCapFile(500)).toEqual({ ok: false, reason: 'unavailable', failure: stage });
    });
    test('diagnostics retain the failed stage across the retry window without leaking exception details', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const { fetchMock } = github(file());
        fetchMock.mockRejectedValueOnce(new Error('sensitive signed URL'));
        expect(await inspectCapFile(500)).toEqual({ ok: false, reason: 'unavailable', failure: 'release-read' });
        expect(await inspectCapFile(600)).toEqual({ ok: false, reason: 'unavailable', failure: 'release-read' });
        expect(await readCapFile(700)).toEqual({ ok: false, reason: 'unavailable' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(err.mock.calls)).not.toContain('sensitive signed URL');
        github({ invalid: true });
        expect(await inspectCapFile(60_500)).toMatchObject({ failure: 'invalid-file' });
        github(file());
        expect(await inspectCapFile(120_500)).not.toHaveProperty('failure');
    });

    test('every request carries a timeout; a stale copy is served while GitHub is down', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const timeout = vi.spyOn(AbortSignal, 'timeout');
        const { fetchMock } = github(file());
        await readCapFile(1_000);
        expect(timeout.mock.calls, 'a 5 s timeout on each of the three requests').toEqual([[5_000], [5_000], [5_000]]);
        for (const [, init] of fetchMock.mock.calls) expect((init as RequestInit).signal).toBe(timeout.mock.results[fetchMock.mock.calls.findIndex(([, i]) => i === init)].value);
        github(file(), { releaseStatus: 503 });
        const stale = await readCapFile(1_000 + CAP_TTL_MS);
        expect(stale).toMatchObject({ ok: true, stale: true });
        expect(stale.ok && stale.file.as_of_date).toBe('2026-12-13');
        const { fetchMock: idle } = github(file());
        expect((await readCapFile(1_000 + CAP_TTL_MS + 59_999)).ok, 'the stale copy, no refetch inside the minute').toBe(true);
        expect(idle).not.toHaveBeenCalled();
        github(file(), { releaseStatus: 503 });
        expect(await readCapFile(1_000 + 24 * 60 * 60 * 1000), 'never older than a day').toEqual({ ok: false, reason: 'unavailable' });
    });
    test.each([{ teams: [] }, { seasons: [] }, { seasons: [null] }, { seasons: [2027, 2027] },
        { season: 2026 }, { as_of_date: '2026-02-29' }, { as_of_date: '' }])(
        'an unusable release (%j) cannot displace a healthy cached file', async patch => {
            vi.spyOn(console, 'error').mockImplementation(() => {});
            const healthy = file();
            github(healthy);
            expect(await readCapFile(100)).toEqual({ ok: true, file: healthy });
            github({ ...healthy, ...patch });
            expect(await inspectCapFile(100 + CAP_TTL_MS)).toEqual({
                ok: true, stale: true, file: healthy, digestVerified: false, failure: 'invalid-file',
            });
            resetCapMemo();
            expect(await inspectCapFile(100)).toEqual({ ok: false, reason: 'unavailable', failure: 'invalid-file' });
        });
    test('views that land together share one read', async () => {
        const { fetchMock } = github(file());
        const [a, b, c] = await Promise.all([readCapFile(1_000), readCapFile(1_000), readCapFile(1_000)]);
        expect([a.ok, b.ok, c.ok]).toEqual([true, true, true]);
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    test('a file the page cannot render, or one with duplicates, is unavailable and never kept', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const broken: [string, (f: any) => void][] = [
            ['a missing privacy marker', (f) => { delete f.private; }],
            ['a string verification flag', (f) => { f.cap_rules_verified = 'false'; }],
            ['an invalid team id', (f) => { f.teams[0].espn_team_id = 0; }],
            ['a missing player id', (f) => { delete f.teams[0].players[0].espn_athlete_id; }],
            ['mixed types mask a duplicate player', (f) => { f.teams[0].players[1].espn_athlete_id = String(f.teams[0].players[0].espn_athlete_id); }],
            ['players not a list', (f) => { f.teams[0].players = {}; }],
            ['a duplicate team', (f) => { f.teams[1].espn_team_id = 17; }],
            ['a duplicate player', (f) => { f.teams[0].players[1].espn_athlete_id = f.teams[0].players[0].espn_athlete_id; }],
            ['a missing season total key', (f) => { delete f.teams[0].by_season[0].season; }],
            ['text payroll', (f) => { f.teams[0].by_season[0].team_salary = 'unknown'; }],
            ['fractional contracts', (f) => { f.teams[0].by_season[0].under_contract = 2.5; }],
            ['unknown payroll status', (f) => { f.teams[0].by_season[0].status = 'unverified'; }],
            ['negative player salary', (f) => { f.teams[0].players[0].salary_by_season[0].amount = -1; }],
            ['false contract as text', (f) => { f.teams[0].players[0].salary_by_season[0].under_contract = 'false'; }],
            ['an unlisted salary season', (f) => { f.teams[0].players[0].salary_by_season[0].season = 2033; }],
            ['a string salary season', (f) => { f.teams[0].players[0].salary_by_season[0].season = '2027'; }],
            ['a duplicate season total', (f) => { f.teams[0].by_season[1].season = 2027; }],
            ['a duplicate salary season', (f) => { f.teams[0].players[0].salary_by_season[1].season = 2027; }],
            ['swap_with not a list', (f) => { f.teams[0].picks[0].swap_with = 'PHX'; }],
        ];
        for (const [label, breakIt] of broken) {
            resetCapMemo();
            const f = file(); breakIt(f); github(f);
            expect(await readCapFile(), label).toEqual({ ok: false, reason: 'unavailable' });
        }
    });
    test('an asset URL off api.github.com never gets the token; a body that is not a cap file is unavailable', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const { calls } = github(file(), { assetUrl: 'https://evil.example/gop_team_cap.json' });
        expect(await readCapFile()).toEqual({ ok: false, reason: 'unavailable' });
        expect(calls.map((c) => c.url)).toEqual([CAP_RELEASE_URL]);
        resetCapMemo();
        github({ hello: 'world' });
        expect(await readCapFile()).toEqual({ ok: false, reason: 'unavailable' });
        resetCapMemo();
        const { admin_only_fields: _, ...noList } = file();
        github(noList);
        expect(await readCapFile(), 'no admin_only_fields list: fail closed, never show everything').toEqual({ ok: false, reason: 'unavailable' });
        resetCapMemo();
        github({ ...file(), admin_only_fields: [7] });
        expect(await readCapFile(), 'a name that is not a string').toEqual({ ok: false, reason: 'unavailable' });
    });
});

describe('the middleware gate', () => {
    async function rewrite(path: string, cookie?: string) {
        let to: string | undefined = 'never-called';
        const headers = cookie ? { cookie } : undefined;
        const ctx: any = { request: new Request(`https://gameonpaper.com${path}`, { headers }), locals: {}, cache: { set: () => {} }, redirect: (l: string, s = 302) => new Response(null, { status: s, headers: { Location: l } }) };
        const { onRequest } = await import('../src/middleware');
        await (onRequest as any)(ctx, async (t?: string) => { to = t; return new Response('ok'); });
        return { to, locals: ctx.locals };
    }
    test('the flag is preview, never on', () => expect(FLAGS['nba-team-cap-sheet']).toBe('preview'));
    test('a public viewer is 404d; a preview viewer reaches the page with the Plus entitlement read', async () => {
        expect((await rewrite(`/nba/team/${NETS}/cap`)).to).toBe('/404');
        const cookie = `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`;
        const r = await rewrite(`/nba/team/${NETS}/cap`, cookie);
        expect(r.to).toBeUndefined();
        expect(r.locals.preview).toBe(true);
        expect(plusViewer, 'the entitlement is read for the sheet').toHaveBeenCalled();
        expect(r.locals.plus, 'and the reader it returns is what the route sees').toEqual(PLUS_VIEWER);
        // the team page itself is untouched by the cap gate
        expect((await rewrite(`/nba/team/${NETS}`, cookie)).locals).not.toHaveProperty('plus');
    });
    test('the cap gate stands on its own once the NBA league is on', async () => {
        const was = FLAGS.nba;
        FLAGS.nba = 'on';
        try {
            // (/preview/... without the cookie bounces to the public path, which lands here)
            for (const p of [`/nba/team/${NETS}/cap`, `/nba/team/${NETS}/cap/`]) expect((await rewrite(p)).to, p).toBe('/404');
            expect((await rewrite(`/nba/team/${NETS}`)).to, 'the team page itself is not gated').not.toBe('/404');
        } finally { FLAGS.nba = was; }
    });
});

describe('the route: who sees what (owner D5)', () => {
    const astro = (locals: Record<string, unknown>, id = NETS, host = 'gameonpaper.com') =>
        ({ params: { id }, locals, response: { headers: new Headers() }, url: new URL(`https://${host}/nba/team/${id}/cap`) } as any);
    describe('the PR-evidence fixture switch', () => {
        const ROOT = new URL('../../', import.meta.url);
        const prodApi = /"PYTHON_HTTP_URL":\s*"([^"]+)"/.exec(readFileSync(new URL('astro/wrangler.jsonc', ROOT), 'utf8'))![1];
        const local = new URL('https://127.0.0.1:4321/');
        const evidenceEnv = () => { secrets.NBA_CAP_DATA_TOKEN = undefined; secrets.NBA_CAP_EVIDENCE_FIXTURE = '1'; secrets.PYTHON_HTTP_URL = 'http://127.0.0.1:5177'; };
        test('off by default: no switch, the page stays fail-closed', async () => {
            secrets.NBA_CAP_DATA_TOKEN = undefined; secrets.PYTHON_HTTP_URL = 'http://127.0.0.1:5177';
            expect(evidenceFixtureOn(local)).toBe(false);
            expect(await prepareNbaTeamCap(astro({ plus: { tier: 'plus' } }, NETS, '127.0.0.1:4321'))).toEqual({ notFound: true });
        });
        test('on in the local evidence preview: the fixture, as a Plus viewer sees it', async () => {
            evidenceEnv();
            const { fetchMock } = github(file());
            expect(evidenceFixtureOn(local)).toBe(true);
            const r = await prepareNbaTeamCap(astro({}, NETS, '127.0.0.1:4321'));
            expect('sheet' in r && r.sheet.team.players![0].name).toBe('Player One');
            expect(fetchMock, 'no GitHub read').not.toHaveBeenCalled();
        });
        test('production ignores it: its host, its backend, or a token each turn it off', async () => {
            evidenceEnv();
            expect(prodApi).toBe('https://api.gameonpaper.com');
            expect(evidenceFixtureOn(new URL('https://gameonpaper.com/nba/team/1/cap')), 'production host').toBe(false);
            secrets.PYTHON_HTTP_URL = prodApi;
            expect(evidenceFixtureOn(local), "production's PYTHON_HTTP_URL").toBe(false);
            evidenceEnv(); secrets.NBA_CAP_DATA_TOKEN = TOKEN;
            expect(evidenceFixtureOn(local), 'a token is set').toBe(false);
            evidenceEnv();
            expect(await prepareNbaTeamCap(astro({}, NETS, 'gameonpaper.com'))).toEqual({ notFound: true });
        });
        test('set only by the evidence workflow: never in wrangler config, CI tests or the deploy', () => {
            for (const f of ['astro/wrangler.jsonc', '.github/workflows/deploy.yml', '.github/workflows/test.yml']) {
                expect(readFileSync(new URL(f, ROOT), 'utf8'), f).not.toContain('NBA_CAP_EVIDENCE_FIXTURE');
            }
            expect(readFileSync(new URL('.github/workflows/pr-evidence.yml', ROOT), 'utf8')).toContain("NBA_CAP_EVIDENCE_FIXTURE: '1'");
        });
    });
    test('every render is no-store; an unknown team is the 404', async () => {
        const a = astro({ plus: { tier: 'plus' } }, '123');
        expect(await prepareNbaTeamCap(a)).toEqual({ notFound: true });
        expect(a.response.headers.get('Cache-Control')).toBe('no-store');
        expect(a.locals.league, 'the nav, footer and NBA styles key off it').toBe('nba');
    });
    test('no token or a failed read: a notice for an admin, the 404 for anyone else', async () => {
        secrets.NBA_CAP_DATA_TOKEN = undefined;
        expect(await prepareNbaTeamCap(astro({ adminAuthed: true, adminPlus: true }))).toMatchObject({ notice: CAP_UNCONFIGURED });
        expect(await prepareNbaTeamCap(astro({ plus: { tier: 'plus' } }))).toEqual({ notFound: true });
        secrets.NBA_CAP_DATA_TOKEN = TOKEN;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        github(file(), { releaseStatus: 500 });
        expect(await prepareNbaTeamCap(astro({ adminAuthed: true, adminPlus: true }))).toMatchObject({ notice: CAP_UNAVAILABLE });
        expect(await prepareNbaTeamCap(astro({ preview: true }))).toEqual({ notFound: true });
    });
    test('an admin_only_fields name it cannot strip: a notice for an admin, the 404 for anyone else, never the sheet', async () => {
        github({ ...file(), admin_only_fields: ['players.contract'] });
        expect(await prepareNbaTeamCap(astro({ plus: { tier: 'plus' } }))).toEqual({ notFound: true });
        const r = await prepareNbaTeamCap(astro({ adminAuthed: true, adminPlus: true }));
        expect('notice' in r && r.notice).toContain('players.contract');
    });
    test('a preview viewer without Plus gets the Plus card and none of the file', async () => {
        github(file());
        const r = await prepareNbaTeamCap(astro({ preview: true, plus: null }));
        expect(r).toMatchObject({ teaser: true });
        expect(r).not.toHaveProperty('sheet');
    });
    test('Plus gets the sheet without admin_only_fields; an admin keeps them, except in ?admin_view=live', async () => {
        const f = file();
        f.admin_only_fields = ['players.trade_value'];
        github(f);
        const plus = await prepareNbaTeamCap(astro({ preview: true, plus: { tier: 'plus' } })) as any;
        expect(plus.sheet.team.players[0]).not.toHaveProperty('outgoing_trade_value');
        expect(plus.sheet.team.players[0].salary_by_season).toHaveLength(6);
        const admin = await prepareNbaTeamCap(astro({ adminAuthed: true, adminPlus: true })) as any;
        expect(admin.sheet.team.players[0].outgoing_trade_value).toBe(42000000);
        const live = await prepareNbaTeamCap(astro({ adminAuthed: true, adminPlus: false, plus: { tier: 'plus' } })) as any;
        expect(live.sheet.team.players[0]).not.toHaveProperty('outgoing_trade_value');
    });
});

describe('the render', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const team = { team_id: 1610612751, tricode: 'BKN', name: 'Brooklyn Nets', color: '#000000', espn_id: 17 };
    async function render(props: Record<string, unknown>) {
        const { default: Route } = await import('../src/components/routes/NbaTeamCapRoute.astro');
        return container.renderToString(Route, {
            props: { team, ...props },
            request: new Request(`https://gameonpaper.com/nba/team/${NETS}/cap`),
            locals: { league: 'nba', preview: true } as any,
        });
    }
    test('the sheet: header, grid, totals band, cards, footer', async () => {
        const html = await render({ sheet: sheetFor(file(), 17, 'BKN') });
        expect(html).toContain('data-flag="nba-team-cap-sheet"');
        expect(html).toMatch(/<h1[^>]*>Brooklyn Nets<\/h1>/); // the name once, no tricode
        expect(html).toContain('As of Dec 13, 2026');
        expect(html).toMatch(/Cap<\/span><span class="numeral">\$150,000,000/);
        expect(html).toContain('2026-27');
        expect(html).toContain('2031-32');
        expect(html).toContain('Player One');
        expect(html).toContain('$40,000,000');
        expect(html).toContain('under contract</td>');
        expect(html).toContain('3 under contract');
        expect(html).toMatch(/text-danger[^"]*">\(\$29,000,000\)/); // 2026-27: $29M under the tax, red in parentheses
        expect(html).toMatch(/class="numeral text-center text-nowrap">\$1,000,000/); // $1M over the cap: not red
        expect(html).toContain('Over cap</span>');
        expect(html).toContain('Salary known for 8 of 9 players');
        expect(html.match(/Salary known for/g), 'the current season only').toHaveLength(1);
        expect(html.match(/nba-cap-lower-bound/g), 'the current status is a floor: 8 of 9 known').toHaveLength(1);
        expect(html).toContain('Poison pill');
        expect(html).toContain('15% ($2,000,000)');
        expect(html).toContain('BKN &rarr; SAS');
        expect(html).toContain('swap with PHX');
        expect(html).toContain('Pick ledger not yet reviewed');
        expect(html).toContain('Private beta. Sources: ESPN, NBA cap rules, curated pick ledger.');
        expect(html).toContain('team-logo-17');
        expect(html).not.toContain('plus-teaser');
    });
    test('a reviewed ledger carries no note; a stripped field renders blank', async () => {
        const s = stripAdminOnly(sheetFor(file(), 17, 'BKN')!, ['players.trade_kicker']);
        s.team.picks = s.team.picks!.map((k) => ({ ...k, reviewed: true }));
        const html = await render({ sheet: s });
        expect(html).not.toContain('Pick ledger not yet reviewed');
        expect(html).not.toContain('15%');
    });
    test('a stripped season or as-of date renders blank, never NaN', async () => {
        const html = await render({ sheet: stripAdminOnly(sheetFor(file(), 17, 'BKN')!, ['season', 'as_of_date']) });
        expect(html, 'CI checks out under a path containing NaN, so match the label').not.toContain('NaN-NaN');
        expect(html).not.toContain('As of');
        expect(html).toContain('$150,000,000');
    });
    test('a card whose field is admin-only is gone, not shown as missing', async () => {
        const html = await render({ sheet: stripAdminOnly(sheetFor(file(), 17, 'BKN')!, ['picks', 'depth']) });
        expect(html).not.toContain('id="nba-cap-picks"');
        expect(html).not.toContain('Pick ledger not yet reviewed');
        expect(html).not.toContain('id="nba-cap-depth"');
        expect(html).not.toContain('No depth chart on file');
    });
    test('a fully known payroll is not labeled a lower bound', async () => {
        const html = await render({ sheet: sheetFor(file(), 1, 'ATL') });
        expect(html).toContain('Salary known for 2 of 2 players');
        expect(html).not.toContain('nba-cap-lower-bound');
    });
    test('with the payroll admin-only, no coverage line about a salary that is not shown', async () => {
        const html = await render({ sheet: stripAdminOnly(sheetFor(file(), 17, 'BKN')!, ['team_salary']) });
        expect(html).not.toContain('Salary known for');
        expect(html).not.toContain('nba-cap-lower-bound');
    });
    test('the teaser: the Plus card, no figures, no names', async () => {
        const html = await render({ teaser: true });
        expect(html).toContain('id="plus-teaser"');
        expect(html).toContain('the Brooklyn Nets cap sheet');
        expect(html).toContain('data-flag="nba-team-cap-sheet"');
        expect(html).not.toMatch(/\$\d/);
        expect(html).not.toContain('Player One');
    });
    test("the admin's notice", async () => {
        const html = await render({ notice: CAP_UNCONFIGURED });
        expect(html).toContain('id="nba-cap-notice"');
        expect(html).toContain('NBA_CAP_DATA_TOKEN');
        expect(html).not.toContain('plus-teaser');
    });
});
