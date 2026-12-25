/**
 * The live games page (/watch, /nfl/watch, 'football-game-watch'): ESPN's real scoreboards (bowl season with one game on, December 23, 2026;
 * the NFL's Thanksgiving week and 2025 playoffs) and the processor's real games for the last big play.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { withoutRoot } from './helpers/astroRoot';
import type { ESPNScheduleEvent } from '../src/resources/espn';
import type { ProcessedGame } from '../src/resources/python';
import { homeChance, isLive, lastBigPlay, MAX_GAMES, parseWatchPick, watchConferences, watchGames, watchTeams } from '../src/utils/gameWatch';
import { FLAGS } from '../src/utils/features';
import { isPlusGatedPage, plusGatedPageNames } from '../src/utils/plus';
import { liveSlate } from './helpers/liveSlate';

const read = (path: string) => readFileSync(new URL(`./fixtures/${path}`, import.meta.url));
const zipped = (name: string) => JSON.parse(gunzipSync(read(name)).toString());
const board = (name: string) => zipped(`scoreboard-${name}.json.gz`) as ESPNScheduleEvent[];
const BOWLS = JSON.parse(read('cfb/scoreboard-2026-postseason-20261223.json').toString()).content.sbData.events as ESPNScheduleEvent[];
const NFL = board('nfl-2026-w13'), CCG = board('cfb-2026-ccg');
const ids = (games: ESPNScheduleEvent[]) => games.map((g) => String(g.id));
const teamIds = (g: ESPNScheduleEvent) => g.competitions[0].competitors.map((c) => String(c.id));
const pick = (q: string, games: ESPNScheduleEvent[], league: 'cfb' | 'nfl' = 'cfb') => parseWatchPick(new URLSearchParams(q), watchTeams(games, league), watchConferences(games, league, 2026));
const NONE = { teams: [], conference: null };

const reads = vi.hoisted(() => ({ board: null as unknown, copies: {} as Record<string, string | null>, asked: [] as string[] }));
vi.mock('../src/resources/espn', async (orig) => ({
    ...(await orig<typeof import('../src/resources/espn')>()),
    getCurrentScoreboard: async () => { if (!reads.board) throw new Error('ESPN is down'); return reads.board; },
}));
vi.mock('../src/resources/liveCopy', async (orig) => ({
    ...(await orig<typeof import('../src/resources/liveCopy')>()),
    peekLiveCopy: async (league: string, id: string) => { reads.asked.push(`${league} ${id}`); return reads.copies[id] ?? null; },
}));

describe('which games are shown', () => {
    // three of title weekend's games put in progress: 92%, 45% and 70% for the home team
    const [a, b, c] = ids(CCG);
    const spec = (homeWp: number) => ({ homeWp, ball: 'home' as const, text: '1st & 10', redZone: false });
    const slate = liveSlate(CCG, { [a]: spec(0.92), [b]: spec(0.45), [c]: spec(0.7) }) as ESPNScheduleEvent[];

    test('with no pick: the live games, the closest first, then the next kickoffs, six in all', () => {
        const shown = watchGames(slate, NONE);
        expect(shown).toHaveLength(MAX_GAMES);
        expect(ids(shown).slice(0, 3)).toEqual([b, c, a]);
        const kickoffs = shown.slice(3).map((g) => Date.parse(g.date));
        expect(kickoffs).toEqual([...kickoffs].sort((x, y) => x - y));
        expect(shown.slice(3).every((g) => !isLive(g))).toBe(true);
    });
    test("bowl season's real board: the one live game, the two still to come, then the latest finals", () => {
        const shown = watchGames(BOWLS, NONE);
        expect(ids(shown).slice(0, 3)).toEqual(['401874410', '401874411', '401874412']);
        expect(homeChance(shown[0])).toBeCloseTo(0.9497, 4);
        const finals = shown.slice(3);
        expect(finals.every((g) => g.competitions[0].status.type.completed)).toBe(true);
        expect(finals.map((g) => Date.parse(g.date))).toEqual(finals.map((g) => Date.parse(g.date)).sort((x, y) => y - x));
    });
    test('chosen teams keep their order, two that meet share a card, and an unknown or repeated id is dropped', () => {
        const [home, away] = teamIds(CCG[4]), [other] = teamIds(CCG[1]);
        const p = pick(`team=${home}&team=${other}&team=${home}&team=${away}&team=99999999&team=x`, CCG);
        expect(p.teams.map((t) => t.id)).toEqual([home, other, away]);
        expect(ids(watchGames(CCG, p))).toEqual([ids(CCG)[4], ids(CCG)[1]]);
        const all = watchTeams(CCG, 'cfb').map((t) => `team=${t.id}`).join('&');
        expect(pick(all, CCG).teams).toHaveLength(MAX_GAMES);
        // teams win over a conference
        expect(pick(`team=${home}&conference=8`, CCG).conference).toBeNull();
    });
    test("a conference: every game shown has one of its teams, and the NFL's 32 split 16 and 16", () => {
        const sec = watchConferences(CCG, 'cfb', 2026)[0];
        const shown = watchGames(CCG, pick(`conference=${sec.id}`, CCG));
        expect(shown.length).toBeGreaterThan(0);
        for (const g of shown) expect(teamIds(g).some((id) => sec.teams.includes(id))).toBe(true);
        const abbr = new Map(NFL.flatMap((g) => g.competitions[0].competitors.map((c) => [String(c.id), c.team.abbreviation] as const)));
        const [afc, nfc] = watchConferences(NFL, 'nfl', 2026).map((c) => c.teams.map((id) => abbr.get(id)).sort());
        expect(afc).toEqual(['BAL', 'BUF', 'CIN', 'CLE', 'DEN', 'HOU', 'IND', 'JAX', 'KC', 'LAC', 'LV', 'MIA', 'NE', 'NYJ', 'PIT', 'TEN'].filter((t) => [...abbr.values()].includes(t)));
        expect(afc.length + nfc.length).toBe(abbr.size);
        expect(pick('conference=nope', NFL, 'nfl').conference).toBeNull();
    });
});

describe('the last big play', () => {
    const cfb = zipped('game-401729745.json.gz') as ProcessedGame, nfl = zipped('game-401772944-nfl.json.gz') as ProcessedGame;
    const sides = (g: ProcessedGame) => [String(g.teamInfo.home.id), String(g.teamInfo.away.id)] as const;
    test('the latest play that moved the win chance ten points, credited to the team it helped', () => {
        const play = lastBigPlay(cfb.plays, ...sides(cfb))!;
        expect(play).toMatchObject({ period: 3, clock: '5:57' });
        expect(play.text).toContain('Maverick McIvor');
        expect(play.swing).toBeCloseTo(0.129, 3);
        // the offense (2000) lost it, so the other team gained
        expect(play.team).toBe(sides(cfb).find((id) => id !== '2000'));
        const kick = lastBigPlay(nfl.plays, ...sides(nfl))!;
        expect(kick).toMatchObject({ period: 4, clock: '4:30' });
        expect(kick.team).not.toBe('13');
        expect(sides(nfl)).toContain(kick.team);
    });
    test('a timeout is no play, however far the number beside it moved', () => {
        const i = nfl.plays.findIndex((p) => /timeout/i.test(p.type?.text ?? '') && Math.abs(Number(p.winProbability?.added)) >= 0.1);
        expect(i).toBeGreaterThan(0);
        const upTo = lastBigPlay(nfl.plays.slice(0, i + 1), ...sides(nfl));
        expect(upTo?.text).not.toBe(nfl.plays[i].text);
        expect(lastBigPlay([nfl.plays[i]], ...sides(nfl))).toBeNull();
        expect(lastBigPlay([], '1', '2')).toBeNull();
    });
});

describe('the page', () => {
    let container: AstroContainer;
    const Page = { cfb: () => import('../src/pages/watch.astro'), nfl: () => import('../src/pages/nfl/watch.astro') };
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); }, 60_000);
    afterEach(() => { reads.board = null; reads.copies = {}; reads.asked = []; });
    const render = async (league: 'cfb' | 'nfl', query = '') => {
        const res = await container.renderToResponse((await Page[league]()).default, {
            request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/watch${query}`), locals: { preview: true } as App.Locals, partial: false,
        });
        const html = await res.text();
        return { res, html, main: html.slice(html.indexOf('data-flag="football-game-watch"')), games: [...html.matchAll(/href="[^"]*\/game\/(\d+)[^"]*">(?:Stats|Preview)</g)].map((m) => m[1]) };
    };

    test('the live game leads with its score, win chance and big play, and only live games are looked up', async () => {
        reads.board = BOWLS;
        const cfb = zipped('game-401729745.json.gz') as ProcessedGame;
        // the live game's own teams on a real game's plays
        const [home, away] = teamIds(BOWLS.find((g) => String(g.id) === '401874410')!);
        const swap: Record<string, string> = { [String(cfb.teamInfo.home.id)]: home, [String(cfb.teamInfo.away.id)]: away };
        reads.copies['401874410'] = JSON.stringify({ plays: cfb.plays.map((p) => ({ ...p, pos_team: swap[String(p.pos_team)] })) });
        const { html, main, games } = await render('cfb');
        expect(games).toHaveLength(6);
        expect(games[0]).toBe('401874410');
        expect(main).toContain('The closest games right now.');
        expect(reads.asked).toEqual(['cfb 401874410']);
        expect(main).toMatch(/Win chance:<\/strong> [A-Z]+ <span class="numeral">95%/);
        expect(main).toMatch(/Last big play:<\/strong> [^<]*Maverick McIvor/);
        expect(main).toMatch(/\(Q3 5:57, [A-Z]+ \+13%\)/);
        expect(html).toContain('auto-update');
        expect(html).toContain('data-rendered-at');
        expect(withoutRoot(html)).not.toMatch(/undefined|NaN|\[object/);
    });
    test('a live game nobody has open, or a copy that does not parse, has no big play line', async () => {
        reads.board = BOWLS;
        expect((await render('cfb')).main).not.toContain('Last big play:');
        reads.copies['401874410'] = '{';
        const { res, main } = await render('cfb');
        expect(res.status).toBe(200);
        expect(main).not.toContain('Last big play:');
    });
    test('chosen NFL teams: their games, a way to drop each, and no refresh with nothing live', async () => {
        reads.board = NFL;
        const { html, main, games } = await render('nfl', '?team=12&team=9');
        expect(games.length).toBeGreaterThan(0);
        expect(games.length).toBeLessThanOrEqual(2);
        expect(main).toContain('aria-label="Remove Chiefs"');
        expect(main).toMatch(/href="\/nfl\/watch\?team=9"[^>]*aria-label="Remove Chiefs"/);
        expect(main).toContain('id="watch-none-live"');
        expect(main).toContain('The teams you picked.');
        expect((await render('nfl', '?conference=afc')).main).toMatch(/id="watch-lead">AFC games\.</);
        const open = (await render('nfl')).main;
        expect(open).toContain('The next kickoffs, then the latest finals.');
        expect(html).not.toContain('auto-update');
        expect(reads.asked).toEqual([]);
    });
    test('a board with no games, and a board that did not load', async () => {
        reads.board = [];
        const empty = await render('cfb');
        expect(empty.res.status).toBe(200);
        expect(empty.main).toContain('id="watch-empty"');
        reads.board = null;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        const down = await render('cfb');
        expect(down.res.status).toBe(503);
        expect(down.res.headers.get('Retry-After')).toBe('60');
        expect(down.main).toContain('id="watch-unavailable"');
        vi.restoreAllMocks();
    });
    test('it is a Plus page while the flag is on, and the NFL twin needs the NFL', () => {
        expect(FLAGS['football-game-watch']).toBe('preview');
        const all = { preview: true }, without = (flag: string) => ({ preview: true, flagOverrides: { [flag]: false } });
        for (const p of ['/watch', '/watch/', '/nfl/watch']) expect(isPlusGatedPage(p, all), p).toBe(true);
        expect(isPlusGatedPage('/nfl/watch', without('nfl'))).toBe(false);
        for (const p of ['/watch', '/nfl/watch']) expect(isPlusGatedPage(p, without('football-game-watch')), p).toBe(false);
        expect(isPlusGatedPage('/watchlist', all)).toBe(false);
        expect(plusGatedPageNames(() => true).join()).toContain('the live games page');
        expect(plusGatedPageNames((f) => f !== 'football-game-watch').join()).not.toContain('live games');
    });
});
