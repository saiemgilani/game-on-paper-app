import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import PlayTendenciesTable from '../src/components/team/PlayTendenciesTable.astro';
import averages from '../src/static/nfl-play-tendencies.json';
import { averageSeason, playTendencyTable, type TeamPlayTendencies } from '../src/utils/playTendencies';
import { withoutRoot } from './helpers/astroRoot';
import { PLUS_OPEN } from './helpers/plusLock';

// 'nfl-team-tendencies' (ACC-2026-0486): Kansas City's 2025 regular season, cut from the files nfl/pbp and
// nfl/ftn_charting are loaded from (fixtures/README.md), through the real reads against a stubbed fetch.
const gz = (name: string) => gunzipSync(readFileSync(new URL(`./fixtures/play-tendencies-nfl-2025-KC-${name}.json.gz`, import.meta.url))).toString();
const bodies = { off: gz('off'), def: gz('def'), charting: gz('charting') };
type Read = keyof typeof bodies;
const kc: TeamPlayTendencies = { off: JSON.parse(bodies.off).data, def: JSON.parse(bodies.def).data, charted: JSON.parse(bodies.charting).data };
const EMPTY = '{"count":0,"next":null,"data":[]}';
// a test swaps one read's answer
const answers: Partial<Record<Read, () => Response>> = {};
const seen: URL[] = [];

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const u = new URL(String(url));
        const read: Read | null = u.pathname.endsWith('/nfl/ftn_charting') ? 'charting' : !u.pathname.endsWith('/nfl/pbp') ? null : u.searchParams.has('defteam') ? 'def' : 'off';
        if (read === null) return new Response('{"data":[]}', { status: 200 });
        seen.push(u);
        return answers[read]?.() ?? new Response(bodies[read], { status: 200 });
    },
}));
vi.mock('cloudflare:workers', () => {
    const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
    return { env: new Proxy({}, { get: (_, k) => (typeof k === 'string' && k.endsWith('_CACHE') ? kv : undefined) }) };
});
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    retrieveTeamInformation: async (id: string) => ({ id, location: 'Kansas City', name: 'Chiefs', abbreviation: 'KC', color: 'e31837', alternateColor: 'ffb612' }),
}));

beforeEach(() => {
    seen.length = 0;
    for (const k of Object.keys(answers) as Read[]) delete answers[k];
});

const sides = (t: ReturnType<typeof playTendencyTable>, side: 'off' | 'def') => Object.fromEntries(t!.rows.map((r) => [r.key, r[side]]));

describe('playTendencyTable', () => {
    test('Kansas City 2025 against counts made from the parquet files in Python, apart from this code', () => {
        const t = playTendencyTable(kc, 2025);
        expect(sides(t, 'off')).toEqual({ called_pass: 686 / 1045, no_huddle: 26 / 1045, downfield: 173 / 581, motion: 519 / 1045, play_action_early: 95 / 495, blitz: 139 / 686 });
        expect(sides(t, 'def')).toEqual({ called_pass: 582 / 977, no_huddle: 104 / 977, downfield: 151 / 509, motion: 579 / 977, play_action_early: 120 / 396, blitz: 197 / 582 });
        expect(t).toMatchObject({ games: 17, chartedGames: 17, leagueSeason: 2025 });
        expect(Object.fromEntries(t!.rows.map((r) => [r.key, r.league]))).toEqual((({ plays: _, ...rates }) => rates)(averages.seasons['2025']));
    });

    test('a game FTN has not charted leaves the charted shares, not the others', () => {
        const last = kc.off.at(-1)!.game_id;
        const charted = kc.charted!.filter((c) => c.nflverse_game_id !== last);
        const t = playTendencyTable({ ...kc, charted }, 2025)!;
        expect([t.games, t.chartedGames]).toEqual([17, 16]);
        const without = playTendencyTable({ off: kc.off.filter((p) => p.game_id !== last), def: kc.def.filter((p) => p.game_id !== last), charted }, 2025)!;
        for (const key of ['motion', 'play_action_early', 'blitz']) expect(sides(t, 'off')[key]).toBe(sides(without, 'off')[key]);
        expect(sides(t, 'off').called_pass).toBe(686 / 1045);
    });

    test("another team's charted plays (LA matches LAC) change nothing", () => {
        const stray = kc.charted!.map((c) => ({ ...c, nflverse_game_id: c.nflverse_game_id.replace('2025_', '2025_9'), is_motion: true }));
        expect(playTendencyTable({ ...kc, charted: [...kc.charted!, ...stray] }, 2025)).toEqual(playTendencyTable(kc, 2025));
    });

    test('no charting, three rows; no plays, no table', () => {
        for (const charted of [[], null]) expect(playTendencyTable({ ...kc, charted }, 2025)!.rows.map((r) => r.key)).toEqual(['called_pass', 'no_huddle', 'downfield']);
        expect(playTendencyTable({ off: [], def: [], charted: [] }, 2026)).toBeNull();
    });

    test('a season without its own average takes the newest one before it', () => {
        expect([2006, 2025, 2026].map(averageSeason)).toEqual([2006, 2025, 2025]);
        expect(Object.keys(averages.seasons).map(Number)).toEqual(Array.from({ length: 20 }, (_, i) => 2006 + i));
    });
});

