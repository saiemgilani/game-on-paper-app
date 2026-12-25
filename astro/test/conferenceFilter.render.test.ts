import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

// ACC-2026-0092: the CFB season leaderboards' conference and Power / Group filter, rendered from
// real producer rows (fixtures/README.md, cfb-conference-boards): each 2010/2023/2024 team's
// best-ranked passer, and the 2023 and 2024 team_summaries differential columns for every FBS team.
// The player read is mocked to filter the fixture by equality on each extra column, as the Data
// API does (`conference=Pac-12`, `fbs_class=G6`), so the page's own reads decide what it shows.
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const fx = gz('cfb-conference-boards');
const conf = gz('cfb-team-conferences');

const reads: Array<Record<string, string> | undefined> = [];
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => {
    const { conferenceOptions } = await import('../src/utils/conferenceFilter');
    return {
        ...(await orig<typeof import('../src/resources/sdv')>()),
        retrieveTeamSummaries: async ({ season }: { season: number }) => fx.team_summaries[String(season)] ?? [],
        retrievePlayerSummaries: async (season: number, _c: string, _t: unknown, sortBy: string, ascending: boolean, limit: number, _l: number, _lg: string, _pin: unknown, filters?: Record<string, string>) => {
            reads.push(filters);
            const rows = fx.passing.filter((p: any) => p.season === season && Object.entries(filters ?? {}).every(([k, v]) => String(p[k]) === v));
            const n = (p: any) => (p[sortBy] == null ? Infinity : p[sortBy]);
            return rows.toSorted((a: any, b: any) => (ascending ? n(a) - n(b) : n(b) - n(a))).slice(0, limit);
        },
        retrieveSeasonConferences: async (season: number) => conferenceOptions(conf.rows.filter((r: any[]) => r[0] === season).map((r: any[]) => ({ team_id: r[1], conference: r[3] }))),
        retrievePercentiles: async () => [],
        sdvIngestStamp: async () => undefined,
    };
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
beforeEach(() => { reads.length = 0; });

async function players(season: number, query = '', locals: any = { league: 'cfb' } /* the public viewer: the flag is 'on' */) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    const prefix = locals.league === 'nfl' ? '/nfl' : '';
    return container.renderToString(Page, {
        props: { season, category: 'passing', metric: 'EPAplay' },
        request: new Request(`https://gameonpaper.com${prefix}/year/${season}/players/passing${query}`),
        locals,
    });
}
async function teams(season: number, query = '', locals: any = { league: 'cfb' } /* the public viewer: the flag is 'on' */) {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category: 'differential', metric: 'net_adj_epa' },
        request: new Request(`https://gameonpaper.com/year/${season}/teams/differential${query}`),
        locals,
    });
}
const passers = (html: string) => [...html.matchAll(/<strong>([^<]+)<\/strong><\/a><\/td>/g)].map((m) => m[1]).sort();
const teamIds = (html: string, season: number) => [...html.matchAll(new RegExp(`href="/year/${season}/team/(\\d+)"`, 'g'))].map((m) => Number(m[1]));

