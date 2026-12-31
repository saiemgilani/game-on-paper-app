// The season stats boards once Plus sells (owner 2026-12-31): this season whole with the main columns, a past season's first 25 rows, and
// the rest Plus's. Real rows: 2025 cfb.team_summaries (leaderboards-v2-2025.json.gz, 136 teams) and 2024 passing (131 ranked passers).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { loadRenderers } from 'astro:container';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { METRIC_YEAR, playerMetricsFor, teamBoardColumns } from '../src/utils/constants';
import { isPlusPlayerPath, PLAYER_MAIN_COLUMNS, plusFreeView, TEAM_MAIN_COLUMNS } from '../src/utils/plus';
import { renderLocals } from './helpers/renderLocals';
import { PLUS_OPEN } from './helpers/plusLock';

const teams = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/leaderboards-v2-2025.json.gz', import.meta.url))).toString()).cfb.team_summaries;
const passers = JSON.parse(readFileSync(new URL('./fixtures/neighbors-ranked-rows.json', import.meta.url), 'utf8')).cfb_passing_2024;
vi.mock('astro:env/server', () => ({ getSecret: () => undefined }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => teams, retrievePlayerSummaries: async () => passers, retrieveLeagueAverages: async () => [], retrieveSeasonConferences: async () => [],
    retrievePercentiles: async () => [], sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const { default: TeamPage } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
const { default: PlayerPage } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
const { preparePlayerCategory, prepareTeamCategory } = await import('../src/routes/leaderboards');

const PLUS = { ...PLUS_OPEN, plus: { email: 'fan@example.com', tier: 'plus' } };
async function board(kind: 'teams' | 'players', category: string, season: number, viewer: object, query = '') {
    const path = `/year/${season}/${kind}/${category}`, locals = renderLocals({ league: 'cfb', ...viewer } as any) as any;
    const prep = (kind === 'teams' ? prepareTeamCategory : preparePlayerCategory)({ params: { year: String(season), category }, url: new URL(`https://gameonpaper.com${path}${query}`), locals } as any, 'cfb') as any;
    const html = await container.renderToString((kind === 'teams' ? TeamPage : PlayerPage) as any, { props: { season, category, metric: prep.metric } as any, request: new Request(`https://gameonpaper.com${path}${query}`), locals });
    const doc = new JSDOM(html).window.document;
    const table = [...doc.querySelectorAll('table')].find((t) => t.querySelectorAll('tbody tr').length > 10)!;
    const rows = [...table.querySelectorAll('tbody tr')].filter((r) => r.querySelector('a[href]') && !r.querySelector('[data-sizer]'));
    return { html, doc, rows, heads: [...table.querySelectorAll('thead th')].map((h) => h.textContent!.replace(/\s+/g, ' ').trim()), card: doc.querySelector('#plus-teaser')?.textContent?.replace(/\s+/g, ' ').trim() ?? null };
}
const titles = (columns: Record<string, unknown>, keep: (k: string) => boolean) => Object.entries(columns).filter(([k]) => keep(k)).map(([, v]) => (typeof v === 'string' ? v : (v as { title: string }).title));

describe.each([['teams', 'offensive'], ['teams', 'defensive'], ['players', 'passing']] as const)('%s/%s', (kind, category) => {
    const main = (kind === 'teams' ? TEAM_MAIN_COLUMNS : PLAYER_MAIN_COLUMNS)[category];
    const every = kind === 'teams' ? teamBoardColumns(category, 'cfb')! : playerMetricsFor(category);
    const extra = titles(every as any, (k) => !main.includes(k)).filter((t) => !titles(every as any, (k) => main.includes(k)).includes(t));
    test('this season: every row and the main columns; the rest is on the card', async () => {
        const free = await board(kind, category, METRIC_YEAR, PLUS_OPEN), whole = await board(kind, category, METRIC_YEAR, PLUS);
        expect(whole.card).toBeNull();
        expect(free.rows).toHaveLength(whole.rows.length);
        for (const t of extra) { expect(free.heads, t).not.toContain(t); expect(whole.heads.join('|'), t).toContain(t); }
        for (const t of titles(every as any, (k) => main.includes(k))) expect(free.heads.join('|')).toContain(t);
        expect(free.card).toMatch(/every column.* and every past season in full/);
    });
    test('a past season: the first 25 rows, in the same order, and nothing of a later row in the page', async () => {
        const free = await board(kind, category, 2024, PLUS_OPEN, `?sort=${main[0]}`), whole = await board(kind, category, 2024, PLUS, `?sort=${main[0]}`);
        const name = (r: Element) => r.querySelector('a[href]')!.getAttribute('href')!;
        expect(free.rows.map(name)).toEqual(whole.rows.slice(0, 25).map(name));
        expect(whole.rows.length).toBeGreaterThan(100);
        for (const r of whole.rows.slice(30)) expect(free.html.includes(`${name(r)}"`), name(r)).toBe(false);
        expect(free.card).toMatch(new RegExp(`every ranked (team|player) of 2024 and every column with`));
        expect(free.html).not.toMatch(/All FBS|value="tier:p4"/);
    });
    test('a sort by a Plus column is the free one', async () => {
        const locked = Object.keys(every).find((k) => !main.includes(k))!;
        const asked = await board(kind, category, METRIC_YEAR, PLUS_OPEN, `?sort=${locked}`), plain = await board(kind, category, METRIC_YEAR, PLUS_OPEN, `?sort=${main[0]}`);
        expect(asked.rows.map((r) => r.textContent)).toEqual(plain.rows.map((r) => r.textContent));
        expect(asked.html).not.toContain(`value="${locked}"`);
    });
    test('before Plus sells, the board is as it was', async () => {
        const now = await board(kind, category, 2024, {});
        expect(now.card).toBeNull();
        for (const t of extra) expect(now.heads.join('|'), t).toContain(t);
        expect(now.rows.length).toBeGreaterThan(100);
    });
});

test('a net board holds back only its past seasons', async () => {
    expect((await board('teams', 'differential', METRIC_YEAR, PLUS_OPEN)).card).toMatch(/^See every past season in full with/);
    expect((await board('teams', 'differential', 2024, PLUS_OPEN)).card).toMatch(/^See every ranked team of 2024 with/);
});

test('the middleware reads the entitlement on these boards, and opens a past season without what narrows it', () => {
    const q = (s: string) => new URLSearchParams(s);
    for (const p of ['/year/2024/teams/offensive', '/nfl/year/2024/players/receiving', '/year/2024/teams', '/year/2024/players/']) {
        expect(isPlusPlayerPath(p, (f) => f === 'gop-plus'), p).toBe(true);
        for (const s of ['conference=sec', 'tier=p4', 'class=fr', 'week=3', 'qualified=all']) expect(plusFreeView(p, q(`${s}&sort=x`)), s).toBe(p);
        expect(plusFreeView(p, q('sort=x'))).toBeNull();
        expect(plusFreeView(p.replace('2024', String(METRIC_YEAR)), q('conference=sec'))).toBeNull();
    }
    for (const p of ['/year/2024/teams/special-teams', '/year/2024/teams/luck', '/year/2024/players/usage', '/year/2024/team/61']) expect(isPlusPlayerPath(p, (f) => f === 'gop-plus'), p).toBe(false);
});
