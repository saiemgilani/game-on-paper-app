// ACC-2026-0483: the Transfer Portal totals page (/portal, behind 'cfb-portal-totals'). The rows here are hand-built to the
// table's shape, not captured: the source's rows are not ours to publish in a public repo. The counts are checked against
// the real table outside it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PortalRow } from '../src/utils/portalTotals';
import { withoutRoot } from './helpers/astroRoot';

const reads = vi.fn();
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (...a: unknown[]) => {
        const { decodeTable } = await import('../src/resources/sdv/response');
        const rows = await reads(...a);
        return decodeTable({ data: rows, count: rows.length, next: null }, 'portal_entries',
            a[6] as Parameters<typeof decodeTable>[2]).data;
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));

const { SDVRequestError } = await import('../src/resources/sdv/response');
const { easternDay } = await import('../src/resources/footballBestGames');
const { PORTAL_COLUMNS, retrievePortalRows } = await import('../src/resources/portalTotals');
const { preparePortalTotals } = await import('../src/routes/portalTotals');
const {
    portalChartDays, portalPosition, portalRunning, portalSeasonOn, portalTeamId, portalTeams, portalTotals, portalWindowText, sortPortalTeams,
} = await import('../src/utils/portalTotals');
const { default: PortalTotalsPage } = await import('../src/components/portal/PortalTotalsPage.astro');
const { default: Header } = await import('../src/components/Header.astro');
const { FLAGS } = await import('../src/utils/features');
const { GET: sitemap } = await import('../src/pages/sitemap.xml');

const row = (position: string, from: string | null, to: string | null, status = to ? 'committed' : 'entered', at: string | null = '2025-12-10T17:00:00Z'): PortalRow =>
    ({ position, from_school: from, to_school: to, status_norm: status, entered_at: at });
const GEORGIA = 61, OHIO_STATE = 194, HAWAII = 62;
const ROWS: PortalRow[] = [
    row('QB', 'Georgia', 'Ohio State'),
    row('QB', 'Georgia', null, 'entered', '2025-12-11T04:30:00Z'), // still December 10 in the East
    row('OG', 'Ohio State', 'Montana', 'committed', '2025-12-13T17:00:00Z'), // to FCS: a loss, nobody's gain
    row('WR', 'Montana', 'Hawaii'), // from FCS: a gain, nobody's loss
    row('WR', 'Georgia', null, 'withdrawn'),
    row('S', 'Georgia', 'Georgia'), // came back
    row('LB', 'Montana', 'Montana State'), // never touches FBS
    row('CB', 'Ohio State', null, 'entered', null),
];
const totals = (position: string | null = null) => portalTotals(ROWS, 2026, easternDay, position);

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { reads.mockReset(); vi.spyOn(console, 'error').mockImplementation(() => {}); });

