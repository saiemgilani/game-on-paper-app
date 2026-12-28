import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { listedSeasons } from '../src/basketball/config';
import { jsonResponse } from '../src/utils/misc';
import { BASKETBALL_LEAGUES, type BasketballLeague } from '../src/utils/league';
import { hrefFor, rankHits, searchQuery, type SearchRow } from '../src/utils/search';

// The header search: the pure helpers, then the /api/search proxy with the Data API
// and KV mocked. The upstream body is a real `GET /v1/search?q=alab&league=cfb&types=
// team,player,game` response (captured 2026-10-07): six teams, a player and a game.
const ALAB: SearchRow[] = JSON.parse(readFileSync(new URL('./fixtures/search-alab-cfb.json', import.meta.url)).toString());

// Basketball: rows of sdv-db's own search SQL (sdv-db #435) over a database loaded from the public release files
// (2026-12-22), keyed `<league>:<query>` and cut to a few per type. NBA and WNBA players and teams carry stats ids.
const BBALL: Record<string, SearchRow[]> = JSON.parse(readFileSync(new URL('./fixtures/search-basketball.json', import.meta.url)).toString());

const seen: { url: string; init?: RequestInit }[] = [];
const kv = new Map<string, string>();
let kvDown = false;
let respond: () => Response = () => Response.json(ALAB);

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string, init?: RequestInit) => { seen.push({ url: String(url), init }); return respond(); },
}));
vi.mock('cloudflare:workers', () => ({
    env: {
        SDV_API_CACHE: {
            get: async (k: string, type?: string) => {
                if (kvDown) throw new Error('KV unavailable');
                return kv.has(k) ? (type === 'json' ? JSON.parse(kv.get(k)!) : kv.get(k)) : null;
            },
            put: async (k: string, v: string) => { kv.set(k, v); },
        },
    },
}));

beforeEach(() => {
    seen.length = 0;
    kv.clear();
    kvDown = false;
    respond = () => Response.json(ALAB);
});

const row = (type: string, score: number, extra: Partial<SearchRow> = {}): SearchRow =>
    ({ type, id: String(Math.round(score * 1000)), label: `${type} ${score}`, sublabel: 'X · Y', league: 'cfb', score, ...extra });

describe('hrefFor', () => {
    test.each([
        [{ type: 'team', id: '333', league: 'cfb' }, '/team/333'],
        [{ type: 'team', id: '12', league: 'nfl' }, '/nfl/team/12'],
        [{ type: 'game', id: '401856682', league: 'cfb' }, '/game/401856682'],
        [{ type: 'game', id: '401547753', league: 'nfl' }, '/nfl/game/401547753'],
        [{ type: 'player', id: '4433971', league: 'cfb' }, '/players/4433971'],
        [{ type: 'player', id: '3139477', league: 'nfl' }, '/nfl/players/3139477'],
    ] as const)('%o -> %s', (r, href) => expect(hrefFor(r)).toBe(href));
});

