import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import Panel from '../src/components/team/SimilarTeamSeasons.astro';
import { SIMILAR_TEAM_MEASURES, SIMILAR_TEAMS_PLUS, similarTeams, type SimilarTeamLeague, type SimilarTeamRow } from '../src/utils/teamSimilarSeasons';

// 'similar-team-seasons' (ACC-2026-0299): the past team-seasons most like a team's, on every real season (test/fixtures/README.md)
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });
type Packed = { columns: string[]; rows: unknown[][] };
const packed: Record<SimilarTeamLeague, Packed> = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/team-similar-seasons.json.gz', import.meta.url))).toString());
const pool = (l: SimilarTeamLeague) => packed[l].rows.map((r) => Object.fromEntries(packed[l].columns.map((c, i) => [c, r[i]])) as SimilarTeamRow);
const ROWS = { cfb: pool('cfb'), nfl: pool('nfl') };
const named = (l: SimilarTeamLeague, id: string, season: number) => similarTeams(ROWS[l], id, season)!.matches.map((m) => `${m.team} ${m.season} ${m.match}`);

const reads: { source: { namespace: string }; params: any }[] = [];
let answer: (source: { namespace: string }) => unknown = () => [];
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (source: { namespace: string }, table: string, params: any, _ttl: unknown, _strict: boolean, _timeout: number, check?: (body: { data: unknown }) => boolean) => {
        if (table !== 'team_summaries' || params.limit !== '5000') return [];
        reads.push({ source, params });
        const data = answer(source);
        // as the real read does, before it caches the answer
        if (check && !check({ data })) throw new Error('unusable payload');
        return data;
    },
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => ({ team: null, events: [] }),
    retrievePlayerSummaries: async () => [],
    retrieveTeamOpponentSplits: async () => null,
    retrieveTeamTendencies: async () => [],
    retrieveTeamAdjustmentLedger: async () => [],
    retrieveTeamPassPlays: async () => ({ off: [], def: [] }),
    retrieveTeamAdjustedBreakdowns: async () => [],
    retrieveTeamSpecialTeamsPhase: async () => [],
}));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Georgia', name: 'Bulldogs', abbreviation: 'UGA', color: 'ba0c2f', alternateColor: 'ffffff' }),
}));

describe('the closest seasons', () => {
    test('real teams get the seasons a separate numpy run over the same rows gives', () => {
        expect(named('cfb', '61', 2025)).toEqual(['Texas 2023 60', 'Arkansas 2014 59', 'Iowa State 2020 55', 'Mississippi State 2010 54', 'Washington 2017 54']);
        expect(named('cfb', '99', 2019)).toEqual(['Alabama 2020 61', 'Oregon 2024 52', 'Georgia 2023 50', 'Oregon 2023 48', 'Alabama 2019 47']);
        expect(named('nfl', '12', 2023)).toEqual(['CIN 2022 56', 'GB 2012 56', 'GB 2010 55', 'GB 2002 54', 'WAS 2000 54']);
    });
    test('a team is never its own match, and the newest season never is one', () => {
        for (const l of ['cfb', 'nfl'] as const) {
            const newest = Math.max(...ROWS[l].map((r) => Number(r.season)));
            for (const r of ROWS[l].filter((x) => x.season === newest || x.season === 2015).slice(0, 40)) {
                const found = similarTeams(ROWS[l], String(r.team_id), Number(r.season));
                if (!found) continue;
                expect(found.matches).toHaveLength(5);
                expect(found.matches.map((m) => m.teamId)).not.toContain(String(r.team_id));
                expect(Math.max(...found.matches.map((m) => m.season))).toBeLessThan(newest);
                const percents = found.matches.map((m) => m.match!);
                expect(percents).toEqual([...percents].sort((a, b) => b - a));
            }
        }
    });
    test('the season after is the same team, one year on', () => {
        for (const m of similarTeams(ROWS.nfl, '26', 2025)!.matches) {
            const next = ROWS.nfl.find((r) => String(r.team_id) === m.teamId && Number(r.season) === m.season + 1);
            expect(m.nextRank).toBe(next?.net_adj_epa_rank);
        }
    });
    test('a season under the plays floor, or one not in the pool, has no list', () => {
        const short = ROWS.cfb.find((r) => Number(r.plays_off) < 350)!;
        expect(similarTeams(ROWS.cfb, String(short.team_id), Number(short.season))).toBeNull();
        expect(similarTeams(ROWS.cfb, '61', 1999)).toBeNull();
    });
    // every season in the pool, measured once outside the suite: 3.95 of 5 kept in college and 4.10 in the NFL, the closest still in the
    // five 99.1% and 99.4% of the time. Here ten teams of 2025 in each league (observed below), so a change to the measures shows
    test.each([['cfb', 4.06], ['nfl', 4.21]] as const)('%s: dropping any one measure leaves most of the list, and nearly always the closest', (l, kept) => {
        const teams = ROWS[l].filter((r) => r.season === 2025).slice(0, 10).map((r) => String(r.team_id));
        let same = 0, closest = 0, runs = 0;
        for (const id of teams) {
            const base = similarTeams(ROWS[l], id, 2025)!.matches.map((m) => `${m.teamId}:${m.season}`);
            for (const drop of SIMILAR_TEAM_MEASURES) {
                const next = similarTeams(ROWS[l], id, 2025, SIMILAR_TEAM_MEASURES.filter((m) => m !== drop))!.matches.map((m) => `${m.teamId}:${m.season}`);
                same += next.filter((k) => base.includes(k)).length;
                closest += Number(next.includes(base[0]));
                runs++;
            }
        }
        expect(same / runs).toBeCloseTo(kept, 2);
        expect(closest / runs).toBeGreaterThanOrEqual(0.96);
    });
});