function fakeAstro(path: string) {
    const cache: unknown[] = [];
    return { astro: { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: {} as any, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any, cache };
}
const DEC_24 = new Date('2026-12-24T05:30:00Z');
const render = async (path: string, rows: PortalRow[] | Error, locals: Record<string, unknown> = {}, now = DEC_24) => {
    reads.mockImplementation(async () => { if (rows instanceof Error) throw rows; return rows; });
    const { astro, cache } = fakeAstro(path);
    Object.assign(astro.locals, locals);
    const props = await preparePortalTotals(astro, now);
    const html = await container.renderToString(PortalTotalsPage, { props: props as any, request: new Request(astro.url), locals: { league: 'cfb', ...locals } as any });
    return { html, props, astro, cache };
};

describe('names, positions and seasons', () => {
    test("the source's spellings resolve to the site's teams; an FCS or unknown school to none", () => {
        expect(portalTeamId('Hawaii')).toBe(HAWAII);
        for (const s of ['FIU', 'Louisiana-Monroe', 'UConn', 'UMass', 'UTSA']) expect(portalTeamId(s), s).not.toBeNull();
        for (const s of ['Montana', '', null]) expect(portalTeamId(s)).toBeNull();
    });
    test('older position splits fold into the current ones', () => {
        expect(['PRO', 'OG', 'SDE', 'OLB', 'QB'].map(portalPosition)).toEqual(['QB', 'IOL', 'Edge', 'LB', 'QB']);
        expect(portalPosition(null)).toBe('Unknown');
        expect(['qb', 'DUAL', 'edge', 'Absent'].map(portalPosition)).toEqual(['QB', 'QB', 'Edge', 'Unknown']);
    });
    test('the page opens on the next fall from November, and a season is under way through January', () => {
        expect([portalSeasonOn('2026-10-31'), portalSeasonOn('2026-11-01'), portalSeasonOn('2027-01-04')]).toEqual([2026, 2027, 2027]);
        expect([portalRunning(2027, '2027-01-31'), portalRunning(2027, '2027-02-01'), portalRunning(2026, '2026-12-24')]).toEqual([true, false, false]);
    });
    test('the window line: before it opens nobody is called in the portal, then open, then closed', () => {
        expect(portalWindowText(2027, '2026-12-24')).toBe('The portal opens January 4 and closes January 13. Until then these are players who announced they are leaving.');
        expect(portalWindowText(2027, '2027-01-04')).toBe('The portal is open through January 13.');
        expect(portalWindowText(2027, '2027-01-14')).toBe('The portal closed January 13.');
        expect(portalWindowText(2026, '2026-12-24')).toBeNull();
    });
});

describe('the counts', () => {
    test('a commitment with no destination is a loss but neither an open entry nor an inferred gain', async () => {
        const rows = [row('QB', 'Utah', null, 'committed'), row('WR', 'Utah', 'Utah')];
        const totals = portalTotals(rows, 2026, easternDay);
        expect(totals.total).toEqual({ losses: 1, gains: 0, open: 0, net: -1 });
        expect([totals.unlisted, totals.withdrawn]).toEqual([1, 1]);
        expect(portalTotals(rows, 2026, easternDay, 'WR').unlisted).toBe(0);
        const summary = async (preview: boolean, entries: PortalRow[]) =>
            (await render('/portal?season=2026', entries, { preview })).html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect((await render('/portal?season=2026', rows, { preview: true })).html).toContain('data-flag="cfb-portal-unlisted"');
        expect(await summary(false, rows)).not.toContain('without a listed destination');
        expect(await summary(true, rows)).toContain('Of the departures, 1 has committed without a listed destination.');
        expect(await summary(true, [...rows, row('WR', 'Utah', null, 'committed')]))
            .toContain('Of the departures, 2 have committed without a listed destination.');
        expect(await summary(true, [row('QB', 'Utah', 'Hawaii')])).not.toContain('without a listed destination');
        expect(portalTotals([row('QB', 'Utah', 'Hawaii')], 2026, easternDay).unlisted).toBe(0);
        // nor an open entry, a withdrawal or a departure from outside the FBS
        expect(portalTotals([row('QB', 'Utah', null, 'entered'), row('QB', 'Utah', null, 'withdrawn'), row('QB', 'Montana', null, 'committed')], 2026, easternDay).unlisted).toBe(0);
    });
    test('a loss left an FBS team for good; a gain committed to one; FCS counts on the FBS side only', () => {
        const t = totals();
        expect(t.total).toEqual({ losses: 4, gains: 2, net: -2, open: 2 });
        expect([t.withdrawn, t.fromBelow, t.undated]).toEqual([2, 1, 1]);
        const team = (id: number) => t.teams.find((x) => x.id === id);
        expect(team(GEORGIA)).toMatchObject({ losses: 2, gains: 0, net: -2, open: 1 });
        expect(team(OHIO_STATE)).toMatchObject({ losses: 2, gains: 1, net: -1, open: 1 });
        expect(team(HAWAII)).toMatchObject({ losses: 0, gains: 1, net: 1, open: 0 });
        expect(t.teams).toHaveLength(portalTeams(2026).length); // every FBS team, zeros included
    });
    test('the teams, the positions and the headline are three sums of the same players', () => {
        const t = totals();
        for (const k of ['losses', 'gains', 'net', 'open'] as const) {
            expect(t.teams.reduce((n, x) => n + x[k], 0), k).toBe(t.total[k]);
            expect(t.positions.reduce((n, x) => n + x[k], 0), k).toBe(t.total[k]);
        }
        expect(t.days.reduce((n, d) => n + d.count, 0) + t.undated).toBe(t.total.losses);
        expect(t.positions.map((p) => p.position)).toEqual(['QB', 'WR', 'IOL', 'CB']);
    });
    test('a row that does not say is not guessed at: no status is not open, no origin is not from below', () => {
        const t = portalTotals([row('QB', 'Georgia', null, null as any), row('WR', null, 'Hawaii'), row('WR', ' ', 'Hawaii')], 2026, easternDay);
        expect([t.total, t.fromBelow]).toEqual([{ losses: 1, gains: 2, net: 1, open: 0 }, 0]);
    });
    test('each position reconciles to teams, days and individual team views', () => {
        const all = totals();
        for (const { position, ...counts } of all.positions) {
            const view = totals(position);
            expect(view.total).toEqual(counts);
            expect(view.days.reduce((sum, d) => sum + d.count, view.undated)).toBe(counts.losses);
            for (const team of view.teams.filter(t => t.gains || t.losses)) {
                const own = portalTotals(ROWS, 2026, easternDay, position, team.id);
                expect(team).toMatchObject(own.total);
            }
        }
    });
    test('days are Eastern, with the empty ones between', () => {
        expect(totals().days).toEqual([
            { day: '2025-12-10', count: 2 }, { day: '2025-12-11', count: 0 }, { day: '2025-12-12', count: 0 }, { day: '2025-12-13', count: 1 },
        ]);
    });
    test('a position narrows the teams, the days and the headline, not the position table', () => {
        const t = totals('QB');
        expect(t.total).toEqual({ losses: 2, gains: 1, net: -1, open: 1 });
        expect([t.withdrawn, t.fromBelow, t.undated]).toEqual([0, 0, 0]);
        expect(t.positions).toEqual(totals().positions);
    });
    test('the chart drops the far tails and says how many; a running season keeps its latest days', () => {
        const days = [{ day: '2025-09-01', count: 1 }, { day: '2025-12-01', count: 98 }, { day: '2026-05-01', count: 1 }];
        expect(portalChartDays(days, false)).toEqual({ days: [days[1]], before: 1, after: 1 });
        expect(portalChartDays(days, true)).toEqual({ days: days.slice(1), before: 1, after: 0 });
        expect(portalChartDays([], false)).toEqual({ days: [], before: 0, after: 0 });
        expect(portalChartDays(days.slice(0, 1), true).days).toHaveLength(1); // one player is never trimmed away
    });
    test('sorting breaks ties by name either way', () => {
        const teams = totals().teams;
        expect(sortPortalTeams(teams, 'net', false)[0].id).toBe(HAWAII);
        expect(sortPortalTeams(teams, 'net', true)[0].id).toBe(GEORGIA);
        const zeros = sortPortalTeams(teams, 'gains', true).filter((t) => t.gains === 0).map((t) => t.name);
        expect(zeros).toEqual([...zeros].sort((a, b) => a.localeCompare(b)));
    });
});

describe('the read and the route', () => {
    test('one source, one season, and no column that names or rates a player', async () => {
        reads.mockResolvedValue(ROWS);
        await retrievePortalRows(2026);
        const [src, table, q, , strict] = reads.mock.calls[0];
        expect([src.schema, table, strict]).toEqual(['cfb', 'portal_entries', true]);
        const validate = reads.mock.calls[0][6];
        expect(validate({ data: ROWS, count: ROWS.length + 1, next: null })).toBe(false);
        expect(validate({ data: ROWS, count: ROWS.length, next: 'cursor' })).toBe(false);
        expect(validate({ data: ROWS, count: ROWS.length })).toBe(false);
        expect(q).toMatchObject({ season: '2026', source: '247', in_latest: 'true', select: PORTAL_COLUMNS });
        expect(PORTAL_COLUMNS.split(',').sort()).toEqual(['entered_at', 'from_school', 'position', 'status_norm', 'to_school']);
    });
    test('an unexpected name invalidates the read without exposing it in markup or logs', async () => {
        const sentinel = { ...ROWS[0], player_name: 'Sentinel Player' };
        const { html, cache } = await render('/portal?season=2026', [sentinel]);
        expect(html).toContain('id="portal-unavailable"');
        expect(html).not.toContain('Sentinel Player');
        expect(cache).toContain(false);
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('Sentinel Player');
    });
    test('a partial, expanded or malformed projection fails the entire read', async () => {
        const { position: _position, ...partial } = ROWS[0];
        for (const entry of [null, partial, { ...ROWS[0], player_id: 1 }, { ...ROWS[0], status_norm: null },
            { ...ROWS[0], position: 'Player Name' }, { ...ROWS[0], to_school: 23 },
            ...['2026-02-30T17:00:00Z', '9999-01-01T00:00:00Z', 'yesterday'].map(entered_at => ({ ...ROWS[0], entered_at }))]) {
            reads.mockResolvedValue([ROWS[0], entry]);
            await expect(retrievePortalRows(2026)).rejects.toThrow('invalid rows');
        }
        reads.mockResolvedValue([{ ...ROWS[0], entered_at: '2025-04-21T22:33:00Z' }]);
        expect(await retrievePortalRows(2024)).toHaveLength(1);
    });
    test('only approved position labels reach public markup and a lowercase QB filter keeps its scope', async () => {
        const unexpected = { ...ROWS[0], position: 'Sentinel' };
        const { html, props } = await render('/portal?season=2026', [unexpected]);
        expect(html).not.toContain('Sentinel');
        expect(html).toContain('data-position="Unknown"');
        expect(props.totals?.total.losses).toBe(1);
        const qb = await render('/portal?season=2026&pos=qb', ROWS);
        expect(qb.props.position).toBe('QB');
        expect(qb.props.totals).toEqual(totals('QB'));
        const failure = await render('/portal?season=2026&pos=QB', new Error('Sentinel'));
        expect(failure.html).not.toContain('Sentinel');
        expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('Sentinel');
    });
    test('a read cut at the limit is an error, not a smaller total', async () => {
        reads.mockResolvedValue(Array(20_000).fill(ROWS[0]));
        await expect(retrievePortalRows(2026)).rejects.toThrow('invalid rows');
    });
    test('the current season by default, a year before 2024 and other junk ignored', async () => {
        reads.mockResolvedValue(ROWS);
        const at = async (q: string) => preparePortalTotals(fakeAstro('/portal' + q).astro, DEC_24);
        expect(await at('')).toMatchObject({ season: 2027, seasons: [2027, 2026, 2025, 2024], position: null, sort: 'losses', ascending: false });
        expect(await at('?season=2023&pos=XX&sort=name&dir=up')).toMatchObject({ season: 2027, position: null, sort: 'losses', ascending: false });
        expect(await at('?season=2025&pos=Edge&sort=net&dir=asc')).toMatchObject({ season: 2025, position: 'Edge', sort: 'net', ascending: true });
    });
    test('no entries yet: the last season, unless this one was asked for; an empty page is not cached', async () => {
        reads.mockImplementation(async (_s: unknown, _t: unknown, q: { season: string }) => (q.season === '2026' ? ROWS : []));
        const a = fakeAstro('/portal');
        expect((await preparePortalTotals(a.astro, DEC_24)).season).toBe(2026);
        expect(a.cache).toContainEqual(expect.objectContaining({ maxAge: 60, swr: 0 }));
        const view = fakeAstro('/preview/portal?pos=QB');
        const props = await preparePortalTotals(view.astro, DEC_24);
        const page = await container.renderToString(PortalTotalsPage, { props: { ...props }, request: new Request(view.astro.url), locals: view.astro.locals });
        expect(page).toContain('No entries yet for 2027.');
        expect(page).toContain('href="/preview/portal?season=2026&amp;pos=QB"');
        expect(page).toContain('href="/preview/portal?pos=QB&amp;sort=net#portal-teams"');
        const past = fakeAstro('/portal?season=2026');
        await preparePortalTotals(past.astro, DEC_24);
        expect(past.cache).toContainEqual(expect.objectContaining({ maxAge: 3600 }));
        const b = fakeAstro('/portal?season=2027');
        expect((await preparePortalTotals(b.astro, DEC_24)).season).toBe(2027);
        expect(b.cache).not.toContainEqual(expect.objectContaining({ maxAge: 3600 }));
    });
    test('the day before the page turns, the cached copy ends by midnight Eastern', async () => {
        reads.mockResolvedValue(ROWS);
        const held = async (q: string, now: string) => {
            const a = fakeAstro('/portal' + q);
            await preparePortalTotals(a.astro, new Date(now));
            const { maxAge, swr } = a.cache.at(-1) as { maxAge: number; swr: number };
            return [maxAge, swr];
        };
        expect(await held('', '2026-12-24T17:00:00Z')).toEqual([3600, 21600]);
        for (const day of ['2027-01-03', '2027-01-13', '2027-01-31']) expect(await held('', `${day}T17:00:00Z`), day).toEqual([3600, 0]);
        expect(await held('', '2027-01-04T04:50:00Z')).toEqual([600, 0]); // 11:50 PM on the 3rd
        expect(await held('', '2027-01-04T05:00:00Z')).toEqual([3600, 21600]);
        expect(await held('?season=2026', '2027-01-03T17:00:00Z')).toEqual([3600, 21600]);
        // November 1 opens the next season, in the Season menu of every view too
        expect(await held('', '2026-11-01T03:59:00Z')).toEqual([60, 0]);
        expect(await held('?season=2026', '2026-10-31T17:00:00Z')).toEqual([3600, 0]);
    });
    test("a refused read is logged by its status, never by the API's own text", async () => {
        await render('/portal', new SDVRequestError(500, 'cfb/portal_entries', 'Sentinel Player'));
        const logged = vi.mocked(console.error).mock.calls.flat().join(' ');
        expect(logged).toContain('HTTP 500');
        expect(logged).not.toContain('Sentinel');
    });
    test('/portal is public; flag off, it is the site 404 and reads nothing', async () => {
        const { default: Page } = await import('../src/pages/portal.astro');
        const open = (locals: Record<string, unknown>) => container.renderToResponse(Page, { request: new Request('https://gameonpaper.com/portal'), locals: { league: 'cfb', ...locals } as any });
        // the container has no /404 page to rewrite to
        await expect(open({ flagOverrides: { 'cfb-portal-totals': false } })).rejects.toThrow('/404');
        expect(reads).not.toHaveBeenCalled();
        reads.mockResolvedValue(ROWS);
        expect(await (await open({})).text()).toContain('data-flag="cfb-portal-totals"');
    });
    test('an outage is a 503 that says so, with the controls still there', async () => {
        const { html, astro, props, cache } = await render('/portal', new Error('down'));
        expect(cache).toEqual([false]);
        expect(astro.response.headers.get('Cache-Control')).toBe('no-store');
        expect([props.totals, astro.response.status, astro.response.headers.get('Retry-After')]).toEqual([null, 503, '60']);
        expect(html).toContain('id="portal-unavailable"');
        expect(html).toContain('id="portal-season"');
        expect(html).not.toContain('portal-team-table');
    });
});

/** One team's Net cell: [shade class, text]. */
const netCell = (html: string, id: number) => {
    const tr = html.match(new RegExp(`<tr data-team="${id}"[\\s\\S]*?</tr>`))![0];
    const cells = [...tr.matchAll(/<td class="text-center numeral ?([^"]*)">([^<]*)<\/td>/g)];
    return [cells[2][1].trim(), cells[2][2].trim()];
};
/** The active column's header link. */
const sortLink = (html: string) => html.match(/aria-sort="descending"[^>]*>\s*<a[^>]*href="([^"]*)"/)![1].replace(/&#38;|&amp;/g, '&');

