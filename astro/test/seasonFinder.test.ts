import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { FINDER_PAGE_ROWS, runSeasonFinder } from '../src/features/seasonFinder/data';
import { CONDITION_PARAMS, finderStats, isSearch, parseSeasonFinder, PLAYER_STATS, seasonFinderSearch, sortedBy, TEAM_STATS, type FinderKind, type FinderLeague } from '../src/features/seasonFinder/filters';
import { finderSetup } from '../src/features/seasonFinder/route';
import { keyedRequest } from '../src/utils/cacheKey';
import { isPlusGatedPage, plusGatedPageNames } from '../src/utils/plus';
import { withoutRoot } from './helpers/astroRoot';
import { api, requests } from './helpers/seasonFinderAnswers';

// The season finders (ACC-2026-0373) on real answers of sdv-db's GraphQL API (fixtures/season-finder.json).
const h = vi.hoisted(() => ({ env: {} as Record<string, unknown>, claim: 'ok' as string, refunds: 0 }));
vi.mock('cloudflare:workers', async (orig) => { const real = await orig<any>(); return { ...real, env: new Proxy(real.env, { get: (t, k) => (k in h.env ? h.env[k as string] : t[k]) }) }; });
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<object>()), requestSDVGraphQL: (await import('./helpers/seasonFinderAnswers')).answer }));
vi.mock('../src/resources/plus', async (orig) => ({ ...(await orig<object>()), claimExport: async () => h.claim, refundExport: async () => { h.refunds++; } }));

const parse = (q: string, kind: FinderKind = 'player', league: FinderLeague = 'cfb') => parseSeasonFinder(new URLSearchParams(q), finderSetup(kind, league).options);
const run = (q: string, kind: FinderKind = 'player', league: FinderLeague = 'cfb', limit?: number) =>
    runSeasonFinder(parse(q, kind, league), { kind, league, current: finderSetup(kind, league).current });
beforeEach(() => { requests.length = 0; api.down = false; api.stale = false; h.env = {}; h.claim = 'ok'; h.refunds = 0; });

const CFB_PASS = 'stat1=pass_yards&val1=5400';
const CFB_RB = 'from=2024&to=2024&conference=big-ten&pos=RB&stat1=rush_yards&val1=1200';
const BIG12 = 'from=2010&to=2013&conference=big-12&stat1=pass_yards&val1=3600';
const NFL_TE = 'stat1=rec_yards&val1=1350&from=2018&to=2020&pos=TE';
const CFB_TEAMS = 'from=2019&to=2019&stat1=off_success&val1=50&stat2=def_epa_play&op2=max&val2=0';
const CFB_GAMES = 'from=2019&to=2019&stat1=games&val1=14';
const NFL_NORTH = 'from=2024&to=2024&conference=nfc-north';

