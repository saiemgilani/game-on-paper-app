// Request-local rehearsals only. No persisted flags, accounts, billing or provider reads.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import type { AstroGlobal } from 'astro';
import { describe, expect, test, vi } from 'vitest';
import ColumnPicker from '../src/components/leaderboards/ColumnPicker.astro';
import Pricing from '../src/components/routes/PricingRoute.astro';
import { claimExport, PLUS_EXPORTS_PER_DAY } from '../src/resources/plus';
import { prepareBasketballCoaches } from '../src/routes/basketball/coaches';
import { preparePortalTotals } from '../src/routes/portalTotals';
import { coachNextDir, coachOpenDir, sortCoachRows, type CoachBoardColumn } from '../src/utils/coaches';
import { isFeatureEnabled, isPlusLaunched } from '../src/utils/features';
import {
    isPlusGatedPage, parseSavedTeams, PLUS_PAST_ROWS, PLUS_TEASER_ROWS, PLUS_TOP_ROWS, plusCardItems, starSyncLeagues, teaserCutsBoard,
} from '../src/utils/plus';
import { proAllows, PRO_ANALYST_PDFS_PER_MONTH, PRO_FILES_PER_DAY, PRO_TIERS, type ProEntitlement } from '../src/utils/pro';
import { mbbPageGate } from '../src/utils/proMbb';
import { cleanStars } from '../src/utils/starredPlayers';

vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));
vi.mock('../src/resources/billing', () => ({ billingConfigured: () => false }));
vi.mock('../src/resources/sdv', () => ({ retrieveRows: async () => [] }));
vi.mock('../src/resources/portalTotals', () => ({
    retrievePortalRows: async () => Array.from({ length: 7 }, (_, i) => ({
        position: 'QB', from_school: 'Test ' + i, to_school: null, status_norm: 'entered', entered_at: '2026-01-07',
    })),
}));
vi.mock('../src/static/teams.json', () => ({ default: { teams: Array.from({ length: 7 }, (_, i) => ({
    team_id: 91000 + i, name: 'Test ' + i, seasons: [2026],
})) } }));

const launch = (overrides: Record<string, boolean> = {}) => ({
    flagOverrides: { pro: true, 'gop-plus': true, 'pro-odds': false, ...overrides },
});
const expires = '2040-01-01';
const plus = { tier: 'plus', expires };