const fakeAstro = (flag: boolean, year: string, id: string, cached: unknown[] = []) => ({
    params: { year, id }, locals: { flagOverrides: { 'similar-team-seasons': flag, 'cfb-projected-schedule': false, 'game-set-filter': false, 'season-target-tree': false } } as any,
    url: new URL(`https://gameonpaper.com/year/${year}/team/${id}`), cache: { set: (v: unknown) => { cached.push(v); } },
}) as any;

describe('loadSeasonTeam behind the flag', () => {
    test('on: one read of the whole pool; off, or before the first comparable season: none', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        answer = (source) => (source.namespace === 'nfl' ? ROWS.nfl : ROWS.cfb);
        reads.length = 0;
        const on: any = await loadSeasonTeam(fakeAstro(true, '2025', '61'), 'cfb');
        expect(on.similar.found.matches[0]).toMatchObject({ team: 'Texas', season: 2023, match: 60 });
        expect(on.similar.found.matches).toHaveLength(25);
        expect(reads).toHaveLength(1);
        expect(reads[0].params).toMatchObject({ season__gte: '2008' });
        const nfl: any = await loadSeasonTeam(fakeAstro(true, '2025', '26'), 'nfl');
        expect(nfl.similar.found.matches[0]).toMatchObject({ team: 'CAR', season: 2005 });
        expect(reads[1].params).toMatchObject({ season__gte: '1999' });
        reads.length = 0;
        for (const [flag, year] of [[false, '2025'], [true, '2007']] as const) expect((await loadSeasonTeam(fakeAstro(flag, year, '61'), 'cfb') as any).similar).toBeNull();
        expect(reads).toEqual([]);
    });
    test('a failed, empty or cut-off read drops the panel, not the page, and that render is not cached', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        for (const bad of [() => { throw new Error('down'); }, () => [], () => Array.from({ length: 5000 }, () => ROWS.cfb[0])]) {
            const on: unknown[] = [], off: unknown[] = [];
            answer = bad;
            const page: any = await loadSeasonTeam(fakeAstro(true, '2025', '61', on), 'cfb');
            expect(page.team.id).toBe('61');
            expect(page.similar).toBeNull();
            await loadSeasonTeam(fakeAstro(false, '2025', '61', off), 'cfb');
            expect(on).not.toEqual(off);
        }
        expect(error).toHaveBeenCalled();
        error.mockRestore();
    });
});