describe('rankHits', () => {
    const all = { players: true, nfl: true };

    test('teams first, then players, then games, each by score', () => {
        const rows = [row('player', 0.9), row('player', 0.8), row('game', 0.95), row('player', 0.7), row('team', 0.6), row('team', 0.5)];
        expect(rankHits(rows, all).map((h) => `${h.type} ${h.id}`))
            .toEqual(['team 600', 'team 500', 'player 900', 'player 800', 'player 700', 'game 950']);
    });

    test('12 rows cap at 8', () => {
        expect(rankHits(Array.from({ length: 12 }, (_, i) => row('team', 1 + i / 100)), all)).toHaveLength(8);
    });

    test('only keeps one type before the cap, so teams cannot crowd players out', () => {
        const rows = [...Array.from({ length: 9 }, (_, i) => row('team', 1 + i / 100)), row('player', 0.5)];
        expect(rankHits(rows, all).some((h) => h.type === 'player')).toBe(false);
        expect(rankHits(rows, { ...all, only: 'player' }).map((h) => h.type)).toEqual(['player']);
    });

    test('players:false drops every player; nfl:false drops every NFL row', () => {
        const rows = [row('player', 0.9), row('team', 0.8, { league: 'nfl' }), row('team', 0.7), row('game', 0.6, { league: 'nfl' })];
        expect(rankHits(rows, { players: false, nfl: true }).some((h) => h.type === 'player')).toBe(false);
        expect(rankHits(rows, { players: true, nfl: false }).map((h) => h.href)).toEqual(['/team/700', '/players/900']);
    });

    test('seasons, unknown leagues and non-numeric ids are never links', () => {
        const rows = [row('season', 3, { id: '2025' }), row('team', 2, { league: 'mlb' }), row('team', 1, { id: '/evil.example' })];
        expect(rankHits(rows, all)).toEqual([]);
    });

    test('the real alab rows: hrefs built by GOP, slashes for dots', () => {
        const hits = rankHits(ALAB, all);
        expect(hits[0]).toEqual({ type: 'team', id: '333', label: 'Alabama', sublabel: 'ALA / SEC', href: '/team/333', logo: 'https://a.espncdn.com/i/teamlogos/ncaa/500/333.png', logoDark: 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/333.png' });
        expect(hits.map((h) => h.type)).toEqual(['team', 'team', 'team', 'team', 'team', 'team', 'player', 'game']);
        expect(hits.find((h) => h.type === 'player')).toMatchObject({ sublabel: 'UCF / 2008–2012', href: '/players/383842' });
        expect(hits.find((h) => h.type === 'game')).toMatchObject({ label: 'Alabama @ LSU', href: '/game/401856740' });
    });

    test("a meme-list team's own name and abbreviation are lowercased, not its conference", () => {
        const [hit] = rankHits([{ type: 'team', id: '61', label: 'Georgia', sublabel: 'UGA · SEC', league: 'cfb', score: 4 }], all);
        expect(hit.label).toBe('georgia');
        expect(hit.sublabel).toBe('uga / SEC');
    });

    test("a game label lowercases only its meme-list team, on a real Data API row", () => {
        // captured 2026-10-18 from /v1/search?q=georgia&league=cfb&types=game
        const real: SearchRow = { type: 'game', id: '401856712', label: 'Georgia @ Alabama', sublabel: '2026 Week 6 · 20–17', league: 'cfb', score: 2 };
        expect(rankHits([real], all)[0].label).toBe('georgia @ Alabama');
        expect(rankHits([{ ...real, label: 'Alabama vs Georgia' }], all)[0].label).toBe('Alabama vs georgia');
        expect(rankHits([ALAB.find((r) => r.type === 'game')!], all)[0].label).toBe('Alabama @ LSU');
    });

    test('teams carry light and dark logos with the SPECIAL_IMAGES overrides; players and games none', () => {
        const hits = rankHits([
            { type: 'team', id: '61', label: 'Georgia', sublabel: 'UGA · SEC', league: 'cfb', score: 4 },
            { type: 'team', id: '59', label: 'Georgia Tech', sublabel: 'GT · ACC', league: 'cfb', score: 3 },
            { type: 'team', id: '12', label: 'Kansas City Chiefs', sublabel: 'KC · AFC West', league: 'nfl', score: 2 },
        ], all);
        expect(hits.map((h) => [h.logo, h.logoDark])).toEqual([
            // an override with no dark twin is used in both modes, as DarkModeLogos does
            ['/assets/img/ennui-uga.png', '/assets/img/ennui-uga.png'],
            ['/assets/img/gt-old-gold.png', '/assets/img/gt-old-gold-dark.png'],
            ['https://a.espncdn.com/i/teamlogos/nfl/500/kc.png', 'https://a.espncdn.com/i/teamlogos/nfl/500-dark/kc.png'],
        ]);
        const others = rankHits(ALAB, all).filter((h) => h.type !== 'team');
        expect(others.length).toBe(2);
        expect(others.every((h) => !('logo' in h) && !('logoDark' in h))).toBe(true);
    });

    test("a player follows his latest team's meme list, name and team both, as his page does", () => {
        const hits = rankHits([
            { type: 'player', id: '4432577', label: 'Carson Beck', sublabel: 'UGA · 2021–2024', league: 'cfb', score: 3 },
            { type: 'player', id: '4426348', label: 'Jalen Milroe', sublabel: 'ALA · 2021–2024', league: 'cfb', score: 2 },
            // NFL ids never reach the list, so an NFL player keeps his name
            { type: 'player', id: '3139477', label: 'Patrick Mahomes', sublabel: 'KC · 2017–2026', league: 'nfl', score: 1 },
        ], all);
        expect(hits.map((h) => [h.label, h.sublabel])).toEqual([
            ['carson beck', 'uga / 2021–2024'],
            ['Jalen Milroe', 'ALA / 2021–2024'],
            ['Patrick Mahomes', 'KC / 2017–2026'],
        ]);
    });
});

describe('rankHits, basketball', () => {
    const hits = (key: string) => rankHits(BBALL[key], { players: true, nfl: true, basketball: key.split(':')[0] as BasketballLeague });
    // a page's URL for one season: the current one is left out, so the rows' seasons can age
    const at = (league: BasketballLeague, path: string, season: number) => `/${league}${path}${season === listedSeasons(league).at(-1) ? '' : `?season=${season}`}`;

    test.each([
        ['nba:lakers', 'team', 'Los Angeles Lakers', 'LAL / West', at('nba', '/team/1610612747', 2027)],
        ['nba:luka doncic', 'player', 'Luka Dončić', 'LAL / 2019–2027', at('nba', '/players/1629029', 2027)],
        ['nba:lakers', 'game', 'Lakers @ Jazz', 'Oct 25, 2026 / 132–123', '/nba/game/401909861'],
        ['wnba:comets', 'team', 'Houston Comets', 'HOU / West', '/wnba/team/1611661316?season=2008'],
        ['wnba:caitlin clark', 'player', 'Caitlin Clark', 'IND / 2024–2026', at('wnba', '/players/1642286', 2026)],
        ['wnba:comets', 'game', 'Comets @ Sun', 'Jul 1, 2008 / 68–78', '/wnba/game/280701018'],
        ['mbb:duke', 'team', 'Duke', 'DUKE / ACC', at('mbb', '/team/150', 2027)],
        ['mbb:cooper flagg', 'player', 'Cooper Flagg', 'DUKE / 2025', '/mbb/players/5041939?season=2025'],
        ['mbb:hartford', 'game', 'Hartford @ Stonehill', 'Dec 17, 2023 / 44–71', '/mbb/game/401589300'],
        ['wbb:south carolina', 'team', 'South Carolina', 'SC / SEC', at('wbb', '/team/2579', 2027)],
        ['wbb:caitlin clark', 'player', 'Caitlin Clark', 'IOWA / 2021–2024', '/wbb/players/4433403?season=2024'],
        ['wbb:south carolina', 'game', 'South Carolina @ Duke', 'Dec 3, 2026 / 77–65', '/wbb/game/401915911'],
    ])('%s: a %s links to its league\'s page, for its last season when that is not the current one', (key, type, label, sublabel, href) => {
        expect(hits(key).find((h) => h.type === type)).toMatchObject({ label, sublabel, href });
    });

    test('team logos are keyed by the ESPN id, with the college overrides', () => {
        const logos = (key: string, i = 0) => [hits(key)[i].logo, hits(key)[i].logoDark];
        expect(logos('nba:lakers')).toEqual(['https://a.espncdn.com/i/teamlogos/nba/500/lal.png', 'https://a.espncdn.com/i/teamlogos/nba/500-dark/lal.png']);
        expect(logos('wnba:comets')).toEqual(['https://a.espncdn.com/i/teamlogos/wnba/500/hou.png', 'https://a.espncdn.com/i/teamlogos/wnba/500-dark/hou.png']);
        expect(logos('mbb:georgia')).toEqual(['/assets/img/ennui-uga.png', '/assets/img/ennui-uga.png']);
        expect(logos('mbb:georgia', 1)).toEqual(['/assets/img/gt-old-gold.png', '/assets/img/gt-old-gold-dark.png']);
    });

    test('one id, two franchises: the row\'s season picks the 2000-02 Portland Fire or the 2026 one', () => {
        const fire = (season: number) => rankHits([{ type: 'team', id: '1611661327', label: 'Portland Fire', sublabel: 'PDX · West', league: 'wnba', season, score: 3 }],
            { players: true, nfl: true, basketball: 'wnba' })[0];
        expect(fire(2002)).toMatchObject({ href: '/wnba/team/1611661327?season=2002', logo: '/assets/img/wnba/por-2000.png' });
        expect(fire(2026).href).toBe(at('wnba', '/team/1611661327', 2026));
        expect(fire(2026).logo).not.toBe('/assets/img/wnba/por-2000.png');
    });

    test("the meme list applies as in football: a college team, its abbreviation and its side of a game", () => {
        const [team, tech] = hits('mbb:georgia');
        expect([team.label, team.sublabel]).toEqual(['georgia', 'uga / SEC']);
        expect(tech.label).toBe('Georgia Tech');
        expect(hits('mbb:georgia').filter((h) => h.type === 'game').map((h) => h.label)).toEqual(['georgia vs Duke', 'georgia @ Auburn']);
    });

    test("only the league asked for is kept, and football's player-pages flag does not gate its players", () => {
        const rows = Object.values(BBALL).flat();
        expect(rankHits(rows, { players: true, nfl: true })).toEqual([]);
        expect(rankHits(rows, { players: true, nfl: true, basketball: 'wnba' }).every((h) => h.href.startsWith('/wnba/'))).toBe(true);
        expect(rankHits(BBALL['nba:luka doncic'], { players: false, nfl: false, basketball: 'nba' })).toHaveLength(1);
    });

    test('a team with no page is dropped before the cap; a season the site does not list yet keeps the current page', () => {
        const team = (id: string, season: number, score: number): SearchRow => ({ type: 'team', id, label: `team ${id}`, league: 'mbb', season, score });
        const opts = { players: true, nfl: true, basketball: 'mbb' as const };
        // Hartford left Division I after 2022-23
        expect(rankHits([team('42', 2027, 9), team('150', 2027, 1)], opts).map((h) => h.id)).toEqual(['150']);
        expect(rankHits([...Array.from({ length: 8 }, (_, i) => team(String(900000 + i), 2027, 9)), team('150', 2027, 1)], opts).map((h) => h.id)).toEqual(['150']);
        expect(rankHits([team('150', listedSeasons('mbb').at(-1)! + 1, 1)], opts)[0].href).toBe('/mbb/team/150');
    });

    test.each(BASKETBALL_LEAGUES)('%s: a player or team last seen before the league\'s pages start is dropped, not sent to the current season', (league) => {
        const first = listedSeasons(league)[0];
        const row = (type: string, season: number): SearchRow => ({ type, id: '150', label: 'Someone', league, season, score: 1 });
        const hrefs = (season: number) => rankHits([row('player', season), row('team', season)], { players: true, nfl: true, basketball: league }).map((h) => h.href);
        expect(hrefs(first - 1)).toEqual([]);
        expect(hrefs(first)).toContain(at(league, '/players/150', first));
    });
});

describe('jsonResponse', () => {
    test('a JSON body with its content type, the caller\'s headers and status', async () => {
        const res = jsonResponse({ a: 1 }, { 'Cache-Control': 'no-store' }, 400);
        expect(res.status).toBe(400);
        expect(res.headers.get('Content-Type')).toBe('application/json');
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.json()).toEqual({ a: 1 });
        expect(jsonResponse([]).status).toBe(200);
    });
});

describe('searchQuery', () => {
    test.each([
        [null, null], ['a', null], ['  a  ', null], ['x'.repeat(65), null], ['a b', null],
        [' alab ', 'alab'], ['texas a', 'texas'], ['texas a&m', 'texas a&m'],
    ])('%o -> %o', (raw, q) => expect(searchQuery(raw)).toBe(q));
});

describe('GET /api/search', () => {
    const call = async (qs: string, locals: Record<string, unknown> = { }) => {
        const { GET } = await import('../src/pages/api/search');
        const url = new URL(`https://gameonpaper.com/api/search?${qs}`);
        return GET({ url, locals, request: new Request(url) } as any) as Promise<Response>;
    };

    test.each(['q=a', `q=${'x'.repeat(65)}`, 'q=', 'q=alab&league=mlb'])('%s -> [] and no upstream call', async (qs) => {
        const res = await call(qs);
        expect(await res.json()).toEqual([]);
        expect(seen).toHaveLength(0);
    });

    test('an NFL query while the NFL is off -> [] and no upstream call', async () => {
        const res = await call('q=mahomes&league=nfl', { preview: true, flagOverrides: { nfl: false } });
        expect(await res.json()).toEqual([]);
        expect(seen).toHaveLength(0);
    });

    test.each(BASKETBALL_LEAGUES)("a %s query without the league's flag -> [] and no upstream call; with it, its rows", async (league) => {
        const query = { nba: 'lakers', wnba: 'comets', mbb: 'duke', wbb: 'south carolina' }[league];
        respond = () => Response.json(BBALL[`${league}:${query}`]);
        const qs = new URLSearchParams({ q: query, league }).toString();
        const off = await call(qs, { preview: true, flagOverrides: { [league]: false } });
        expect(await off.json()).toEqual([]);
        expect(off.headers.get('Cache-Control')).toBe('no-store');
        expect(seen).toHaveLength(0);
        const hits: { type: string; href: string }[] = await (await call(qs, { preview: true })).json();
        expect(new URL(seen[0].url).searchParams.get('league')).toBe(league);
        expect(new Set(hits.map((h) => h.type))).toContain('team');
        expect(hits.every((h) => h.href.startsWith(`/${league}/`))).toBe(true);
        // the held rows are per league and query, and the flag is read after them
        expect(await (await call(qs, { preview: true, flagOverrides: { [league]: false } })).json()).toEqual([]);
    });

    test('one upstream team row -> 200 with the GOP href', async () => {
        respond = () => Response.json([ALAB[0]]);
        const res = await call('q=alab&league=cfb');
        expect(res.status).toBe(200);
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect(await res.json()).toEqual([{ type: 'team', id: '333', label: 'Alabama', sublabel: 'ALA / SEC', href: '/team/333', logo: 'https://a.espncdn.com/i/teamlogos/ncaa/500/333.png', logoDark: 'https://a.espncdn.com/i/teamlogos/ncaa/500-dark/333.png' }]);
    });

    test('the upstream URL and the bearer token', async () => {
        await call('q=alab&league=cfb');
        expect(seen).toHaveLength(1);
        expect(seen[0].url).toBe('https://data.sportsdataverse.org/v1/search?q=alab&league=cfb&types=team%2Cplayer%2Cgame');
        expect(new Headers(seen[0].init?.headers).get('Authorization')).toBe('Bearer test');
    });

    test('a second request for the same (league, query) is a KV hit; the drops apply per viewer after it', async () => {
        await call('q=alab&league=cfb');
        const res = await call('q=%20ALAB%20&league=cfb', { preview: true, flagOverrides: { 'player-pages': false } });
        expect(seen).toHaveLength(1);
        const hits: { type: string }[] = await res.json();
        expect(hits).toHaveLength(7);
        expect(hits.some((h) => h.type === 'player')).toBe(false);
    });

    test('a KV read failure is a cache miss: the Data API is still asked', async () => {
        kvDown = true;
        expect(await (await call('q=alab&league=cfb')).json()).toHaveLength(8);
        expect(seen).toHaveLength(1);
    });

    test('task navigation can distinguish a failed upstream from a real empty result and retry', async () => {
        const locals = { preview: true, flagOverrides: { 'task-navigation': true } };
        respond = () => Response.json({ detail: 'private' }, { status: 503 });
        const first = await call('q=alab', locals);
        expect(first.headers.get('X-GOP-Search')).toBe('unavailable');
        expect(first.headers.get('cache-control')).toBe('no-store');
        expect(await first.text()).toBe('[]');
        expect(kv.size).toBe(0);
        respond = () => Response.json([]);
        const retry = await call('q=alab', locals);
        expect(retry.headers.has('X-GOP-Search')).toBe(false);
        expect(await retry.text()).toBe('[]');
        expect(seen).toHaveLength(2);
    });

    test('an upstream failure is [], not cached, and its message never reaches the client', async () => {
        respond = () => Response.json({ detail: 'search timed out; narrow the query' }, { status: 503 });
        const res = await call('q=alab&league=cfb');
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('[]');
        expect(res.headers.has('X-GOP-Search')).toBe(false);
        expect(kv.size).toBe(0);
        respond = () => Response.json(ALAB);
        expect(await (await call('q=alab&league=cfb')).json()).toHaveLength(8);
        expect(seen).toHaveLength(2);
    });
});