describe('retrieveTeamPlayTendencies', () => {
    test('two reads of nfl/pbp and one of nfl/ftn_charting, the panel columns only', async () => {
        const { retrieveTeamPlayTendencies } = await import('../src/resources/sdv');
        expect(await retrieveTeamPlayTendencies(2025, '12')).toEqual(kc);
        const params = seen.map((u) => [u.pathname, Object.fromEntries(u.searchParams)]).toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
        const plays = { season: '2025', season_type: 'REG', select: 'game_id,play_id,down,pass,rush,qb_dropback,qb_spike,pass_attempt,sack,two_point_attempt,play_type,no_huddle,air_yards', limit: '3000' };
        expect(params).toEqual(expect.arrayContaining([
            ['/v1/nfl/pbp', { ...plays, posteam: 'KC' }], ['/v1/nfl/pbp', { ...plays, defteam: 'KC' }],
            ['/v1/nfl/ftn_charting', { season: '2025', nflverse_game_id__like: '%KC%', select: 'nflverse_game_id,nflverse_play_id,is_motion,is_play_action,n_pass_rushers', limit: '10000' }],
        ]));
        expect(params).toHaveLength(3);
    });

    test('before 2022 there is no charting read; an unknown team reads nothing', async () => {
        const { retrieveTeamPlayTendencies } = await import('../src/resources/sdv');
        expect((await retrieveTeamPlayTendencies(2021, 14))!.charted).toEqual([]);
        expect(seen.map((u) => u.searchParams.get('posteam') ?? u.searchParams.get('defteam'))).toEqual(['LA', 'LA']);
        seen.length = 0;
        expect(await retrieveTeamPlayTendencies(2025, 999)).toEqual({ off: [], def: [], charted: [] });
        expect(seen).toEqual([]);
    });

    test('a failed or cut-short play read is null; a failed charting read keeps the plays; no response body in the log', async () => {
        const { retrieveTeamPlayTendencies } = await import('../src/resources/sdv');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const cut = (read: Read) => () => new Response(JSON.stringify({ ...JSON.parse(bodies[read]), next: '/v1/more' }), { status: 200 });
            for (const bad of [() => new Response('secret body', { status: 500 }), cut('def')]) {
                answers.def = bad;
                expect(await retrieveTeamPlayTendencies(2025, 12)).toBeNull();
            }
            delete answers.def;
            for (const bad of [() => new Response('secret body', { status: 500 }), cut('charting')]) {
                answers.charting = bad;
                expect(await retrieveTeamPlayTendencies(2025, 12)).toEqual({ ...kc, charted: null });
            }
            expect(log.mock.calls.flat().join('\n')).toContain('play tendencies (2025 KC)');
            expect(log.mock.calls.flat().join('\n')).not.toContain('secret body');
        } finally { log.mockRestore(); }
    });
});

