import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';

// Play Finder (/pro/plays, 'play-finder', ACC-2026-0373 step 6): who opens it, what a URL may ask, the one bounded read, which
// real plays match, and the page. The plays are the published files' (fixtures/play-finder.json): three Georgia games and two
// Packers games of 2025. The counts below were taken from those rows by a separate script, not by the code under test.
vi.mock('astro:env/server', () => ({
    getSecret: (k: string) => ({ ADMIN_PASS: 'test-secret', PRO_COOKIE_SECRET: 'pro-secret' } as Record<string, string>)[k],
}));
vi.mock('astro:middleware', () => ({ defineMiddleware: (fn: unknown) => fn }));
const rate = vi.hoisted(() => ({ refuse: false, keys: [] as string[] }));
vi.mock('cloudflare:workers', async () => ({
    env: Object.assign((await import('./helpers/memKV')).memEnv, { FINDER_RATE: { limit: async ({ key }: { key: string }) => { rate.keys.push(key); return { success: !rate.refuse }; } } }),
}));
vi.mock('../src/resources/sdv', async (original) => ({
    ...(await original<object>()), requestSDVGraphQL: (await import('./helpers/playFinderAnswers')).answer,
}));
const flags = vi.hoisted(() => ({ off: new Set<string>() }));
vi.mock('../src/utils/features', async (original) => {
    const real = await original<typeof import('../src/utils/features')>();
    return { ...real, isFeatureEnabled: (name: any, locals: any) => !flags.off.has(name) && real.isFeatureEnabled(name, locals) };
});

import { SESSION } from './helpers/memKV';
import { withoutRoot } from './helpers/astroRoot';
import { api, requests, reset } from './helpers/playFinderAnswers';
import { onRequest } from '../src/middleware';
import { mintPreviewCookie, PREVIEW_COOKIE } from '../src/utils/preview';
import { mintProCookie, PRO_COOKIE } from '../src/utils/pro';
import { PLAY_FINDER_DOCUMENT, PLAY_FINDER_GAMES, PLAY_FINDER_PLAYS, teamSeasonPlays } from '../src/features/playFinder/data';
import { findPlays, foldName, fullNames, parsePlayFilter, playersOf, playHref, PLAYER_MAX, type PlayLeague } from '../src/features/playFinder/filters';
import { DOCUMENT as LOAD_DOCUMENT, fault, grade, limitMs } from '../scripts/play-finder-load.mjs';

const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
const plan = (tier: string) => ({ tier, expires, addons: [] } as any);
const viewer = { email: 'coach@example.edu', ...plan('pro') };
const PAGE = '../src/pages/pro/plays.astro';
const GEORGIA = 61, PACKERS = 9, ALABAMA = 333;
const TEAM: Record<PlayLeague, number> = { cfb: GEORGIA, nfl: PACKERS };

beforeEach(async () => {
    flags.off.clear(); reset(); rate.refuse = false; rate.keys.length = 0;
    SESSION.m.clear();
    await SESSION.put('pro:ent:coach@example.edu', JSON.stringify(plan('pro')));
    await SESSION.put('pro:ent:analyst@example.edu', JSON.stringify(plan('analyst')));
    await SESSION.put('pro:ent:plus@example.edu', JSON.stringify(plan('plus')));
});

const parse = (query: string, league: PlayLeague = 'cfb') =>
    parsePlayFilter(new URLSearchParams(query), { league, seasons: [2023, 2024, 2025, 2026], teamIds: [GEORGIA, PACKERS, ALABAMA] });