// 'cfb-portal-team': one team's own losses and gains by position
describe('one team', () => {
    const only = (id: number, position: string | null = null) => portalTotals(ROWS, 2026, easternDay, position, id);
    test('counts its own side of each move, and the teams add up to the whole', () => {
        const georgia = only(GEORGIA), osu = only(OHIO_STATE);
        expect(georgia.total).toEqual({ losses: 2, gains: 0, net: -2, open: 1 });
        expect(georgia.withdrawn).toBe(2);
        expect(georgia.positions.map((p) => [p.position, p.losses, p.gains])).toEqual([['QB', 2, 0]]);
        // the quarterback it took from Georgia is its gain, not a loss, and not from outside FBS
        expect(osu.positions.map((p) => [p.position, p.losses, p.gains, p.open])).toEqual([['QB', 0, 1, 0], ['IOL', 1, 0, 0], ['CB', 1, 0, 1]]);
        expect([osu.fromBelow, only(HAWAII).fromBelow]).toEqual([0, 1]);
        const all = totals(), teams = portalTeams(2026).map((t) => only(t.team_id));
        for (const key of ['losses', 'gains', 'net', 'open'] as const) expect(teams.reduce((n, t) => n + t.total[key], 0)).toBe(all.total[key]);
        expect(teams.reduce((n, t) => n + t.withdrawn, 0)).toBe(all.withdrawn);
    });
    const text = (html: string) => withoutRoot(html).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ');
    test('the page names the team, its positions and its row, and the other controls keep the pick', async () => {
        const { html, props } = await render(`/portal?season=2026&team=${GEORGIA}&pos=WR`, ROWS, { preview: true });
        expect(props.team).toMatchObject({ id: GEORGIA, name: 'Georgia' });
        expect(text(html)).toContain('georgia lost 2 players and added no one, all positions counted. 1 of the losses has no new team yet. Another 2 withdrew and stayed.');
        expect(text(html)).toContain('By Position: georgia');
        expect([...html.matchAll(/data-position="([^"]+)"/g)].map((m) => m[1])).toEqual(['QB']);
        expect(html).toMatch(new RegExp(`<tr data-team="${GEORGIA}" class="table-active"`));
        expect(html.match(/<tr data-team=/g)).toHaveLength(portalTeams(2026).length);
        expect(sortLink(html)).toContain(`team=${GEORGIA}`);
        const running = await render(`/portal?season=2027&team=${GEORGIA}`, ROWS, { preview: true });
        expect(text(running.html)).toContain('georgia has lost 2 players and added no one.');
        const filtered = await render(`/portal?season=2026&team=${GEORGIA}&pos=LS`, ROWS, { preview: true });
        expect(text(filtered.html)).toContain('No LS players for 2026.');
        expect(text(filtered.html)).toContain('georgia lost 2 players and added no one, all positions counted.');
        expect(filtered.html).not.toContain('id="portal-team-table"');
        expect(filtered.html).toContain('data-position="QB"');
        expect(html).toContain('tabindex="0" role="region" aria-label="Portal totals by team"');
    });
    test('an outage on the fallback keeps automatic season selection and every indexed team choice', async () => {
        reads.mockResolvedValueOnce([]);
        const { html, astro } = await render('/preview/portal?team=48&pos=QB', new Error('down'), { preview: true });
        expect(astro.response.status).toBe(503);
        expect(html).toContain('value="?team=48&amp;pos=QB" selected');
        expect(html).toContain('href="/preview/portal?season=2026&amp;team=48&amp;pos=QB"');
        const picker = html.split('id="portal-team"')[1].split('</select>')[0];
        const ids = [...picker.matchAll(/value="\?team=(\d+)&amp;pos=QB"/g)].map(m => Number(m[1]));
        expect(ids.sort()).toEqual(portalTeams(2026).map(t => t.team_id).sort());
    });
    test('an empty source keeps the team link without claiming the team has no moves', async () => {
        const { html } = await render('/portal?season=2027&team=48&pos=QB', [], { preview: true });
        expect(html).toContain('href="/year/2026/team/48">View Delaware</a>');
        expect(html).not.toContain('id="portal-team-summary"');
    });
    test('undated departures are accounted for even without a chart', async () => {
        const { html } = await render('/portal?season=2026&pos=CB', ROWS);
        expect(html).toContain('1 player without an entry date');
        expect(html).not.toContain('id="portal-days"');
    });
    test('the indexed team remains selected across an outage without reporting zero activity', async () => {
        const { html, astro } = await render(`/portal?season=2026&team=${GEORGIA}&pos=LS`, new Error('down'), { preview: true });
        expect(astro.response.status).toBe(503);
        expect(html).toContain(`value="?season=2026&amp;team=${GEORGIA}&amp;pos=LS" selected`);
        expect(html).toContain(`value="?season=2026&amp;team=${GEORGIA}&amp;pos=QB"`);
        expect(html).toContain('id="portal-team"');
        expect(html).not.toContain('id="portal-team-summary"');
        expect((await render('/portal?season=2026&team=149', new Error('down'), { preview: true })).html).not.toContain('team=149');
        expect((await render(`/portal?season=2026&team=${GEORGIA}`, new Error('down'))).html).not.toContain('id="portal-team"');
    });
    test('a season switch retains only a team indexed for that portal season', async () => {
        // Delaware joined FBS in 2025. In 2027 the latest 2026 membership list still applies.
        for (const entries of [ROWS, new Error('down')]) {
            const { html } = await render('/preview/portal?season=2026&team=48&pos=QB&admin_view=preview', entries, { preview: true });
            expect(html).toContain('value="?season=2024&amp;pos=QB"');
            expect(html).not.toContain('?season=2024&amp;team=48');
            expect(html).toContain('value="?season=2025&amp;team=48&amp;pos=QB"');
            expect(html).toContain('value="?season=2027&amp;team=48&amp;pos=QB"');
            expect(html).toContain('href="/preview/year/2026/team/48?admin_view=preview"');
        }
    });
    test('a team it does not know shows every team, and with the flag off the page has no picker and ignores ?team=', async () => {
        expect((await render('/portal?season=2026&team=149', ROWS, { preview: true })).props.team).toBeNull();
        const off = await render(`/portal?season=2026&team=${GEORGIA}`, ROWS), plain = await render('/portal?season=2026', ROWS);
        expect(off.props.team).toBeNull();
        expect(off.html).not.toContain('cfb-portal-team');
        const same = (h: string) => h.replace(/uid="[^"]*"/g, '');
        expect(same(off.html)).toBe(same(plain.html));
        expect((await render(`/portal?season=2026&team=${GEORGIA}`, new Error('down'), { preview: true })).props).toMatchObject({ totals: null, team: null });
    });
});

describe('the page', () => {
    test('a past season: summary, both tables, sort links that keep the view', async () => {
        const { html } = await render('/portal?season=2026&sort=net', ROWS);
        const text = withoutRoot(html).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(text).toContain('4 players left FBS teams, and 2 of them have no new team yet.');
        expect(text).toContain('FBS teams have added 2 players , 1 of them from outside this FBS list. Another 2 withdrew.');
        expect(text).toContain('Not shown: 1 player without a date.');
        expect(html.match(/<tr data-team=/g)).toHaveLength(portalTeams(2026).length);
        expect(netCell(html, 62)[1]).toBe('+1');
        expect(sortLink(html)).toBe('/portal?season=2026&sort=net&dir=asc#portal-teams');
        expect(text).not.toMatch(/\b(NaN|undefined|null|Infinity)\b/);
        expect(html).not.toContain('Sentinel');
        // another provider's counts: the page never describes them to search engines as a Game on Paper dataset
        expect(html).toContain('"BreadcrumbList"');
        expect(html).not.toContain('"Dataset"');
    });
    test('a past season is its own page to a search engine, a position or a sort is not', async () => {
        const canonical = async (path: string) => (await render(path, ROWS)).html.match(/<link rel="canonical" href="([^"]+)"/)![1];
        expect(await canonical('/portal?season=2026&pos=QB&sort=net&dir=asc')).toBe('https://gameonpaper.com/portal?season=2026');
        expect(await canonical('/portal?season=2027&pos=QB')).toBe('https://gameonpaper.com/portal');
        expect(await canonical('/portal')).toBe('https://gameonpaper.com/portal');
    });
    test('no page names or links the portal provider (owner 2026-12-30)', async () => {
        const { default: Cfb } = await import('../src/pages/data-sources.astro');
        const sources = await (await container.renderToResponse(Cfb as any, {
            request: new Request('https://gameonpaper.com/data-sources'), locals: { flagOverrides: { 'data-status': false } } as any,
        })).text();
        expect(sources).toContain('collegefootballdata.com');
        const portal = (await render('/portal?season=2026', ROWS)).html;
        expect(portal).not.toMatch(/Source:/);
        for (const html of [sources, portal]) expect(html).not.toMatch(/247 ?-?sports/i);
        // every page and component, the Pro ones included: the name isn't in the source at all
        const root = join(import.meta.dirname, '../src');
        const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((f) => /\.(astro|svelte|tsx?|jsx?|md|mdx|json)$/.test(f));
        expect(files.length).toBeGreaterThan(500);
        expect(files.filter((f) => /247 ?-?sports/i.test(readFileSync(join(root, f), 'utf8')))).toEqual([]);
    });
    test("a sort link keeps an admin's overrides and stays on the page", async () => {
        const { html } = await render('/portal?season=2026&sort=net&flags=pro:off', ROWS);
        const to = new URL(sortLink(html), 'https://gameonpaper.com');
        expect([to.pathname, to.searchParams.get('flags'), to.searchParams.get('dir'), to.hash]).toEqual(['/portal', 'pro:off', 'asc', '#portal-teams']);
    });
    test('a finished season never says yet for what cannot change', async () => {
        const text = async (path: string, rows: PortalRow[]) => withoutRoot((await render(path, rows)).html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        expect(await text('/portal?season=2026&pos=LS', ROWS)).toContain('No LS players for 2026.');
        expect(await text('/portal?season=2027&pos=LS', ROWS)).toContain('No LS players yet for 2027.');
        expect(await text('/portal?season=2026&pos=WR', [row('WR', 'Utah', null, 'withdrawn')])).toContain('No WR players for 2026. 1 withdrew.');
        expect(await text('/portal?season=2026', [row('WR', 'Utah', null)])).toContain('FBS teams have added no one. ');
    });
    test('the summary reads as a sentence when every player is open, or only one was added', async () => {
        const text = async (rows: PortalRow[]) => withoutRoot((await render('/portal?season=2027', rows)).html).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const leaving = [row('WR', 'Utah', null), row('QB', 'Utah', null)];
        expect(await text(leaving)).toContain('2 players are leaving FBS teams, and none of them has a new team yet. FBS teams have added no one yet.');
        expect(await text([...leaving, row('TE', 'Montana', 'Utah')])).toContain('FBS teams have added 1 player from outside this FBS list.');
        expect(await text([row('WR', 'Utah', null)])).toContain('1 player is leaving FBS teams. FBS');
        expect(await text([row('WR', 'Utah', 'Hawaii'), row('QB', 'Utah', 'Hawaii')])).toContain('2 players are leaving FBS teams. FBS');
    });
    test('the current season reads as under way, and Net has no color while it is only losses', async () => {
        const { html } = await render('/portal', ROWS);
        expect(html).toContain('are leaving FBS teams');
        expect(html).toContain('announced they are leaving');
        expect(html.match(/<table[^>]*id="portal-team-table"[\s\S]*<\/table>/)![0]).not.toContain('hulk-bg');
    });
    test('a season with real gains shades Net, the best team greenest', async () => {
        const many = portalTeams(2026).map((t) => row('WR', 'Montana', t.name));
        const { html } = await render('/portal?season=2026&sort=net', [...many, ...ROWS]);
        expect(netCell(html, 62)).toEqual(['hulk-bg-level-9', '+2']);
        const nets = (page: string) => [...page.matchAll(/<td class="text-center numeral ([^"]*)">([^<]*)<\/td>/g)];
        expect(nets(html).filter((m) => m[1].includes('hulk') && m[2] === '0')).toEqual([]);
        // a position with a handful of players stays plain, whatever the other positions hold
        const qb = (await render('/portal?season=2026&pos=QB&sort=net', [...many, ...ROWS])).html;
        expect(qb.match(/<table[^>]*id="portal-team-table"[\s\S]*?<\/table>/)![0]).not.toContain('hulk-bg');
    });
    test('Net is never green below zero nor purple above it, even with most teams below it', async () => {
        const teams = portalTeams(2026);
        const rows = teams.flatMap((t, i) => (i < 30 ? Array.from({ length: 5 }, () => row('WR', 'Montana', t.name)) : i < 50 ? [] : [row('WR', t.name, null)]));
        const { html } = await render('/portal?season=2026&sort=net', rows);
        const cells = teams.map((t) => netCell(html, t.team_id));
        expect(new Set(cells.map((c) => c[1]))).toEqual(new Set(['+5', '0', '-1']));
        const green = (c: string) => /level-[6-9]/.test(c);
        const purple = (c: string) => /level-[0-3]/.test(c);
        expect(cells.filter(([c, n]) => (green(c) && !n.startsWith('+')) || (purple(c) && !n.startsWith('-')))).toEqual([]);
        expect(cells.filter(([c, n]) => n === '+5' && !green(c))).toEqual([]);
    });
    test('the paid board is a card with links and no player, and only where Pro is on', async () => {
        const on = (await render('/portal?season=2026', ROWS, { flagOverrides: { pro: true } })).html;
        expect(on).toContain('id="portal-board-teaser"');
        expect(on).toContain('href="/pro/portal"');
        expect((await render('/portal?season=2026', ROWS, { flagOverrides: { pro: false } })).html).not.toContain('portal-board-teaser');
    });
    test('public: in the college menu and the sitemap, and in neither with the flag off', async () => {
        expect(FLAGS['cfb-portal-totals']).toBe('on');
        const nav = async (locals: Record<string, unknown>) => container.renderToString(Header, { locals: locals as any });
        expect(await nav({ league: 'cfb' })).toContain('id="nav-portal"');
        expect(await nav({ league: 'cfb', flagOverrides: { 'cfb-portal-totals': false } })).not.toContain('nav-portal');
        expect(await nav({ league: 'nfl' })).not.toContain('nav-portal');
        const listed = async () => (await ((sitemap as any)({} as any) as Response).text()).match(/<loc>[^<]*\/portal<\/loc>/g);
        expect(await listed()).toEqual(['<loc>https://gameonpaper.com/portal</loc>']);
        const flags = FLAGS as Record<string, string>;
        flags['cfb-portal-totals'] = 'preview';
        try { expect(await listed()).toBeNull(); } finally { flags['cfb-portal-totals'] = 'on'; }
    });
});

describe('once Plus opened', () => {
    const many = [...ROWS, ...['Alabama', 'Texas', 'Michigan', 'Oregon', 'Clemson', 'Auburn'].map((s) => row('WR', s, null))];
    test('a reader without it gets the season totals and five teams, whatever the address asks for', async () => {
        const whole = await render('/portal?season=2026', many);
        const free = await render('/portal?season=2026&pos=QB&sort=gains&team=61', many, { flagOverrides: { 'gop-plus': true, 'cfb-portal-team': true } });
        expect(whole.props.totals!.teams.length).toBeGreaterThan(5);
        expect(free.props.totals!.total).toEqual(whole.props.totals!.total);
        expect(free.props.totals).toMatchObject({ positions: [], days: [] });
        expect(free.props.totals!.teams).toEqual(sortPortalTeams(whole.props.totals!.teams, 'losses', false).slice(0, 5));
        expect(free.props.position).toBe(whole.props.position);
        expect(free.props.team).toBeNull();
        expect(free.html).toContain('id="portal-plus"');
        expect(free.html).not.toContain('id="portal-position-table"');
        expect(free.html).not.toContain('id="portal-position"');
        expect(free.html.split('id="portal-team-table"')[1].split('</table>')[0].match(/data-team=|<tr/g)!.length).toBeLessThanOrEqual(12);
    });
    test('until then the public page has no card and every team', async () => {
        const { html, props } = await render('/portal?season=2026', many);
        expect(html).not.toMatch(/portal-plus|plus-gated/);
        expect(props.locked).toBeFalsy();
    });
});