describe('the URL', () => {
    test('reads stat rows, the old thresholds, and drops what the page does not offer', () => {
        expect(parse('stat1=pass_yards&val1=4000&stat2=pass_int&op2=max&val2=8').conditions).toEqual([{ stat: 'pass_yards', op: 'min', value: 4000 }, { stat: 'pass_int', op: 'max', value: 8 }]);
        // Season Search's own links keep working
        expect(parse('pass_yards=3000&rush_yards=1000').conditions).toEqual([{ stat: 'pass_yards', op: 'min', value: 3000 }, { stat: 'rush_yards', op: 'min', value: 1000 }]);
        for (const q of ['stat1=nope&val1=1', 'stat1=pass_yards', 'stat1=pass_yards&val1=abc', 'stat1=pass_yards&val1=Infinity', 'val1=5', 'stat1=__proto__&val1=1', 'stat1=constructor&val1=1']) expect(parse(q).conditions, q).toEqual([]);
        const f = parse('from=1980&to=3000&team=999999999&conference=nope&pos=K&sort=nope&dir=sideways');
        expect([f.team, f.conference, f.position]).toEqual([null, null, null]);
        expect(isSearch(f, finderSetup('player', 'cfb').options.seasons)).toBe(false);
        expect(finderSetup('player', 'cfb').options.seasons[0]).toBe(2004);
        expect(finderSetup('team', 'nfl').options.seasons[0]).toBe(2002);
    });

    test('every number a form can send is kept: a 0, an exponent, many digits', () => {
        for (const [raw, value] of [['0', 0], ['-0', 0], ['0.12345', 0.12345], ['1e3', 1000], ['12345678', 12345678], ['.5', 0.5], ['1e300', 1e9], ['1e0005', 1e5], ['5.', 5], ['-99999999999', -1e9]] as const) {
            expect(parse(`stat1=pass_epa&val1=${raw}`).conditions, raw).toEqual([{ stat: 'pass_epa', op: 'min', value }]);
        }
        // a long digit run is read in one pass, not retried from every split
        const start = performance.now();
        expect(parse(`stat1=pass_epa&val1=${'1'.repeat(200_000)}x`).conditions).toEqual([]);
        expect(performance.now() - start).toBeLessThan(1000);
        expect(parse('pass_yards=3000&rush_yards=0').conditions[1]).toEqual({ stat: 'rush_yards', op: 'min', value: 0 });
    });

    test('a search\'s link reads back as the same search', () => {
        for (const [q, kind, league] of [[CFB_PASS, 'player', 'cfb'], [CFB_RB, 'player', 'cfb'], [NFL_TE, 'player', 'nfl'], [CFB_TEAMS, 'team', 'cfb'], [NFL_NORTH, 'team', 'nfl'], [`${CFB_PASS}&sort=season&dir=asc`, 'player', 'cfb']] as const) {
            const { options } = finderSetup(kind, league);
            const f = parse(q, kind, league);
            const link = seasonFinderSearch(f, options);
            expect(parseSeasonFinder(new URLSearchParams(link), options), q).toEqual(f);
            const flipped = sortedBy(f, f.sort, options);
            expect(flipped.dir).not.toBe(f.dir);
            expect(parseSeasonFinder(new URLSearchParams(seasonFinderSearch(flipped, options)), options)).toEqual(flipped);
        }
    });

    test('a team, conference or position alone is not a search', () => {
        const { seasons } = finderSetup('player', 'cfb').options;
        for (const q of ['', 'team=333', 'conference=sec', 'pos=QB', 'sort=rush_yards']) expect(isSearch(parse(q), seasons), q).toBe(false);
        for (const q of [CFB_PASS, 'from=2024', 'to=2010']) expect(isSearch(parse(q), seasons), q).toBe(true);
    });

    test('every stat has its own key, and no key is a parameter the form uses', () => {
        for (const stats of [PLAYER_STATS, TEAM_STATS]) for (const key of Object.keys(stats)) expect([...CONDITION_PARAMS, 'pos', 'team', 'conference', 'from', 'to', 'sort', 'dir']).not.toContain(key);
        expect(finderStats('player', 'cfb')).not.toHaveProperty(Object.keys(PLAYER_STATS).find((k) => PLAYER_STATS[k].nflOnly) ?? 'none');
    });
});