const find = async (query: string, league: PlayLeague = 'cfb') => {
    const { data } = await teamSeasonPlays(league, 2025, TEAM[league], 2026);
    return findPlays(data, TEAM[league], parse(query, league));
};
const respond = async (query = '', pro: unknown = viewer, locals: object = {}) => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Page } = await import(/* @vite-ignore */ PAGE);
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/pro/plays${query}`), locals: { preview: true, pro, ...locals } as any });
};
const render = async (query = '') => withoutRoot(await (await respond(query)).text());
const text = (html: string) => html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
const part = (html: string, id: string, end: string) => text('<x ' + (html.split(`id="${id}"`)[1] ?? '').split(end)[0]).trim();
const rows = (html: string) => (html.split('id="play-finder-table"')[1] ?? '').split('</table>')[0].split('<tr ').slice(2);

describe('who opens it', () => {
    async function run(path: string, opts: { preview?: boolean; email?: string } = {}) {
        const cookie = [
            opts.preview && `${PREVIEW_COOKIE}=${await mintPreviewCookie('test-secret')}`,
            opts.email && `${PRO_COOKIE}=${await mintProCookie(opts.email, 'pro-secret')}`,
        ].filter(Boolean).join('; ');
        let to: string | undefined = 'never-called';
        const ctx: any = {
            request: new Request(`https://gameonpaper.com${path}`, { headers: cookie ? { cookie } : {} }), locals: {}, cache: { set: () => {} },
            redirect: (l: string, status = 302) => new Response(null, { status, headers: { Location: l } }),
        };
        const res: Response = await (onRequest as any)(ctx, async (t?: string) => { to = t; return new Response('ok'); });
        return { to, location: res.headers.get('Location'), cache: res.headers.get('Cache-Control') };
    }

    test('any Pro plan, with the flag on, and never from a cache', async () => {
        for (const email of ['coach@example.edu', 'analyst@example.edu']) {
            expect(await run('/pro/plays?team=61', { preview: true, email }), email).toEqual({ to: undefined, location: null, cache: 'no-store' });
        }
        expect((await run('/pro/plays', { preview: true })).location).toBe('/pricing');
        expect((await run('/pro/plays', { preview: true, email: 'nobody@example.edu' })).location).toBe('/pricing');
        expect((await run('/pro/plays', { preview: true, email: 'plus@example.edu' })).location, 'Plus is not Pro').toBe('/pricing');
        expect((await run('/pro/plays', { email: viewer.email })).to).toBe('/404');
    });

    test('its own flag off: the 404 for a Pro reader too, and the other Pro pages still open', async () => {
        flags.off.add('play-finder');
        for (const path of ['/pro/plays', '/pro/plays/', '/pro/plays?team=61']) expect((await run(path, { preview: true, email: viewer.email })).to, path).toBe('/404');
        expect((await run('/pro/methodology', { preview: true, email: viewer.email })).to).toBeUndefined();
        await expect(respond('?team=61')).rejects.toThrow(/404/);
        expect(requests).toHaveLength(0);
    });

    test('the page asks again by itself: no plan, no read', async () => {
        const res = await respond('?team=61&season=2025', null);
        expect([res.status, res.headers.get('Location')]).toEqual([302, '/pricing']);
        expect(requests).toHaveLength(0);
    });

    test('the Pro menu has the link only with the flag on, and is otherwise the same', async () => {
        const nav = async () => {
            const container = await AstroContainer.create();
            const { default: ProNav } = await import('../src/components/pro/ProNav.astro');
            return withoutRoot(await container.renderToString(ProNav, { props: { active: 'portal' }, request: new Request('https://gameonpaper.com/pro/portal'), locals: { preview: true, pro: viewer } as any }));
        };
        const on = await nav();
        flags.off.add('play-finder');
        const off = await nav();
        expect(on).toContain('href="/pro/plays"');
        expect(off).not.toContain('/pro/plays');
        expect(on.replace(/\s*<(li|a)[^>]*>\s*(<a[^>]*href="\/pro\/plays"[^>]*>)?\s*Plays\s*<\/a>(\s*<\/li>)?/, '').replace(/\s+/g, '')).toBe(off.replace(/\s+/g, ''));
    });
});