describe('the panel', () => {
    test('the table: six rows, three columns, FTN credited', async () => {
        const container = await AstroContainer.create();
        const html = withoutRoot(await container.renderToString(PlayTendenciesTable, { props: { table: playTendencyTable(kc, 2025)!, season: 2025 }, locals: { league: 'nfl' } as App.Locals }));
        for (const sample of [581, 509, 686, 582, 495, 396]) {
            expect(html).toContain('title="' + sample + ' eligible plays"');
        }
        const cells = [...html.matchAll(/<tr data-tendency="(\w+)"[^>]*>([\s\S]*?)<\/tr>/g)].map(([, key, row]) => [key, ...[...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((m) => m[1].trim())]);
        expect(cells).toEqual([
            ['called_pass', 'Called Pass', '65.6%', '59.6%', '60.1%'],
            ['no_huddle', 'No Huddle', '2.5%', '10.6%', '9.9%'],
            ['downfield', 'Downfield Throw', '29.8%', '29.7%', '33.1%'],
            ['motion', 'Motion', '49.7%', '59.3%', '55.1%'],
            ['play_action_early', 'Play Action, 1st/2nd Down', '19.2%', '30.3%', '30.9%'],
            ['blitz', 'Blitz', '20.3%', '33.8%', '26.8%'],
        ]);
        expect(html).toContain('>FTN Data via nflverse</a>, <a href="https://creativecommons.org/licenses/by-sa/4.0/"');
        expect(html).not.toMatch(/ of 17 games|League averages are from|NaN|undefined/);
    });

    test('a season under way says how far the charting goes and whose average it shows; without charting neither FTN nor its rows', async () => {
        const container = await AstroContainer.create();
        const render = async (t: TeamPlayTendencies) => withoutRoot(await container.renderToString(PlayTendenciesTable, { props: { table: playTendencyTable(t, 2026)!, season: 2026 }, locals: { league: 'nfl' } as App.Locals }));
        const last = kc.off.at(-1)!.game_id;
        const late = await render({ ...kc, charted: kc.charted!.filter((c) => c.nflverse_game_id !== last) });
        expect(late).toContain('Motion, play action and blitz cover 16 of 17 games.');
        expect(late).toContain('League averages are from the 2025 regular season.');
        const none = await render({ ...kc, charted: null });
        expect(none).not.toMatch(/FTN|Blitz|games\./);
    });
});

describe('the NFL team-season page', () => {
    let page: AstroContainer;
    beforeAll(async () => {
        const { loadRenderers } = await import('astro:container');
        const { getContainerRenderer } = await import('@astrojs/svelte/container-renderer');
        page = await AstroContainer.create({ renderers: await loadRenderers([getContainerRenderer()]) });
    });
    // the page's other nfl/pbp read ('nfl-target-depth') stays off, so every read seen is this panel's
    const only = (on: boolean) => ({ 'nfl-target-depth': false, 'nfl-team-tendencies': on });
    const render = async (flagOverrides: object, year = '2025') => {
        const { default: Page } = await import('../src/pages/nfl/year/[year]/team/[id].astro');
        return page.renderToString(Page, { params: { year, id: '12' }, request: new Request(`https://gameonpaper.com/nfl/year/${year}/team/12`), locals: { league: 'nfl', flagOverrides } as unknown as App.Locals });
    };

    test('in preview: a public viewer has no read and no panel', async () => {
        const html = await render({ 'nfl-target-depth': false });
        expect(seen).toEqual([]);
        expect(html).not.toMatch(/play-tendencies|nfl-team-tendencies/);
    });

    test('on: the panel under its flag; none in 2005 or before a first game', async () => {
        expect(await render(only(true))).toContain('data-flag="nfl-team-tendencies"');
        expect(seen).toHaveLength(3);
        seen.length = 0;
        expect(await render(only(true), '2005')).not.toContain('play-tendencies');
        expect(seen).toEqual([]);
        for (const read of ['off', 'def', 'charting'] as const) answers[read] = () => new Response(EMPTY, { status: 200 });
        expect(await render(only(true))).not.toContain('play-tendencies');
    });

    test('a failed read, the charting included, keeps the page out of the cache; an empty answer does not', async () => {
        const { loadSeasonTeam } = await import('../src/routes/seasonTeam');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        // the other panels' reads fail or answer empty the same way in every case; the loader is asked with them off
        const cacheControl = async (on: boolean) => {
            const headers = new Headers();
            await loadSeasonTeam({
                params: { year: '2025', id: '12' }, url: new URL('https://gameonpaper.com/nfl/year/2025/team/12'),
                locals: { league: 'nfl', flagOverrides: { 'game-set-filter': false, 'season-target-tree': false, 'opponent-splits': false, ...only(on) } } as any, cache: { set: () => {} }, response: { headers },
            } as any, 'nfl');
            return headers.get('Cache-Control');
        };
        try {
            const kept = await cacheControl(false);
            expect(kept).not.toBe('no-store');
            expect(await cacheControl(true)).toBe(kept);
            for (const read of ['def', 'charting'] as const) {
                answers[read] = () => new Response('', { status: 500 });
                expect(await cacheControl(true)).toBe('no-store');
                answers[read] = () => new Response(EMPTY, { status: 200 });
                expect(await cacheControl(true)).toBe(kept);
                delete answers[read];
            }
        } finally { log.mockRestore(); }
    });
});

describe('Kansas City charting joins', () => {
    const dropback = kc.off.find(p => p.pass_attempt === 1 && p.qb_dropback === 1 && p.qb_spike === 0
        && p.sack === 0 && p.air_yards != null && p.air_yards >= 10 && p.play_type !== 'no_play' && p.two_point_attempt === 0)!;
    const chart = kc.charted!.find(c => c.nflverse_game_id === dropback.game_id && c.nflverse_play_id === dropback.play_id)!;
    const baseline = playTendencyTable(kc, 2025)!;

    test('a repeated snap cannot weight the offense twice or pick the last conflicting throw distance', () => {
        expect(playTendencyTable({ ...kc, off: [...kc.off, dropback] }, 2025)).toEqual(baseline);
        const conflict = { ...dropback, air_yards: 0 };
        for (const off of [[...kc.off, conflict], [conflict, ...kc.off]]) expect(playTendencyTable({ ...kc, off }, 2025)).toBeNull();
    });
    test('a correction changing eligibility cannot leave the original pass in the sample', () => {
        for (const change of [{ play_type: 'no_play' }, { two_point_attempt: 1 }]) {
            const revised = { ...dropback, ...change };
            for (const off of [[revised, ...kc.off], [...kc.off, revised]]) expect(playTendencyTable({ ...kc, off }, 2025)).toBeNull();
        }
    });
    test('only chart fields that can contribute to a rate establish coverage', () => {
        const empty = { ...chart, is_motion: null, is_play_action: null, n_pass_rushers: 0 };
        expect(playTendencyTable({ ...kc, charted: [empty] }, 2025)).toEqual(playTendencyTable({ ...kc, charted: [] }, 2025));
        const partial = playTendencyTable({ ...kc, charted: [{ ...empty, is_motion: false }] }, 2025)!;
        expect(partial.chartedGames).toBe(1);
        expect(partial.rows.map(r => r.key)).toEqual(['called_pass', 'no_huddle', 'downfield', 'motion']);
        expect(partial.rows.at(-1)).toMatchObject({ off: 0, def: null, samples: { off: 1, def: 0 } });
    });
    test('a snap cannot belong to both sides of the same team', () => {
        expect(playTendencyTable({ ...kc, def: [...kc.def, dropback] }, 2025)).toBeNull();
    });
    test('conflicting FTN copies leave the underlying play in the uncharted totals', () => {
        const expected = playTendencyTable({ ...kc, charted: kc.charted!.filter(c => c !== chart) }, 2025);
        const conflict = { ...chart, is_motion: !chart.is_motion };
        for (const charted of [[...kc.charted!, conflict], [conflict, ...kc.charted!]]) {
            expect(playTendencyTable({ ...kc, charted }, 2025)).toEqual(expected);
        }
    });
    test('an unavailable air distance cannot be credited as a downfield throw', () => {
        const off = kc.off.map(p => p === dropback ? { ...p, air_yards: Infinity } : p);
        const rates = sides(playTendencyTable({ ...kc, off }, 2025), 'off');
        expect(rates).toEqual({ ...sides(baseline, 'off'), downfield: 172 / 580 });
    });
    test('invalid motion and impossible rush counts stay out of their own denominators', () => {
        const edited = (patch: object) => playTendencyTable({ ...kc,
            charted: kc.charted!.map(c => c === chart ? { ...c, ...patch } : c) }, 2025);
        expect(edited({ is_motion: 'false' })).toEqual(edited({ is_motion: null }));
        for (const n_pass_rushers of [3.5, 12]) expect(edited({ n_pass_rushers })).toEqual(edited({ n_pass_rushers: null }));
    });
});

test('once Plus opened, a reader without it gets the card in place of the tendencies', async () => {
    const draw = async (locals: object) => (await AstroContainer.create()).renderToString(PlayTendenciesTable, {
        props: { table: playTendencyTable(kc, 2025)!, season: 2025 }, locals: { league: 'nfl', ...locals } as App.Locals });
    const [whole, free] = [await draw({}), await draw(PLUS_OPEN)];
    expect(whole).toContain('<table');
    expect(whole).not.toContain('id="play-tendencies-plus"');
    expect(free).toContain('id="play-tendencies-plus"');
    expect(free).not.toMatch(/<table|\d%/);
});