describe('the read', () => {
    test('college passing seasons, highest first, all of them counted', async () => {
        const r = await run(CFB_PASS);
        expect(r.total).toBe(r.rows.length);
        expect(r.rows[0]).toMatchObject({ season: 2021, name: 'Bailey Zappe', games: 14 });
        expect(r.rows[0].values.pass_yards).toBe(5967);
        for (const row of r.rows) expect(row.values.pass_yards).toBeGreaterThanOrEqual(5400);
        expect(requests).toHaveLength(1);
        expect(requests[0].variables).toMatchObject({ league: 'CFB', first: FINDER_PAGE_ROWS, count: true, after: null });
        // the season in progress is in range: held 6 hours
        expect(requests[0].cacheTTL).toBe(6 * 3600);
    });

    test('a position and conference search keeps only that season\'s members at that position', async () => {
        const r = await run(CFB_RB);
        // one read: the API does the filtering, over every season there is
        expect(requests).toHaveLength(1);
        expect(requests[0].variables).toMatchObject({ first: FINDER_PAGE_ROWS, count: true, filter: { position: { eq: 'RB' }, conference: { in: ['Big Ten'] } } });
        expect(requests[0].tables).toEqual([['cfb', 'player_seasons_wide'], ['cfb', 'rosters'], ['cfb', 'team_summaries']]);
        expect(r.rows.map((x) => x.name)).toEqual(['Kaleb Johnson', 'Kyle Monangai', 'Jordan James']);
        expect(r.total).toBe(r.rows.length);
        for (const row of r.rows) {
            expect(row.position).toBe('RB');
            expect(row.season).toBe(2024);
            expect(row.values.rush_yards).toBeGreaterThanOrEqual(1200);
        }
        expect(requests[0].cacheTTL).toBe(7 * 24 * 3600);
    });

    test('the count is of every season that matches, not of the rows on the page', async () => {
        const real = (await import('./helpers/seasonFinderAnswers')).answer;
        const spy = vi.spyOn(await import('../src/resources/sdv'), 'requestSDVGraphQL').mockImplementation(async (doc: string, vars: any, options: any) => {
            const { data } = await real(doc, vars, options) as any;
            return { data: { ...data, total: 510, endCursor: 'c1' }, stale: false } as any;
        });
        try {
            const r = await run(CFB_RB);
            expect([r.rows.length, r.total]).toEqual([3, 510]);
            expect(spy).toHaveBeenCalledTimes(1);
        } finally { spy.mockRestore(); }
    });

    test('a conference is the one the team was in that season', async () => {
        const r = await run(BIG12);
        // Johnny Manziel's 2012 and 2013 were at Texas A&M, a Big 12 member to 2011
        expect(r.rows.map((x) => x.name)).toContain('Ryan Tannehill');
        expect(r.rows.map((x) => x.name)).not.toContain('Johnny Manziel');
        for (const row of r.rows) if (row.teamId === 245 || row.teamId === 142) expect(row.season).toBeLessThan(2012);
    });

    test('NFL tight ends', async () => {
        const r = await run(NFL_TE, 'player', 'nfl');
        expect(r.rows.map((x) => [x.name, x.season, x.values.rec_yards])).toEqual([['Travis Kelce', 2020, 1416], ['George Kittle', 2018, 1377]]);
    });

    test('team seasons: a percentage in the URL is a share in the query', async () => {
        const r = await run(CFB_TEAMS, 'team');
        expect(JSON.stringify(requests[0].variables.filter)).toContain('0.5');
        expect(r.rows.length).toBeGreaterThan(1);
        for (const row of r.rows) { expect(row.values.off_success!).toBeGreaterThanOrEqual(0.5); expect(row.values.def_epa_play!).toBeLessThanOrEqual(0); }
        const north = await run(NFL_NORTH, 'team', 'nfl');
        expect(north.rows.map((x) => x.name).sort()).toEqual(['Chicago Bears', 'Detroit Lions', 'Green Bay Packers', 'Minnesota Vikings']);
        expect(new Set(north.rows.map((x) => x.conference))).toEqual(new Set(['NFC North']));
    });
});