describe('what a URL may ask', () => {
    test('known values pass, anything else is dropped', () => {
        const f = parse('team=61&season=2025&side=def&opp=333&down=3&dist=long&spot=red&score=trail&type=pass&result=td&sort=epa&player=%20Bowers%20&page=2');
        expect(f).toEqual({ league: 'cfb', team: 61, season: 2025, side: 'def', opp: 333, down: '3', dist: 'long', spot: 'red', score: 'trail', type: 'pass', result: 'td', sort: 'epa', player: 'Bowers', page: 2 });
        const junk = parse(`team=61%20OR%201&season=1899&side=x&opp=-4&down=5&dist=0&spot=*&score=1&type=constructor&result=__proto__&sort=drop&page=-1&player=${'a'.repeat(500)}`);
        expect(junk).toEqual({ league: 'cfb', team: null, season: 2026, side: '', opp: null, down: '', dist: '', spot: '', score: '', type: '', result: '', sort: '', player: 'a'.repeat(PLAYER_MAX), page: 1 });
        expect(parse('team=77').team, 'a team outside the list').toBeNull();
    });

    test('a link holds only what is not at its default, and reads back as the same search', () => {
        expect(playHref('/pro/plays', parse(''), 2026)).toBe('/pro/plays');
        for (const query of ['team=61', 'team=61&season=2025&opp=333&side=both&down=3&dist=long&spot=opp&score=close&type=run&player=Nate+Frazier&result=big&sort=wpa&page=3']) {
            const href = playHref('/pro/plays', parse(query), 2026);
            expect(href).toBe(`/pro/plays?${query}`);
        }
    });

    test('names match without accents or punctuation', () => {
        expect(foldName("Ja'Marr  Chasé Jr.")).toBe('jamarr chase jr');
    });
});