describe('visibility at a simulated joint launch', () => {
    test('closed Plus stays closed and the odds panels require Pro when tested separately', () => {
        expect(isPlusLaunched(launch({ 'gop-plus': false }))).toBe(false);
        const locals = launch();
        expect(isPlusLaunched(locals)).toBe(true);
        expect(isFeatureEnabled('pro', locals)).toBe(true);
        expect(isFeatureEnabled('pro-odds', locals)).toBe(false);
        for (const flag of ['bball-lines', 'bball-props', 'nfl-props']) {
            const odds = launch({ 'pro-odds': true, [flag]: true });
            expect(isFeatureEnabled(flag, odds)).toBe(false);
            expect(isFeatureEnabled(flag, { ...odds, plus })).toBe(false);
            expect(isFeatureEnabled(flag, { ...odds, plus, pro: { tier: 'analyst', expires } })).toBe(true);
        }
    });

    test.each(['passing', 'receiving', 'rushing'])('NFL %s season stays free, only valid weeks get the Plus gate', (slug) => {
        const path = '/nfl/year/2025/ngs/' + slug;
        const gate = (week: string, enabled = true) => isPlusGatedPage(path, launch({ nfl: true, 'nfl-ngs': enabled }), new URLSearchParams(week));
        for (const q of ['', 'week=0', 'week=23', 'week=all']) expect(gate(q)).toBe(false);
        for (const q of ['week=1', 'week=18', 'week=22']) {
            expect(gate(q)).toBe(true);
            expect(gate(q, false)).toBe(false);
        }
    });

    test.each(['cfb', 'nfl', 'nba', 'wnba', 'mbb', 'wbb'] as const)('%s finder, My teams and personal CSV agree with the Plus card', (league) => {
        const live = new Set(['game-finder', 'bball-my-teams', 'bball-csv-export', 'bball-starred-players', 'starred-players-sync', league]);
        const enabled = (flag: string) => live.has(flag);
        const path = (league === 'cfb' ? '' : '/' + league) + '/games/find';
        expect(isPlusGatedPage(path, launch(Object.fromEntries([...live].map(f => [f, true]))))).toBe(true);
        expect(isPlusGatedPage(path, launch({ [league]: true, 'game-finder': false }))).toBe(false);
        const name = ({ cfb: 'college football', nfl: 'NFL', nba: 'NBA', wnba: 'WNBA', mbb: "men's college basketball", wbb: "women's college basketball" })[league];
        const summary = () => plusCardItems(enabled).filter(line => /^(My teams|CSV export)/.test(line));
        const lines = summary();
        expect(lines).toHaveLength(2);
        for (const line of lines) expect(line).toContain(name);
        expect(lines[1]).toContain('for personal use');
        const basketball = !['cfb', 'nfl'].includes(league);
        const ids = Array.from({ length: 201 }, (_, i) => String(91000 + i));
        expect(parseSavedTeams({ [league]: ids })[league]).toEqual(ids.slice(0, 40));
        expect(starSyncLeagues(enabled)).toEqual(basketball ? [league] : []);
        if (basketball) {
            expect(cleanStars(ids)).toEqual(ids.slice(-200));
            const boards = launch({ [league]: true, 'bball-leaderboards-v2': true, 'wnba-current-impact': true });
            const leaders = '/' + league + '/leaderboards';
            expect(isPlusGatedPage(leaders, boards)).toBe(false);
            const view = league === 'nba' || league === 'wnba' ? 'board=impact&impact=current' : 'board=impact';
            expect(isPlusGatedPage(leaders, boards, new URLSearchParams(view))).toBe(true);
            live.delete('bball-my-teams');
            live.delete('bball-csv-export');
            for (const line of summary()) expect(line).not.toContain(name);
            const locals = launch({ 'bball-lineups': true });
            expect(isFeatureEnabled('bball-lineups', locals)).toBe(false);
            expect(isFeatureEnabled('bball-lineups', { ...locals, plus })).toBe(true);
        }
    });

    test('one daily personal game export allowance spans all leagues, with a UTC reset', async () => {
        const email = 'synthetic@offline.invalid';
        const day = new Date('2040-02-01T23:59:59Z');
        expect(PLUS_EXPORTS_PER_DAY).toBe(100);
        for (let i = 0; i < PLUS_EXPORTS_PER_DAY; i++) expect(await claimExport(email, day)).toBe('ok');
        expect(await claimExport(email, day)).toBe('over');
        expect(await claimExport(email, new Date('2040-02-02T00:00:00Z'))).toBe('ok');
    });

    test('a short board never gets a paywall at its exact free limit', () => {
        const limits = [PLUS_TEASER_ROWS, PLUS_TOP_ROWS, PLUS_PAST_ROWS];
        expect(limits).toEqual([5, 10, 25]);
        for (const limit of limits) {
            expect(teaserCutsBoard(limit, limit)).toBe(false);
            expect(teaserCutsBoard(limit + 1, limit)).toBe(true);
        }
    });

    test.each(PRO_TIERS)('%s football and MBB page and file access, with and without the portal add-on', tier => {
        const viewer: ProEntitlement = { tier, expires };
        const programSide = tier === 'pro' || tier === 'program';
        const mbb = (path: string, enabled: boolean, pro?: ProEntitlement) =>
            mbbPageGate({ ...launch({ 'pro-mbb': enabled }), plus, pro } as unknown as App.Locals, '/pro/mbb' + path);
        expect(mbb('', false, viewer)).toBe('404');
        expect(mbb('', true)).toBe('pricing');
        expect(mbb('/players/91001', true, viewer)).toBeNull();
        expect(mbb('/rosters/91000', true, viewer)).toBe(programSide ? null : 'pricing');
        expect(mbb('/portal', true, viewer)).toBe('pricing');
        expect(mbb('/portal', true, { ...viewer, addons: ['portal'] })).toBeNull();
        expect(proAllows(viewer, '/pro/teams')).toBe(programSide);
        expect(proAllows(viewer, '/pro/wbb/staff')).toBe(programSide);
        expect(proAllows(viewer, '/pro/file/pro/mbb/2040/rosters/91000.pdf')).toBe(programSide);
        expect(proAllows(viewer, '/pro/file/pro/mbb/2040/players/91001.pdf')).toBe(true);
        for (const path of ['/pro/portal', '/pro/file/pro/mbb/2040/portal/board.csv']) {
            expect(proAllows(viewer, path)).toBe(false);
            expect(proAllows({ ...viewer, addons: ['portal'] }, path)).toBe(true);
        }
    });

    test('pricing renders the same plan boundaries without selling held odds or basketball scouting', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const locals = { ...launch({
            'pro-mbb': false, 'bball-lines': false, 'bball-props': false, 'nfl-props': false,
            nfl: true, nba: true, wnba: true, mbb: true, wbb: true, 'bball-my-teams': true, 'bball-csv-export': true,
        }), league: 'cfb' } as unknown as App.Locals;
        const html = await container.renderToString(Pricing, { locals, request: new Request('https://offline.invalid/pricing') });
        expect(html).toContain('Every Pro plan includes Plus.');
        expect(html).toContain(PRO_ANALYST_PDFS_PER_MONTH + ' PDFs a month');
        expect(html).toContain('no monthly PDF limit');
        expect(PRO_FILES_PER_DAY).toBe(150);
        expect(html).toContain('the Scout Pack');
        expect(html).toContain('transfer portal board is an add-on');
        expect(html).toContain('for personal use');
        expect(html).not.toContain('The odds board:');
        expect(html).not.toContain('/pro/mbb');
        expect(html).toContain('Coming soon');
    });
});