const PAGES = {
    'player/cfb': ['/search/seasons', '../src/pages/search/seasons.astro'], 'player/nfl': ['/nfl/search/seasons', '../src/pages/nfl/search/seasons.astro'],
    'team/cfb': ['/search/team-seasons', '../src/pages/search/team-seasons.astro'], 'team/nfl': ['/nfl/search/team-seasons', '../src/pages/nfl/search/team-seasons.astro'],
} as const;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function page(which: keyof typeof PAGES, query = '', locals: object = {}) {
    const [path, file] = PAGES[which];
    const { default: Page } = await import(/* @vite-ignore */ file);
    const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}${query && `?${query}`}`), locals: { preview: true, ...locals } as any });
    return { status: res.status, headers: res.headers, html: await res.text() };
}
const main = (html: string) => html.slice(html.indexOf('data-flag="'), html.indexOf('id="season-finder-method"') + 1200);
const rowsOf = (html: string) => main(html).split('<tr').filter((r) => r.includes('<td'));

describe('the pages', () => {
    test('the bare form reads nothing', async () => {
        for (const which of Object.keys(PAGES) as (keyof typeof PAGES)[]) {
            const { html, status } = await page(which);
            expect(status).toBe(200);
            expect(html, which).toContain(`action="${PAGES[which][0]}"`);
            expect(html).toContain('id="season-finder-start"');
            expect(html).not.toContain('id="season-finder-table"');
            expect(withoutRoot(html)).not.toMatch(/undefined|NaN|\[object/);
        }
        expect(requests).toHaveLength(0);
    }, 60_000);

    test('the finder carries an admin\'s overrides along, and nobody else\'s', async () => {
        const finder = async (locals: object) => { const { html } = await page('team/cfb', 'admin_view=preview', locals); return html.slice(html.indexOf('data-flag="team-season-finder"'), html.indexOf('id="season-finder-method"')); };
        expect(await finder({ adminAuthed: true })).toContain('admin_view=preview');
        expect(await finder({})).not.toContain('admin_view');
    }, 60_000);

    test('a search shows its rows, its words and its form', async () => {
        const { html } = await page('player/cfb', CFB_PASS);
        const rows = rowsOf(html);
        expect(rows[0]).toContain('Bailey Zappe');
        expect(rows[0]).toContain('5,967');
        expect(rows[0]).toMatch(/href="\/year\/2021\/team\/98"/);
        expect(html).toMatch(new RegExp(`<span class="fw-bold numeral">${rows.length}</span> player seasons with Pass Yds at least 5,400, 2004 to \\d{4}, highest Pass Yds first\\.`));
        expect(html).toMatch(/<option value="pass_yards" selected/);
        expect(html).toMatch(/name="val1"[^>]*value="5400"/);
        expect(html.match(/aria-sort="descending"/g)).toHaveLength(1);
        expect(withoutRoot(html)).not.toMatch(/undefined|NaN|\[object/);
        // the example links are not shown over a result, and a viewer without Plus gets no download link
        expect(html).not.toContain('id="season-finder-start"');
        expect(html).not.toContain('season-finder-csv');
        expect((await page('player/cfb', CFB_PASS, { plus: { email: 'a@example.com' } })).html).toContain('href="/plus/export/cfb/player-seasons.csv?');
    }, 60_000);

    test('what was searched comes right after the name, and every cell is under its heading', async () => {
        const text = (cell: string) => cell.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
        for (const [which, query, first] of [['player/cfb', CFB_PASS, ['Player', 'Season', 'Team', 'Pass Yds', 'Pos', 'Games']], ['team/nfl', NFL_NORTH, ['Team', 'Season', 'Division', 'Games']], ['team/cfb', CFB_GAMES, ['Team', 'Season', 'Games', 'Conference']]] as const) {
            const { html } = await page(which, query);
            const table = html.slice(html.indexOf('id="season-finder-table"'));
            const heads = [...table.slice(0, table.indexOf('</thead>')).matchAll(/<th[ >].*?<\/th>/gs)].map((m) => text(m[0].slice(m[0].indexOf('>') + 1)));
            const at = (label: string) => heads.indexOf(label);
            expect(heads.filter((h) => (first as readonly string[]).includes(h))).toEqual(first);
            for (const row of rowsOf(html)) {
                const cells = [...row.matchAll(/<td[ >].*?<\/td>/gs)].map((m) => text(m[0].slice(m[0].indexOf('>') + 1)));
                expect(cells).toHaveLength(heads.length);
                expect(cells[at('Season')]).toMatch(/^20\d\d$/);
                expect(cells[at('Games')]).toMatch(/^\d{1,2}$/);
                if (which === 'player/cfb') { expect(cells[at('Pass Yds')]).toMatch(/^5,\d{3}$/); expect(cells[at('Pos')]).toMatch(/^(QB|—)$/); expect(at('Pass Yds')).toBe(3); }
                else if (which === 'team/nfl') expect(cells[at('Division')]).toBe('NFC North');
                else { expect(Number(cells[at('Games')])).toBeGreaterThanOrEqual(14); expect(cells[at('Conference')]).not.toMatch(/^\d/); }
            }
        }
    }, 60_000);

    test('percentages print as percentages; teams link to their season', async () => {
        const { html } = await page('team/cfb', CFB_TEAMS);
        // a phone gets the abbreviation
        expect(rowsOf(html)[0]).toMatch(/d-none d-sm-inline"[^>]*>[^<]+<\/span><span class="d-sm-none"[^>]*>[A-Z&]{2,5}</);
        expect(rowsOf(html)[0]).toMatch(/fw-bold[^>]*>5\d\.\d%</);
        expect(html).toMatch(/href="\/year\/2019\/team\/\d+"/);
        const nfl = await page('team/nfl', NFL_NORTH);
        expect(rowsOf(nfl.html)).toHaveLength(4);
        expect(nfl.html).toContain('NFC North');
        expect(nfl.html).toContain('regular season games');
    }, 60_000);

    test('college positions before 2014 come with a warning', async () => {
        expect((await page('player/cfb', CFB_RB)).html).not.toContain('season-finder-positions');
        expect((await page('player/cfb', 'from=2010&to=2010&pos=QB&stat1=pass_yards&val1=4500')).html).toContain('season-finder-positions');
    }, 60_000);

    test('no match says so', async () => {
        const { html, status } = await page('player/cfb', 'stat1=pass_yards&val1=9000');
        expect(status).toBe(200);
        expect(html).toContain('No player season matches with Pass Yds at least 9,000');
    }, 60_000);

    test('the API down: the form, a note and a 503; an earlier answer: the rows and a note', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        api.down = true;
        const down = await page('player/cfb', CFB_PASS);
        expect(down.status).toBe(503);
        expect(down.headers.get('retry-after')).toBe('60');
        expect(down.html).toContain('Search is busy right now.');
        expect(down.html).toMatch(/name="val1"[^>]*value="5400"/);
        api.down = false; api.stale = true;
        const stale = await page('player/cfb', CFB_PASS);
        expect(stale.status).toBe(200);
        expect(stale.html).toContain('id="season-finder-stale"');
        expect(rowsOf(stale.html).length).toBeGreaterThan(2);
    }, 60_000);

    test('over the search limit: 429 and no read, per subscriber', async () => {
        const keys: string[] = [];
        h.env.FINDER_RATE = { limit: async ({ key }: { key: string }) => { keys.push(key); return { success: false }; } };
        const r = await page('player/cfb', CFB_PASS, { plus: { email: 'a@example.com' } });
        expect(r.status).toBe(429);
        expect(r.html).toContain('Too many searches.');
        expect(requests).toHaveLength(0);
        expect(keys).toEqual(['finder:a@example.com']);
        expect((await page('player/cfb')).status).toBe(200);
        expect(keys).toHaveLength(1);
    }, 60_000);

    test('both finders are Plus pages, each only under its own flag', () => {
        const on = { preview: true } as any;
        const off = (flag: string) => ({ preview: true, flagOverrides: { [flag]: false } }) as any;
        for (const lg of ['', '/nfl']) {
            expect(isPlusGatedPage(`${lg}/search/team-seasons`, on)).toBe(true);
            expect(isPlusGatedPage(`${lg}/search/team-seasons`, off('team-season-finder'))).toBe(false);
            expect(isPlusGatedPage(`${lg}/search/seasons`, on)).toBe(true);
            // Season Search is on Plus with or without v2
            expect(isPlusGatedPage(`${lg}/search/seasons`, off('season-finder-v2'))).toBe(true);
        }
        expect(plusGatedPageNames(() => true)).toEqual(expect.arrayContaining(['the Season Finder', 'the Team Season Finder']));
        const without = plusGatedPageNames((f) => f === 'stat-search');
        expect(without).toContain('Season Search');
        expect(without.join()).not.toContain('Season Finder');
    });

    test('every parameter of a search is in the page\'s cache key', () => {
        for (const path of ['/search/seasons', '/nfl/search/seasons', '/search/team-seasons', '/nfl/search/team-seasons']) {
            for (const q of [...CONDITION_PARAMS, 'team', 'conference', 'from', 'to', 'sort', 'dir', ...(path.includes('team-') ? [] : ['pos', 'pass_yards'])]) {
                expect(new URL(keyedRequest(new Request(`https://gameonpaper.com${path}?${q}=1`)).url).search, `${path} ${q}`).toBe(`?${q}=1`);
            }
            expect(new URL(keyedRequest(new Request(`https://gameonpaper.com${path}?junk=1`)).url).search).toBe('');
        }
    });

    test('flags off: Season Search as it was, and no team page', async () => {
        const off = { flagOverrides: { 'season-finder-v2': false, 'team-season-finder': false } };
        const { html } = await page('player/cfb', '', off);
        expect(html).not.toContain('season-finder');
        expect(html).not.toContain('team-seasons');
        // it hands the request to the site's 404, which a lone container has no route for
        for (const which of ['team/cfb', 'team/nfl'] as const) await expect(page(which, '', off)).rejects.toThrow('/404');
    }, 60_000);
});

