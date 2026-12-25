import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// The men's roster builder and transfer fit (/pro/mbb/builder, /pro/mbb/fit, ACC-2026-0466). Who may open them is in
// proMbb.test.ts. The numbers are paid and this repository is public: the teams under fixtures/pro/mbb/builder/ are
// gop-pro's made-up ones, and golden-cases.json is what its mbb/strength.py answers for them.
vi.mock('astro:env/server', () => ({ getSecret: () => 'test-secret' }));
vi.mock('cloudflare:workers', async () => ({ env: (await import('./helpers/memKV')).memEnv }));

import { PRO_BUCKET } from './helpers/memKV';
import { withoutRoot } from './helpers/astroRoot';
import {
    builderHref, builderTrust, buildRoster, candidates, defaultRoster, fitRows, MAX_ADDED, mayBeDone, outlook, outlookRows, positionOf,
    project, rankAmong, readBuilder, searchPlayers, withoutPlayer, withPlayer, type BuilderFile, type Projection,
} from '../src/utils/proMbbBuilder';

const read = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/pro/mbb/builder/${name}.json`, import.meta.url)).toString());
const file = read<BuilderFile>('2028');
const doc = readBuilder(file)!;
const cases = read<{ case: string; team_id: string; ids: string[]; answer: Projection }[]>('golden-cases');
const [ALDER, BIRCH, CEDAR, DOGWOOD] = ['9000', '9001', '9002', '9003'];
const teamOf = (id: string) => doc.teams.find((t) => t.id === id)!;
const playerOf = (id: string) => doc.players.find((p) => p.id === id)!;
const roster = (query: string, id = ALDER) => buildRoster(new URLSearchParams(query), doc, id);
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe('the forecast', () => {
    test.each(cases)('$case ($team_id) is gop-pro\'s', ({ team_id, ids: on, answer }) => {
        const got = project(teamOf(team_id).em, team_id, on.map(playerOf), doc.model);
        expect(got.em).toBeCloseTo(answer.em, 6);
        expect(got.new_share).toBeCloseTo(answer.new_share, 6);
        expect(got.new_bpm).toBeCloseTo(answer.new_bpm, 6);
        expect(ids(got.players)).toEqual(ids(answer.players));
        got.players.forEach((p, i) => {
            expect(p.share, p.id).toBeCloseTo(answer.players[i].share, 6);
            expect(p.bpm, p.id).toBeCloseTo(answer.players[i].bpm, 6);
        });
        // five spots' worth of minutes, whoever plays them
        expect(got.new_share + got.players.reduce((s, p) => s + p.share, 0)).toBeCloseTo(5, 9);
    });

    test('the default roster is gop-pro\'s: no seniors, nobody four seasons on', () => {
        for (const c of cases.filter((x) => x.case.startsWith('default'))) expect(ids(defaultRoster(doc, c.team_id)).sort(), c.team_id).toEqual([...c.ids].sort());
        expect(mayBeDone({ ...playerOf('500000'), seasons: 4 })).toBe(true);
    });

    test('a missing file is no document', () => expect(readBuilder(null)).toBeNull());
});

describe('a roster in a link', () => {
    test('adds, drops and keeps; what changes nothing or is unknown is ignored', () => {
        const start = roster('');
        expect(start.edited).toBe(false);
        const moved = roster('add=500040,500001&drop=500000');
        expect(ids(moved.roster)).toContain('500040');
        expect(ids(moved.roster)).toContain('500001'); // a senior kept
        expect(ids(moved.roster)).not.toContain('500000');
        expect(ids(moved.leaving)).toContain('500000');
        expect(moved.edited).toBe(true);
        for (const q of ['add=500000', 'drop=500001', 'drop=500040', 'add=1,x,__proto__,%20', 'add=', 'drop=,,']) expect(roster(q), q).toEqual(start);
        expect(roster('add=500040,500040').moves.add).toEqual(['500040']);
        expect(roster('add=500040&drop=500040').moves).toEqual({ add: ['500040'], drop: [] });
    });

    test('takes at most fifteen additions', () => {
        expect(roster(`add=${doc.players.filter((p) => p.from_id !== ALDER).map((p) => p.id).join(',')}`).moves.add).toHaveLength(MAX_ADDED);
    });

    test('adding then removing, or the other way round, comes back to the same link', () => {
        const none = { add: [], drop: [] };
        expect(withoutPlayer(withPlayer(none, '500040'), '500040')).toEqual(none);
        expect(withPlayer(withoutPlayer(none, '500000'), '500000')).toEqual(none);
        expect(builderHref(ALDER)).toBe('/pro/mbb/builder/9000');
        expect(builderHref(ALDER, { add: ['1', '2'], drop: ['3'] }, 'x')).toBe('/pro/mbb/builder/9000?add=1,2&drop=3#x');
    });
});

test('the outlook ranks both seasons, filters and sorts', () => {
    const rows = outlook(doc);
    expect(rows.map((t) => t.next_rank)).toEqual([1, 2, 3, 4]);
    expect(rows.every((t, i) => i === 0 || rows[i - 1].next >= t.next)).toBe(true);
    expect(rows.toSorted((a, b) => a.rank - b.rank).map((t) => t.em)).toEqual(doc.teams.map((t) => t.em).sort((a, b) => b - a));
    for (const t of rows) {
        expect(t.back + t.leaving, t.team).toBe(doc.byTeam.get(t.id)!.length);
        expect(rankAmong(rows, t.id, t.next), t.team).toBe(t.next_rank);
    }
    expect(outlookRows(rows, { q: 'birch' }).map((t) => t.id)).toEqual([BIRCH]);
    expect(outlookRows(rows, { sort: 'team' }).map((t) => t.team)).toEqual(rows.map((t) => t.team).sort());
    const { conference } = teamOf(CEDAR);
    expect(outlookRows(rows, { conference: conference! }).every((t) => t.conference === conference)).toBe(true);
});

test('players to add: none from this team, best first, a likely leaver only by name', () => {
    const team = teamOf(ALDER);
    const on = defaultRoster(doc, ALDER);
    const all = candidates(doc, team, on);
    expect(all.length).toBeGreaterThan(5);
    expect(all.every((c, i) => c.player.from_id !== ALDER && !mayBeDone(c.player) && (i === 0 || all[i - 1].gain >= c.gain))).toBe(true);
    const before = project(team.em, ALDER, on, doc.model).em;
    expect(all[0].gain).toBeCloseTo(project(team.em, ALDER, [...on, all[0].player], doc.model).em - before, 9);
    expect(candidates(doc, team, on, { q: 'blake pine' }).map((c) => c.player.id)).toEqual(['500021']); // a senior
    expect(candidates(doc, team, on, { pos: 'C' }).every((c) => positionOf(c.player) === 'C')).toBe(true);
    expect(searchPlayers(doc).every((p) => !mayBeDone(p) && p.min >= 200)).toBe(true);
    expect(ids(searchPlayers(doc, { q: 'INDY SORREL' }))).toEqual(['500068']);
});

test('positions: ESPN\'s five and its three', () => {
    const at = (pos: string | null) => positionOf({ ...doc.players[0], pos });
    expect(['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', null, '', 'ATH'].map(at)).toEqual(['G', 'G', 'G', 'F', 'F', 'F', 'C', null, null, null]);
});

test('fit: every school once, the gain is with the player minus without, and the player is never on both sides', () => {
    const star = playerOf('500000');
    const rows = fitRows(doc, star);
    expect(ids(rows).sort()).toEqual([ALDER, BIRCH, CEDAR, DOGWOOD]);
    expect(rows.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(rows.filter((r) => r.own).map((r) => r.id)).toEqual([ALDER]);
    for (const r of rows) {
        const others = defaultRoster(doc, r.id).filter((p) => p.id !== star.id);
        const em = (list: typeof others) => project(r.em, r.id, list, doc.model).em;
        expect(r.gain, r.team).toBeCloseTo(em([...others, star]) - em(others), 9);
        expect(r.same, r.team).toBe(others.filter((p) => p.pos === 'G').length);
    }
    expect(fitRows(doc, { ...star, pos: null }).every((r) => r.same === null)).toBe(true);
    expect(fitRows(doc, star, 'em').map((r) => r.id)[0]).toBe(outlook(doc).find((t) => t.rank === 1)!.id);
});

test('the trust sentence claims nothing when the forecast is no better', () => {
    expect(builderTrust(doc.accuracy)).toContain('it was better in');
    const flat = builderTrust({ ...doc.accuracy, mae: 6, mae_mean_reversion: 6 });
    expect(flat).toContain('did no better');
    expect(flat).not.toContain('it was better in');
});

describe('the pages', () => {
    const viewer = { email: 'coach@example.edu', tier: 'pro', expires: '2099-01-01T00:00:00Z', addons: ['portal'] };
    const PAGES = {
        outlook: () => import('../src/pages/pro/mbb/builder/index.astro'),
        builder: () => import('../src/pages/pro/mbb/builder/[id].astro'),
        search: () => import('../src/pages/pro/mbb/fit/index.astro'),
        fit: () => import('../src/pages/pro/mbb/fit/[id].astro'),
    };
    let container: Awaited<ReturnType<typeof AstroContainer.create>>;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); }, 120_000);
    const publish = async (over: Partial<BuilderFile> = {}) => {
        await PRO_BUCKET.put('pro/mbb/builder/index.json', JSON.stringify(read('index')));
        await PRO_BUCKET.put('pro/mbb/builder/2028.json', JSON.stringify({ ...file, ...over }));
    };
    beforeEach(async () => { PRO_BUCKET.m.clear(); await publish(); });
    const respond = async (page: keyof typeof PAGES, url: string) => container.renderToResponse((await PAGES[page]()).default as any, {
        params: { id: url.split('?')[0].split('/')[4] }, request: new Request(`https://gameonpaper.com${url}`), locals: { preview: true, pro: viewer } as any,
    });
    const render = async (page: keyof typeof PAGES, url: string) => {
        const res = await respond(page, url);
        expect(res.status, url).toBe(200);
        const html = await res.text();
        const main = html.split('data-flag="pro-mbb">').at(-1)!.split('<footer')[0];
        expect(withoutRoot(main), url).not.toMatch(/undefined|NaN|>\s*null|\[object|\$\s?\d/);
        return main;
    };
    const row = (html: string, mark: string) => html.split(mark)[1].split('</tr>')[0];

    test('the outlook: every team, early while the season runs, the limits as published', async () => {
        const html = await render('outlook', '/pro/mbb/builder');
        for (const t of doc.teams) expect(html, t.team).toContain(`href="/pro/mbb/builder/${t.id}"`);
        expect(html).toContain('id="pro-builder-early"');
        for (const limit of doc.limits) expect(html.replaceAll('&#39;', "'")).toContain(limit);
        await publish({ status: 'final' });
        expect(await render('outlook', '/pro/mbb/builder')).not.toContain('id="pro-builder-early"');
        expect(await render('outlook', '/pro/mbb/builder?q=%3Cb%3E')).toContain('&lt;b&gt;');
    }, 60_000);

    test('the builder: links carry the roster on, and the model stays on the server', async () => {
        const html = await render('builder', '/pro/mbb/builder/9000?add=500040&drop=500000&q=sorrel');
        const table = html.split('id="pro-roster-table"')[1].split('</table>')[0];
        expect(row(table, 'data-player="500040"')).toContain('href="/pro/mbb/builder/9000?drop=500000#pro-roster-panel"');
        expect(table).not.toContain('data-player="500000"');
        const gone = html.split('id="pro-leaving-table"')[1].split('</table>')[0];
        expect(row(gone, 'data-player="500000"')).toContain('href="/pro/mbb/builder/9000?add=500040#pro-roster-panel"');
        expect(row(gone, 'data-player="500000"')).toContain('Removed');
        expect(row(gone, 'data-player="500001"')).toContain('Senior');
        const found = html.split('id="pro-found"')[1].split('</table>')[0];
        expect(row(found, 'data-player="500060"')).toContain('?add=500040,500060&amp;drop=500000#pro-roster-panel');
        for (const field of ['name="add" value="500040"', 'name="drop" value="500000"', 'id="pro-reset"', 'id="pro-lineup"', 'id="pro-roster-panel"', 'id="pro-find-panel"']) expect(html, field).toContain(field);
        expect(html).not.toMatch(/s0mv|max_share|min_new/);
        expect(await render('builder', '/pro/mbb/builder/9000')).not.toContain('id="pro-reset"');
        expect(await render('builder', '/pro/mbb/builder/9000?q=nobody')).toContain('id="pro-no-hits"');
    }, 60_000);

    test('the builder still answers with everyone taken off', async () => {
        const html = await render('builder', `/pro/mbb/builder/9000?drop=${ids(defaultRoster(doc, ALDER)).join(',')}`);
        expect(html).not.toContain('id="pro-lineup"');
        expect(row(html, 'id="pro-newcomers"')).toContain('200');
    }, 60_000);

    test('the fit report: the player\'s own school is the comparison, not a row; filters narrow', async () => {
        const html = await render('fit', '/pro/mbb/fit/500060?level=any');
        const table = html.split('id="pro-fit"')[1].split('</table>')[0];
        expect(table).not.toContain(`data-team="${DOGWOOD}"`);
        expect(row(table, `data-team="${ALDER}"`)).toContain('href="/pro/mbb/builder/9000?add=500060"');
        expect(html).not.toContain('id="pro-fit-eligibility"');
        const stronger = await render('fit', '/pro/mbb/fit/500000');
        for (const t of doc.teams) expect(stronger.includes(`data-team="${t.id}"`), t.team).toBe(t.id !== ALDER && t.em >= teamOf(ALDER).em);
        // the strongest team's own player: nothing at that level, and a way to the rest
        const top = doc.players.find((p) => p.from_id === outlook(doc).find((t) => t.rank === 1)!.id)!;
        expect(await render('fit', `/pro/mbb/fit/${top.id}`)).toContain('?level=any">Show any level</a>');
        expect(await render('fit', '/pro/mbb/fit/500001')).toContain('id="pro-fit-eligibility"');
        expect(await render('search', '/pro/mbb/fit?q=indy')).toContain('href="/pro/mbb/fit/500068"');
    }, 60_000);

    test('unknown ids are not found; a missing file is unavailable, not an error', async () => {
        const status = async (page: keyof typeof PAGES, url: string) => { const r = await respond(page, url); return [r.status, r.headers.get('Location')]; };
        await PRO_BUCKET.put('pro/mbb/builder/index.json', JSON.stringify({ ...read<object>('index'), season: 2031 }));
        expect(await render('outlook', '/pro/mbb/builder')).toContain('id="pro-builder-unavailable"');
        expect(await render('search', '/pro/mbb/fit')).toContain('id="pro-fit-unavailable"');
        expect(await status('builder', '/pro/mbb/builder/9000')).toEqual([302, '/pro/mbb/builder']);
        expect(await status('fit', '/pro/mbb/fit/500000')).toEqual([302, '/pro/mbb/fit']);
    }, 60_000);
});