describe('the read', () => {
    test('one fixed document with its caps, whatever the filters', async () => {
        await render('?team=61&season=2025');
        await render('?team=61&season=2025&down=3&player=Stockton&sort=epa&page=9999999&opp=333');
        expect(requests).toHaveLength(2);
        for (const r of requests) {
            expect(r.document).toBe(PLAY_FINDER_DOCUMENT);
            expect(r.variables).toEqual({ league: 'CFB', season: 2025, team: '61' });
            expect(r.tables).toEqual([['cfb', 'pbp'], ['cfb', 'schedule']]);
            expect(r.timeoutMs).toBe(20_000);
        }
        expect(PLAY_FINDER_DOCUMENT).toContain(`first: ${PLAY_FINDER_GAMES})`);
        expect(PLAY_FINDER_DOCUMENT).toContain(`plays(first: ${PLAY_FINDER_PLAYS})`);
        expect([...PLAY_FINDER_DOCUMENT.matchAll(/first:/g)]).toHaveLength(2);
        // the API prices games + games x (plays + 1 row to see whether there are more)
        expect(PLAY_FINDER_GAMES * (PLAY_FINDER_PLAYS + 1)).toBeLessThan(20_000);
    });

    test('the load test sends the same document', () => {
        expect(LOAD_DOCUMENT).toBe(PLAY_FINDER_DOCUMENT);
    });

    test('no team, no read', async () => {
        const html = await render('?down=3');
        expect(requests).toHaveLength(0);
        expect(html).toContain('id="play-finder-start"');
        expect(html).not.toContain('id="play-finder-table"');
    });

    test('more plays than the caps hold is a failure, not a short answer', async () => {
        api.cut = true;
        await expect(teamSeasonPlays('cfb', 2025, GEORGIA, 2026)).rejects.toThrow(/past the query's limit/);
        const res = await respond('?team=61&season=2025');
        expect(res.status).toBe(503);
        expect(rows(await res.text())).toHaveLength(0);
    });

    test('the API down, and too many searches', async () => {
        api.down = true;
        const down = await respond('?team=61&season=2025');
        expect([down.status, down.headers.get('Retry-After'), requests.length]).toEqual([503, '60', 1]);
        expect(text(await down.text())).toContain('Search is busy right now. Try again in a minute.');
        reset(); rate.refuse = true;
        const limited = await respond('?team=61&season=2025');
        expect([limited.status, limited.headers.get('Retry-After'), requests.length]).toEqual([429, '60', 0]);
        expect(text(await limited.text())).toContain('Too many searches. Wait a minute and try again.');
        expect(rate.keys.at(-1)).toBe('finder:coach@example.edu');
    });
});

describe('which plays match (real rows)', () => {
    test.each([
        ['', 276], ['side=def', 247], ['side=both', 523], ['down=3', 51], ['down=3&dist=long', 26], ['spot=red', 46],
        ['result=td', 12], ['result=to', 3], ['result=sack', 7], ['score=trail', 152], ['score=up9', 67],
    ])('Georgia 2025, %s', async (query, count) => { expect(await find(query)).toHaveLength(count); });
    test.each([
        ['', 168], ['side=def', 163], ['side=both', 331], ['down=3', 30], ['down=3&dist=long', 14], ['spot=red', 33],
        ['result=td', 5], ['result=to', 1], ['result=sack', 3], ['score=trail', 23], ['score=up9', 35],
    ])('Green Bay 2025, %s', async (query, count) => { expect(await find(query, 'nfl')).toHaveLength(count); });

    test('the score is the one before the play: the tying touchdown was scored from behind', async () => {
        const tying = (found: Awaited<ReturnType<typeof find>>) => found.some(({ play, game }) => game.id === 401752705 && play.number === 177);
        expect(tying(await find('score=trail&result=td'))).toBe(true);
        expect(tying(await find('score=tied&result=td'))).toBe(false);
    });

    test('a sack that ends in a fumble is a sack, whatever its type; a penalty on one is not', async () => {
        const sacks = await find('result=sack');
        expect(sacks.find(({ play, game }) => game.id === 401752705 && play.number === 161)?.play.type).toBe('Fumble Recovery (Opponent)');
        expect(sacks.some(({ play }) => /^penalty/i.test(play.type))).toBe(false);
    });

    test('sorts, opponent and player', async () => {
        const best = await find('sort=epa');
        expect([best[0].game.id, best[0].play.number, best[0].play.epa]).toEqual([401752705, 177, 6.7124]);
        const worst = (await find('sort=epa-low')).map(({ play }) => play.epa).filter((e) => e !== null);
        expect(worst).toEqual([...worst].sort((a, b) => a! - b!));
        expect(new Set((await find('opp=333&side=both')).map(({ game }) => game.id))).toEqual(new Set([401777351]));
        const branch = await find('player=zachariah%20BRANCH');
        expect(branch.length).toBeGreaterThanOrEqual(23);
        expect(branch.every(({ play }) => [play.passer, play.rusher, play.receiver].includes('Zachariah Branch'))).toBe(true);
        expect(await find('player=nobody')).toHaveLength(0);
    });

    test('a shortened name is the player whose full name the team\'s other plays use', async () => {
        const bernard = await find('side=def&player=Germie%20Bernard');
        expect(bernard).toHaveLength(11);
        expect(bernard.find(({ play, game }) => game.id === 401777351 && play.number === 147)?.play).toMatchObject({ offense: ALABAMA });
        const { data } = await teamSeasonPlays('cfb', 2025, GEORGIA, 2026), listed = playersOf(data, GEORGIA, 'def');
        expect(listed).toContain('Germie Bernard');
        expect(listed).not.toContain('G.Bernard');
        const bears = playersOf((await teamSeasonPlays('nfl', 2025, PACKERS, 2026)).data, PACKERS, 'def');
        expect(bears).toEqual(expect.arrayContaining(['Cole Kmet', 'Luther Burden III']));
        expect(bears.filter((n) => /^\p{L}\./u.test(n))).toEqual([]);
    });

    test('a shortened name that fits two players, or none, or another team\'s, stays as it is', async () => {
        const [game] = (await teamSeasonPlays('cfb', 2025, GEORGIA, 2026)).data;
        const row = (offense: number, receiver: string) => ({ ...game.plays[0], offense, passer: null, rusher: null, receiver });
        const full = fullNames([{ ...game, plays: [row(61, 'Jaylen Smith'), row(61, 'Jordan Smith Jr.'), row(61, 'T.J. Moore'), row(61, 'Luther Burden'), row(61, 'Luther Burden III'), row(333, 'Chris Jones')] }]);
        expect(full('J.Smith', 61)).toBe('J.Smith');
        expect(full('Jo.Smith', 61)).toBe('Jordan Smith Jr.');
        expect(full('C.Jones', 61)).toBe('C.Jones');
        expect(full('C.Jones', 333)).toBe('Chris Jones');
        expect(full('T.Moore', 61)).toBe('T.J. Moore');
        expect(full('T.J. Moore', 61)).toBe('T.J. Moore');
        expect(full('L.Burden', 61)).toBe('Luther Burden III');
    });

    test('a sack that ends in a turnover lost yards; a turnover\'s return did not', async () => {
        const lost = await find('result=loss');
        expect(lost.find(({ play, game }) => game.id === 401769073 && play.number === 143)?.play).toMatchObject({ yards: -10, turnover: true });
        const { play, game } = lost.find(({ play }) => !play.turnover && !/sack/i.test(`${play.type} ${play.text}`))!;
        const as = (turnover: boolean) => findPlays([{ ...game, plays: [{ ...play, turnover }] }], GEORGIA, parse('result=loss'));
        expect([as(false).length, as(true).length]).toEqual([1, 0]);
    });

    test('a down never matches a kickoff, and a timeout is never a play', async () => {
        expect((await find('side=both&down=1')).filter(({ play }) => /kickoff/i.test(play.type))).toHaveLength(0);
        expect((await find('side=both', 'nfl')).filter(({ play }) => /timeout|warning/i.test(play.type))).toHaveLength(0);
    });

    test('gained and short of the first down split the snaps that counted', async () => {
        const [first, short] = [await find('down=3&result=first'), await find('down=3&result=short')];
        expect(first.length + short.length).toBeLessThanOrEqual(51);
        expect(first.every(({ play }) => /touchdown/i.test(play.type) || play.yards! >= play.distance!)).toBe(true);
        expect(short.every(({ play }) => play.yards! < play.distance!)).toBe(true);
    });

    test('the name suggestions are the chosen side\'s', async () => {
        const { data } = await teamSeasonPlays('cfb', 2025, GEORGIA, 2026);
        expect(playersOf(data, GEORGIA, '')).toContain('Gunner Stockton');
        expect(playersOf(data, GEORGIA, 'def')).not.toContain('Gunner Stockton');
    });
});

describe('the page', () => {
    test('a play links its game, says where it was, and carries the offense\'s numbers', async () => {
        const answer = await respond('?team=61&season=2025&sort=epa');
        expect(answer.headers.get('X-Robots-Tag')).toBe('noindex');
        const html = withoutRoot(await answer.text());
        expect(html).toContain('data-flag="play-finder"');
        const first = rows(html)[0];
        expect(first).toContain('href="/game/401752705"');
        expect(first).toContain('table-success');
        expect(first).toContain('/year/2025/team/61');
        const words = text('<tr ' + first);
        expect(words).toContain('Wk 3 @ TENN');
        expect(words).toContain('Q4 2:32');
        expect(words).toContain('(4th &amp; 6 at TENN 28)');
        expect(words).toContain('uga 38, TENN 38'); // the site's spelling of 61 (MEME_LIST)
        expect(words).toMatch(/6\.71 11\.3% 32\.9%/);
    });

    test('the season championship on a neutral field is "vs", the postseason goes by its date', async () => {
        const html = text(await render('?team=61&season=2025&side=both&opp=333'));
        expect(html).toContain('Wk 15 vs ALA');
        const bowl = text(await render('?team=61&season=2025&side=both&page=6'));
        expect(bowl).toContain('Jan 1 vs MISS');
    });

    test('NFL links, logos and the overtime clock', async () => {
        const html = await render('?league=nfl&team=9&season=2025&score=tied&page=2');
        expect(html).toContain('href="/nfl/game/401772613"');
        const ot = text(await render('?league=nfl&team=9&season=2025&side=both&page=2'));
        expect(ot).toMatch(/OT 9:51/);
        expect(html).toContain('name="league" value="nfl"');
    });

    test('100 plays a page, and a page past the end is the last one', async () => {
        const one = await render('?team=61&season=2025');
        expect(rows(one)).toHaveLength(100);
        expect(part(one, 'play-finder-summary', '</p>')).toMatch(/276 plays in 3 games, -?\d\.\d\d EPA per play for the offense/);
        expect(part(one, 'play-finder-pages', '</nav>')).toContain('Plays 1 to 100 of 276 Next');
        expect(one).toContain('href="/pro/plays?team=61&amp;season=2025&amp;page=2"');
        const last = await render('?team=61&season=2025&page=50');
        expect(rows(last)).toHaveLength(76);
        expect(part(last, 'play-finder-pages', '</nav>')).toContain('Plays 201 to 276 of 276');
    });

    test('no match, an opponent not played, an earlier answer', async () => {
        expect(part(await render('?team=61&season=2025&player=nobody'), 'play-finder-summary', '</p>')).toContain('No plays match.');
        const other = await render('?team=61&season=2025&opp=130');
        expect(part(other, 'play-finder-summary', '</p>')).toMatch(/did not play Michigan.* in 2025/);
        expect(rows(other)).toHaveLength(0);
        expect(other).toMatch(/<option value="130" selected/);
        api.stale = true;
        expect(await render('?team=61&season=2025')).toContain('id="play-finder-stale"');
    });

    test('nothing typed in the URL reaches the page unescaped', async () => {
        const html = await render('?team=61&season=2025&player=%22%3E%3Cscript%3Ealert(1)%3C/script%3E');
        // the quote is escaped, so the text stays inside the box's value, and it is nowhere else
        expect(html).toContain('value="&quot;><script>alert(1)</script>"');
        expect(html.match(/<script>alert\(1\)/g)).toHaveLength(1);
    });
});

describe('the load test', () => {
    const page = (more: boolean) => ({ hasNextPage: more });
    const answer = (games: unknown[], more = false) => ({ status: 200, body: { data: { games: { nodes: games, pageInfo: page(more) } } } });

    test('an answer that is cut short, refused or empty is a fault', () => {
        const whole = { id: '1', plays: { nodes: [], pageInfo: page(false) } };
        expect(fault(answer([whole]))).toBeNull();
        expect(fault(answer([whole, { id: '2', plays: { nodes: [], pageInfo: page(true) } }]))).toBe('game 2 has more than 300 plays');
        for (const nodes of [undefined, null, {}, [null]]) expect(fault(answer([whole, { id: '2', plays: { nodes, pageInfo: page(false) } }]))).toBe('game 2 has no list of plays');
        expect(fault(answer([null]))).toBe('game 1 has no list of plays');
        expect(fault(answer([whole], true))).toBe('more than 25 games');
        expect(fault(answer([]))).toBe('no games');
        expect(fault({ status: 429, body: null })).toBe('HTTP 429');
        expect(fault({ status: 200, body: { errors: [{ message: 'over the limit' }], data: null } })).toBe('errors: over the limit');
        expect(fault({ status: 200, body: null })).toBe('no games list');
    });

    test('a level passes on whole answers with its slowest inside the limit', () => {
        const results = (ms: number, bad: string | null = null) => Array.from({ length: 10 }, (_, i) => ({ team: i, ms: i === 9 ? ms : 100, bytes: 2048, plays: 1500, fault: i === 0 ? bad : null }));
        expect(grade(1, results(limitMs(1)))).toMatchObject({ pass: true, p50: 100, p95: 2000, maxPlays: 1500, maxKB: 2 });
        expect(grade(1, results(limitMs(1) + 1)).pass).toBe(false);
        expect(grade(5, results(limitMs(5))).pass).toBe(true);
        expect(grade(5, results(200, 'HTTP 500'))).toMatchObject({ pass: false, faults: ['team 0: HTTP 500'] });
    });

    test('its page names the script', () => {
        const doc = readFileSync(new URL('../../docs/play-finder-load-test.md', import.meta.url)).toString();
        expect(doc).toContain('scripts/play-finder-load.mjs');
    });
});