describe('the download', () => {
    const get = async (kind: FinderKind, league: string, query: string, locals: object = { preview: true, plus: { email: 'a@example.com' } }, method = 'GET') => {
        const { GET } = kind === 'player' ? await import('../src/pages/plus/export/[league]/player-seasons.csv') : await import('../src/pages/plus/export/[league]/team-seasons.csv');
        const url = new URL(`https://gameonpaper.com/plus/export/${league}/${kind}-seasons.csv?${query}`);
        const res = await GET({ params: { league }, locals, url, request: new Request(url, { method }) } as any) as Response;
        return { status: res.status, headers: res.headers, text: await res.text() };
    };

    test.each([['cfb', CFB_TEAMS], ['nfl', NFL_NORTH]] as const)('%s overall Havoc remains a paid, uncached file even when the board is free', async (league, query) => {
        const guest = await get('team', league, query, { preview: true });
        expect([guest.status, guest.headers.get('cache-control')]).toEqual([403, 'no-store']);
        expect(requests).toHaveLength(0);
        const data = await run(query, 'team', league);
        // The complete four-team NFL capture uses the page's 200-row request.
        // Replay the same rows and variables except for page size and total count.
        const recorded = await import('./helpers/seasonFinderAnswers');
        const sdv = await import('../src/resources/sdv');
        const download = async () => {
            if (league === 'nfl') vi.spyOn(sdv, 'requestSDVGraphQL').mockImplementationOnce((doc, vars, options) => {
                expect([vars.first, vars.count]).toEqual([1000, false]);
                return recorded.answer(doc, { ...vars, first: FINDER_PAGE_ROWS, count: true }, options);
            });
            return get('team', league, query);
        };
        const file = await download();
        expect([file.status, file.headers.get('cache-control')]).toEqual([200, 'no-store']);
        const [header, ...lines] = file.text.trim().split(/\r?\n/).map(row => row.split(','));
        expect(lines).toHaveLength(league === 'cfb' ? 2 : 4);
        for (const [i, row] of data.rows.entries()) {
            expect(lines[i][1]).toBe(String(row.teamId));
            for (const side of ['off', 'def']) {
                const key = side + '_havoc';
                expect(Number(lines[i][header.indexOf(key + '_pct')])).toBeCloseTo(row.values[key]! * 100, 8);
            }
        }
        api.stale = true;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const stale = await download();
        expect([stale.status, stale.headers.get('cache-control'), h.refunds]).toEqual([503, 'no-store', 1]);
    });

    test('every stat of every row, a rate as a percentage', async () => {
        const r = await get('team', 'cfb', CFB_TEAMS);
        expect(r.status).toBe(200);
        expect(r.headers.get('cache-control')).toBe('no-store');
        expect(r.headers.get('content-disposition')).toBe('attachment; filename="gop-cfb-team-seasons.csv"');
        const [head, ...rows] = r.text.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => l.split(','));
        expect(head.slice(0, 6)).toEqual(['season', 'team_id', 'team_name', 'team', 'conference', 'games']);
        expect(head).toHaveLength(6 + Object.keys(finderStats('team', 'cfb')).filter((k) => k !== 'games').length);
        expect(new Set(head).size).toBe(head.length);
        const at = head.indexOf('off_success_pct');
        for (const row of rows) { expect(row).toHaveLength(head.length); expect(Number(row[at])).toBeGreaterThanOrEqual(50); }
        expect(requests[0].variables.first).toBe(1000);
    });

    test('refused, over a limit, or empty: a reason, and the day\'s file comes back', async () => {
        expect((await get('player', 'cfb', CFB_PASS, { preview: true })).status).toBe(403);
        expect((await get('player', 'nba', CFB_PASS)).status).toBe(404);
        expect((await get('player', 'cfb', CFB_PASS, { plus: { email: 'a@example.com' } })).status).toBe(404);
        expect((await get('player', 'cfb', 'team=333')).status).toBe(400);
        h.claim = 'over';
        expect((await get('player', 'cfb', CFB_PASS)).status).toBe(429);
        h.claim = 'ok';
        expect(h.refunds).toBe(0);
        expect((await get('player', 'cfb', 'stat1=pass_yards&val1=9000')).status).toBe(404);
        expect(h.refunds).toBe(1);
        vi.spyOn(console, 'error').mockImplementation(() => {});
        api.down = true;
        expect((await get('player', 'cfb', CFB_PASS)).status).toBe(503);
        expect(h.refunds).toBe(2);
        h.env.FINDER_RATE = { limit: async () => ({ success: false }) };
        expect((await get('player', 'cfb', CFB_PASS)).status).toBe(429);
    });

    const stream = async (signal: AbortSignal) => {
        const { GET } = await import('../src/pages/plus/export/[league]/team-seasons.csv');
        const url = new URL('https://gameonpaper.com/plus/export/cfb/team-seasons.csv?' + CFB_TEAMS);
        return await GET({ params: { league: 'cfb' }, url, locals: { preview: true, plus: { email: 'a@example.com' } },
            request: new Request(url, { signal }) } as any) as Response;
    };

    test('disconnecting before or during the limiter never debits a file', async ({ onTestFinished }) => {
        const claim = vi.spyOn(await import('../src/resources/plus'), 'claimExport');
        onTestFinished(() => claim.mockRestore());
        const controller = new AbortController();
        h.env.FINDER_RATE = { limit: async () => { controller.abort(); return { success: true }; } };
        for (const signal of [AbortSignal.abort(), controller.signal]) {
            const response = await stream(signal);
            expect(response.status).toBe(499);
            expect(response.body).toBeNull();
        }
        expect(claim).not.toHaveBeenCalled();
        expect(requests).toHaveLength(0);
    });

    test('uncertain claim is retryable without opening data or refunding an unconfirmed debit', async ({ onTestFinished }) => {
        const claim = vi.spyOn(await import('../src/resources/plus'), 'claimExport').mockRejectedValueOnce(new Error('timeout'));
        onTestFinished(() => claim.mockRestore());
        const res = await stream(new AbortController().signal);
        expect(res.status).toBe(503);
        expect(res.headers.get('Retry-After')).toBe('30');
        expect(res.headers.get('Cache-Control')).toBe('no-store');
        expect([requests.length, h.refunds]).toEqual([0, 0]);
    });

    test('a confirmed debit released after disconnect never opens the first page', async ({ onTestFinished }) => {
        const controller = new AbortController();
        const claim = vi.spyOn(await import('../src/resources/plus'), 'claimExport').mockImplementationOnce(async () => {
            controller.abort();
            return 'ok' as const;
        });
        onTestFinished(() => claim.mockRestore());
        expect((await stream(controller.signal)).status).toBe(499);
        expect([requests.length, h.refunds]).toEqual([0, 1]);
    });

    test('disconnect while the first real page loads releases exactly one file', async ({ onTestFinished }) => {
        const controller = new AbortController();
        const { answer } = await import('./helpers/seasonFinderAnswers');
        const page = vi.spyOn(await import('../src/resources/sdv'), 'requestSDVGraphQL').mockImplementationOnce(async (...args) => {
            const response = await answer(...args);
            controller.abort();
            return response;
        });
        onTestFinished(() => page.mockRestore());
        expect((await stream(controller.signal)).status).toBe(499);
        expect([requests.length, h.refunds]).toEqual([1, 1]);
    });

    test('cancelling during a pending second page cannot manufacture a refund after receiving bytes', async ({ onTestFinished }) => {
        const { answer } = await import('./helpers/seasonFinderAnswers');
        let unblock!: () => void;
        const waiting = new Promise<void>((resolve) => { unblock = resolve; });
        const page = vi.spyOn(await import('../src/resources/sdv'), 'requestSDVGraphQL')
            .mockImplementationOnce(async (doc, vars, opts) => {
                const got = await answer(doc, vars, opts) as any;
                return { ...got, data: { ...got.data, endCursor: 'next' } };
            }).mockImplementationOnce(async () => { await waiting; throw new Error('interrupted'); });
        onTestFinished(() => { page.mockRestore(); });
        const reader = (await stream(new AbortController().signal)).body!.getReader();
        expect((await reader.read()).value!.length).toBeGreaterThan(0);
        await vi.waitFor(() => expect(page).toHaveBeenCalledTimes(2));
        const cancelled = reader.cancel();
        unblock();
        await cancelled;
        expect(h.refunds).toBe(0);
    });

    test('a HEAD reads nothing and spends no file', async () => {
        h.claim = 'over';
        const r = await get('player', 'cfb', CFB_PASS, undefined, 'HEAD');
        expect([r.status, r.text, r.headers.get('content-type')]).toEqual([200, '', 'text/csv; charset=utf-8']);
        expect(requests).toHaveLength(0);
        expect((await get('player', 'cfb', CFB_PASS, { preview: true }, 'HEAD')).status).toBe(403);
    });

    test('an earlier answer is not saved as a file', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        api.stale = true;
        const old = await get('team', 'cfb', CFB_TEAMS);
        expect([old.status, old.text]).toEqual([503, 'Search is unavailable right now. Try again in a minute.']);
        expect(h.refunds).toBe(1);
        api.stale = false;
    });

    test('every page of the answer is in the file; one that fails part way is a failed download', async () => {
        const recorded = await import('./helpers/seasonFinderAnswers');
        const real = recorded.answer;
        // the recorded answer on each page, its games the page's number: thousands of seasons are too many to keep
        let pages = 3, fail: 'no' | 'down' | 'stale' | 'stuck' | 'cycle' = 'no';
        const cursors: unknown[] = [];
        const paged = vi.spyOn(await import('../src/resources/sdv'), 'requestSDVGraphQL').mockImplementation(async (doc: string, vars: any, options: any) => {
            cursors.push(vars.after);
            const last = cursors.length === pages;
            if ((last && fail === 'down') || cursors.length > 5) throw new Error('HTTP 503');
            const { data } = await real(doc, { ...vars, after: null }, options) as any;
            const nodes = data.nodes.map((n: any) => ({ ...n, games: cursors.length }));
            const endCursor = fail === 'stuck' || (fail === 'cycle' && last) ? 'c1' : last ? null : `c${cursors.length}`;
            return { data: { ...data, nodes, endCursor }, stale: last && fail === 'stale' } as any;
        });
        try {
            const r = await get('team', 'cfb', CFB_TEAMS);
            const lines = r.text.trim().split('\r\n');
            expect(cursors).toEqual([null, 'c1', 'c2']);
            expect(lines.filter((l) => l.startsWith('season,'))).toHaveLength(1);
            // each page's own two rows, once, in order
            const at = lines[0].split(',').indexOf('games');
            expect(lines.slice(1).map((l) => l.split(',')[at])).toEqual(['1', '1', '2', '2', '3', '3']);
            expect(r.headers.get('content-disposition')).toBe('attachment; filename="gop-cfb-team-seasons.csv"');
            expect(h.refunds).toBe(0);
            vi.spyOn(console, 'error').mockImplementation(() => {});
            for (const how of ['down', 'stale', 'stuck', 'cycle'] as const) {
                fail = how; cursors.length = 0; h.refunds = 0;
                await expect(get('team', 'cfb', CFB_TEAMS), how).rejects.toThrow();
                expect(h.refunds, how).toBe(1);
                if (how === 'cycle') expect(cursors).toEqual([null, 'c1', 'c2']);
                if (how === 'stuck') expect(cursors).toEqual([null, 'c1']);
            }
        } finally { paged.mockRestore(); }
    });
});