describe('the panel', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    const render = async (league: SimilarTeamLeague, id: string, season: number, locals: object = {}) => {
        const html = await container.renderToString(Panel, { props: { league, season, similar: { found: similarTeams(ROWS[league], id, season, SIMILAR_TEAM_MEASURES, SIMILAR_TEAMS_PLUS) } }, locals: { league, ...locals } as any });
        const doc = new JSDOM(html).window.document;
        return { doc, text: doc.body.textContent!.replace(/\s+/g, ' ') };
    };
    test('the team, then its five, each linked to that season', async () => {
        const { doc, text } = await render('cfb', '61', 2025);
        const rows = [...doc.querySelector('table')!.querySelectorAll('tbody tr')];
        expect(rows).toHaveLength(6);
        expect(rows[0].querySelector('a')).toBeNull();
        expect(rows[1].querySelector('a')!.getAttribute('href')).toBe('/year/2023/team/251');
        expect(text).toContain('The closest of 2,262 seasons by other FBS teams since 2008, on 18 measures');
        expect(text).toContain('not what comes next');
        expect(text).not.toMatch(/NaN|undefined|null|No close match/);
    });
    test('the longer list: 25 seasons on every measure, its first five the ones above it', async () => {
        const { doc, text } = await render('cfb', '61', 2025);
        const [short, long] = [...doc.querySelectorAll('table')].map((t) => [...t.querySelectorAll('tr')].map((r) => [...r.children].map((c) => c.textContent!.trim())));
        expect(doc.querySelector('details summary')!.textContent).toBe('The 25 closest seasons, on all 18 measures');
        expect(long).toHaveLength(27);
        expect(long[0].slice(6)).toEqual(SIMILAR_TEAM_MEASURES.map((m) => m.label));
        expect(long.slice(0, 7).map((r) => r.slice(0, 6))).toEqual(short.map((r) => r.slice(0, 6)));
        // each number is the pool row's own
        const texas = ROWS.cfb.find((r) => String(r.team_id) === '251' && r.season === 2023)!;
        expect(long[2][long[0].indexOf('Plays/Game')]).toBe(Number(texas.playsgame_off).toFixed(2));
        expect(text).not.toContain('Game on Paper Plus');
    });
    test('once Plus launched, a reader without it gets the first five and the card, and a subscriber the longer list', async () => {
        const launched = { flagOverrides: { 'gop-plus': true } };
        const free = await render('cfb', '61', 2025, launched);
        expect(free.doc.querySelectorAll('table')).toHaveLength(1);
        expect(free.doc.querySelectorAll('tbody tr')).toHaveLength(6);
        expect(free.text).toContain('See the 25 closest seasons, on all 18 measures with Game on Paper Plus.');
        const sixth = similarTeams(ROWS.cfb, '61', 2025, SIMILAR_TEAM_MEASURES, SIMILAR_TEAMS_PLUS)!.matches[5];
        expect(free.doc.documentElement.outerHTML).not.toContain(`/year/${sixth.season}/team/${sixth.teamId}"`);
        const plus = await render('cfb', '61', 2025, { ...launched, plus: { email: 'reader@example.com', tier: 'plus' } });
        expect(plus.doc.querySelectorAll('table')).toHaveLength(2);
        expect(plus.doc.querySelector('#similar-team-seasons-plus')).toBeNull();
    });
    test('the NFL uses its own words, and a season like no other says so', async () => {
        const { doc, text } = await render('nfl', '17', 2007);
        expect(text).toContain('No close match');
        expect(text).toContain('834 seasons by other NFL teams since 1999');
        expect(doc.querySelector('tbody tr:nth-child(2) a')!.getAttribute('href')).toBe('/nfl/year/2005/team/11');
        expect(text).not.toMatch(/NaN|undefined|null|College/);
    });
    test('too young a season says what it takes', async () => {
        const { doc, text } = await render('cfb', '61', 1999);
        expect(doc.querySelector('table')).toBeNull();
        expect(text).toContain('Not enough of a 1999 season to compare yet: it takes 350 offensive plays');
    });
});