describe('player leaderboard, filter on', () => {
    test('2024 Power 4: an SEC passer, Notre Dame, and UCLA by its new Big Ten; never the Pac-12 pair', async () => {
        const html = await players(2024, '?tier=p4');
        expect(passers(html)).toEqual(['Dillon Gabriel', 'Ethan Garbers', 'Riley Leonard', 'Will Rogers', 'carson beck']) // cleanField lowercases Georgia's rows (MEME_LIST);
        expect(reads).toEqual([{ fbs_class: 'P4' }]);
    }, 60_000);
    test('2024 Group of 6: Boise State and the two-team Pac-12', async () => {
        const html = await players(2024, '?tier=g6');
        expect(passers(html)).toEqual(['Gevani McCoy', 'John Mateer', 'Maddux Madsen']);
    }, 60_000);
    test('2023 Power 5 counts the Pac-12: Washington State is in, Liberty is not', async () => {
        const html = await players(2023, '?tier=p5');
        expect(passers(html)).toEqual(['Bo Nix', 'Cam Ward', 'Michael Penix Jr.', 'Sam Hartman', 'carson beck']);
        expect(html).toContain('>Power 5</option>');
        expect(html).toContain('>Group of 5</option>');
    }, 60_000);
    test('a conference is that season\'s: 2024 Pac-12 is Washington State and Oregon State only', async () => {
        const html = await players(2024, '?conference=pac-12');
        expect(passers(html)).toEqual(['Gevani McCoy', 'John Mateer']);
        expect(reads).toEqual([{ conference: 'Pac-12' }]);
        expect(html).toMatch(/<option value="conference:pac-12" selected[^>]*>Pac-12<\/option>/);
        // visible, not hover-only: a phone has no tooltip, and the column keeps the all-FBS rank (gaps when filtered)
        expect(html).toContain('<abbr title="Rank among all FBS players, kept when the board is filtered">FBS Rk</abbr>');
    }, 60_000);
    test('2010 Group of 5 reads the Big East beside fbs_class G5; Power 5 reads conference by conference, Notre Dame by id', async () => {
        expect(passers(await players(2010, '?tier=g5'))).toEqual(['Geno Smith', 'Kellen Moore']);
        expect(reads).toEqual([{ fbs_class: 'G5' }, { conference: 'Big East' }]);
        reads.length = 0;
        expect(passers(await players(2010, '?tier=p4'))).toEqual(['Cameron Newton', 'Dayne Crist']);
        expect(reads).not.toContainEqual({ fbs_class: 'P5' });
        expect(reads).toContainEqual({ team_id: '87' });
    }, 60_000);
    test('an empty filter says so', async () => {
        const html = await players(2024, '?conference=sun-belt');
        expect(passers(html)).toEqual([]);
        expect(html).toContain('No qualifying players in Sun Belt.');
    }, 60_000);
    test('an unknown conference is ignored: the national board, with the selects at All', async () => {
        const html = await players(2024, '?conference=big-east');
        expect(passers(html)).toHaveLength(8);
        expect(html).toMatch(/<option value="" selected[^>]*>All FBS<\/option>/);
        expect(html).not.toContain('FBS rank');
    }, 60_000);
    // design review 2026-12-01 §16: the Conference and Power / Group selects could contradict each other
    test('one filter select: All FBS, the Power / Group pair, then each conference, one option selected', async () => {
        for (const [query, picked] of [['?tier=p4', 'tier:p4'], ['?conference=sec&tier=g6', 'conference:sec'], ['', '']]) {
            const html = await players(2024, query);
            const selects = [...html.matchAll(/<select[^>]*aria-label="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)].filter((m) => !['Season', 'Category', 'Metric'].includes(m[1]));
            // 'leaderboards-v2' is on, so the Qualified select follows on a filtered board (the unfiltered board's count is
            // the league averages', none here). 'leaderboard-class-filter' is on too, but 2024 has no class listing.
            expect(selects.map((m) => m[1])).toEqual(['Conference or Power / Group', ...(query ? ['Players shown'] : [])]);
            const body = selects[0][2];
            expect([...body.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]).slice(0, 3)).toEqual(['', 'tier:p4', 'tier:g6']);
            expect([...body.matchAll(/<optgroup label="([^"]+)"/g)].map((m) => m[1])).toEqual(['Power / Group', 'Conference']);
            expect(body).toMatch(/<option value="tier:p4"[^>]*>Power 4<\/option>/);
            expect(body).toMatch(/<option value="tier:g6"[^>]*>Group of 6<\/option>/);
            expect(body).toContain('<option value="conference:sec"');
            expect([...body.matchAll(/<option value="([^"]*)" selected/g)].map((m) => m[1])).toEqual([picked]);
        }
    }, 60_000);
});

describe('team leaderboard, filter on', () => {
    test('2024 Pac-12 is two teams; Power 4 has Notre Dame and the Big Ten newcomers, not Boise State', async () => {
        expect(teamIds(await teams(2024, '?conference=pac-12'), 2024).sort()).toEqual([204, 265]);
        const p4 = teamIds(await teams(2024, '?tier=p4'), 2024);
        expect(p4).toEqual(expect.arrayContaining([87, 61, 26, 2483, 264, 254]));
        expect(p4).not.toContain(68);
        expect(p4).not.toContain(265);
        expect(p4).toHaveLength(fx.team_summaries['2024'].filter((t: any) => ['ACC', 'Big Ten', 'Big 12', 'SEC'].includes(t.conference) || t.team_id === 87).length);
    }, 60_000);
    test('2023 Power 5 has the Pac-12', async () => {
        const p5 = teamIds(await teams(2023, '?tier=p4'), 2023);
        expect(p5).toEqual(expect.arrayContaining([2483, 264, 265, 204, 87]));
    }, 60_000);
    test('filtering keeps each team\'s FBS rank and shading', async () => {
        const row = (html: string) => html.split('<tr').find((r) => r.includes('/year/2024/team/265"'))!;
        const all = row(await teams(2024));
        const pac = row(await teams(2024, '?conference=pac-12'));
        expect(pac.replace(/\s+/g, ' ')).toBe(all.replace(/\s+/g, ' '));
    }, 60_000);
    // design review 2026-12-01 §5 / §16: on a phone the sorted metric was columns away from Team
    test('phones: the sorted metric (Net Adj EPA/Play) is the cell right after Team, twin of the desktop column', async () => {
        const html = await teams(2024);
        const row = html.split('<tr').find((r) => r.includes('/year/2024/team/265"'))!;
        const cells = [...row.matchAll(/<td class="([^"]*)" colspan="1">([\s\S]*?)<\/td>/g)].map((m) => ({ cls: m[1].trim(), text: m[2].replace(/<[^>]+>/g, '').trim() }));
        expect(cells[1].text).toContain('Washington State');
        expect(cells[2].cls).toMatch(/\bd-md-none\b/);
        const twin = cells.filter((c) => /\bd-none d-md-table-cell\b/.test(c.cls));
        expect(twin).toHaveLength(1);
        expect(twin[0].text).toBe(cells[2].text);
        expect(twin[0].cls.replace('d-none d-md-table-cell', '').trim()).toBe(cells[2].cls.replace('d-md-none', '').trim());
        const head = html.slice(html.indexOf('<thead'), html.indexOf('</thead>'));
        expect(head).toMatch(/>Team<\/th>\s*<th class="text-center d-md-none"/);
        // the board's intro folds behind a disclosure on phones
        expect(html).toContain('<details class="leaderboard-intro" open data-phone-fold>');
    }, 60_000);
});

const FILTER_SELECT = 'aria-label="Conference or Power / Group"';
describe('filter off', () => {
    test('without the flag, ?tier= is never read and no select renders', async () => {
        // the flag is public ('on'), so off is the admin override
        const html = await players(2024, '?tier=g6', { league: 'cfb', flagOverrides: { 'leaderboard-conference-filter': false } });
        expect(passers(html)).toHaveLength(8);
        expect(html).not.toContain(FILTER_SELECT);
        expect(reads).toEqual([undefined]);
        const t = await teams(2024, '?conference=pac-12', { league: 'cfb', flagOverrides: { 'leaderboard-conference-filter': false } });
        expect(teamIds(t, 2024).length).toBeGreaterThan(100);
        expect(t).not.toContain(FILTER_SELECT);
    }, 60_000);
    test('the NFL boards never get it, flag or not', async () => {
        // the NFL's own select is 'nfl-leaderboard-division-filter' (test/nflPlayerBoards.render.test.ts); off, the college flag adds nothing
        const html = await players(2024, '?tier=g6', { league: 'nfl', preview: true, flagOverrides: { 'nfl-leaderboard-division-filter': false } });
        expect(html).not.toContain(FILTER_SELECT);
        expect(reads.every((r) => r === undefined)).toBe(true);
    }, 60_000);
});