test.each([[false, false], [false, true], [true, false], [true, true]])('extra column menus require both switches (%s, %s)', async (parent, more) => {
    const container = await AstroContainer.create();
    const locals = { ...launch({ 'hide-columns': parent, 'hide-columns-more': more }), league: 'nfl' } as unknown as App.Locals;
    for (const extra of [false, true]) {
        const html = await container.renderToString(ColumnPicker, { locals, props: { board: 'synthetic', more: extra } });
        expect(html.includes('data-board="nfl/synthetic"')).toBe(parent && (!extra || more));
    }
});

test('portal selection cannot override the five-team teaser or the team switch', async () => {
    const open = (paid: boolean, team: boolean) => preparePortalTotals({
        url: new URL('https://offline.invalid/portal?team=91006&pos=QB&dir=asc'),
        locals: { ...launch({ 'cfb-portal-team': team }), plus: paid ? plus : undefined },
        response: { headers: new Headers() },
    } as unknown as AstroGlobal, new Date('2026-01-10T15:00:00Z'));
    const free = await open(false, true);
    expect(free).toMatchObject({ locked: true, position: null, ascending: false, team: null, totals: { positions: [], days: [] } });
    expect(free.totals?.teams).toHaveLength(5);
    expect((await open(true, false)).team).toBeNull();
    const paid = await open(true, true);
    expect(paid.team).toMatchObject({ id: 91006, totals: { total: { losses: 1 } } });
    expect(paid.totals?.teams).toHaveLength(7);
});

test.each(['nba', 'wnba', 'mbb', 'wbb'] as const)('%s coach sort URL only applies with the heading switch', async league => {
    const open = (enabled: boolean, dir: string) => prepareBasketballCoaches({
        url: new URL('https://offline.invalid/' + league + '/coaches?dir=' + dir),
        locals: { ...launch({ 'coach-sort-dir': enabled }), league },
        response: { headers: new Headers() },
    } as unknown as AstroGlobal, league);
    const closed = await open(false, 'asc');
    expect(closed).toMatchObject({ league });
    expect(closed).not.toHaveProperty('dir');
    for (const dir of ['asc', 'desc']) expect(await open(true, dir)).toMatchObject({ league, dir });
});

test.each([false, true])('coach heading toggles, resets and keeps missing scores last (lower is better %s)', lowerIsBetter => {
    const column: CoachBoardColumn = { key: 'metric', label: 'Test', hover: 'Test', format: 'int', lowerIsBetter };
    const rows = [null, 3, 1, 3].map((metric, index) => ({ metric, index }));
    const first = coachOpenDir(column);
    const next = coachNextDir(column, 'metric', first);
    expect(next).toBe(lowerIsBetter ? 'desc' : 'asc');
    expect(sortCoachRows(rows, column, next).map(r => r.index)).toEqual(lowerIsBetter ? [1, 3, 2, 0] : [2, 1, 3, 0]);
    expect(coachNextDir(column, 'metric', next!)).toBeUndefined();
    expect(coachNextDir(column, 'other', first)).toBeUndefined();
});
