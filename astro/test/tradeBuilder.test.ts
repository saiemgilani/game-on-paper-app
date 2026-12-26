// The trade builder ('bball-trade-builder', ACC-2026-0426) on the real NBA ratings and minutes of December 23, 2026 (fixtures/README.md:
// teams-tonight.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const F = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/teams-tonight.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ latest: vi.fn(), from: vi.fn() }));
vi.mock('../src/resources/currentImpact', async (orig) => ({ ...(await orig<typeof import('../src/resources/currentImpact')>()), retrieveLatestImpact: (...a: unknown[]) => sdv.latest(...a) }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.from(...a) }));
import { MOST_MOVED, tradeBuilder, winPace, WINS_RECORD } from '../src/utils/tradeBuilder';
import { averageTeam, rosters, teamRating, teamsTonight } from '../src/utils/teamTonight';
import { teamById } from '../src/nba/data/teams';
import { bballOnly } from './helpers/flags';
import { withoutRoot } from './helpers/astroRoot';

const plain = (html: string) => html.replace(/&(?:amp|#38);/g, '&');

const TEAMS = rosters(F.now, F.minutes);
const id = (code: string) => [...TEAMS.keys()].find((t) => teamById(t)?.tricode === code)!;
const [BOS, LAL] = [id('BOS'), id('LAL')];
const busiest = (team: number) => [...TEAMS.get(team)!].sort((a, b) => b.minutes - a.minutes)[0];

describe('the win pace', () => {
    test('an average team wins 41 of 82; the fitted worth of a point; never under 0 or over 82', () => {
        expect(winPace(0)).toBe(41);
        expect(winPace(5) - winPace(0)).toBeCloseTo(82 * 0.0222 * 5, 9);
        expect([winPace(-60), winPace(60)]).toEqual([0, 82]);
        // the gate the fit was held to: closer than calling every team average
        expect(WINS_RECORD.miss).toBeLessThan(WINS_RECORD.evenMiss);
    });
    test('the 30 teams average 41 wins and a rating of 0, on Teams Tonight too', () => {
        const all = [...TEAMS.keys()].map((t) => tradeBuilder(TEAMS, t, t === BOS ? LAL : BOS, [], [])!.teams[0]);
        expect(all).toHaveLength(30);
        expect(all.reduce((n, t) => n + t.before.rating, 0)).toBeCloseTo(0, 9);
        expect(all.reduce((n, t) => n + t.before.wins, 0) / 30).toBeCloseTo(41, 9);
        const board = teamsTonight(F.now, F.minutes, [], F.ids);
        for (const t of all) expect(board.find((l) => l.teamId === t.id)!.full).toBeCloseTo(t.before.rating, 9);
    });
});

describe('a trade', () => {
    test('nobody moved: after is before', () => {
        for (const t of tradeBuilder(TEAMS, BOS, LAL, [], [])!.teams) expect(t.after).toEqual(t.before);
    });
    test('one for one: each side is its own players with the swap, and trading back restores both', () => {
        const [a, b] = [busiest(BOS), busiest(LAL)];
        const { teams: [bos, lal] } = tradeBuilder(TEAMS, BOS, LAL, [a.id], [b.id])!;
        const average = averageTeam(TEAMS);
        expect(bos.after!.rating).toBeCloseTo(teamRating([...TEAMS.get(BOS)!.filter((p) => p !== a), b])! - average, 9);
        expect(lal.after!.rating).toBeCloseTo(teamRating([...TEAMS.get(LAL)!.filter((p) => p !== b), a])! - average, 9);
        expect(bos.players.filter((p) => p.gone).map((p) => p.id)).toEqual([a.id]);
        expect(bos.players.filter((p) => p.added).map((p) => p.id)).toEqual([b.id]);
        // the same trade asked from the other side
        const back = tradeBuilder(TEAMS, LAL, BOS, [b.id], [a.id])!;
        expect(back.teams.map((t) => t.after)).toEqual([lal.after, bos.after]);
    });
    test('a player who is not on the sending team is dropped; too few left is null', () => {
        expect(tradeBuilder(TEAMS, BOS, LAL, [busiest(LAL).id, 999], [])!.send).toEqual([]);
        const all = TEAMS.get(BOS)!.map((p) => p.id);
        const { teams: [bos, lal] } = tradeBuilder(TEAMS, BOS, LAL, all.slice(0, all.length - 6), [])!;
        expect(bos.after).toBeNull();
        expect(lal.after).not.toBeNull();
        expect(tradeBuilder(new Map(), BOS, LAL, [], [])).toBeNull();
    });
});

describe('/nba/teams/trade', () => {
    let container: AstroContainer;
    const ON = bballOnly('bball-trade-builder', 'bball-current-impact');
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => {
        sdv.latest.mockReset().mockResolvedValue({ asOf: '2026-12-23', rows: F.now });
        sdv.from.mockReset().mockResolvedValue(F.minutes);
    });
    const section = (html: string) => html.slice(html.indexOf('data-flag="bball-trade-builder"'), html.indexOf('<script', html.indexOf('data-flag=')));
    const page = async (query = '', flagOverrides: Record<string, boolean> = ON) => {
        const { default: Page } = await import('../src/pages/nba/teams/trade.astro');
        return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/teams/trade${query}`), locals: { preview: true, flagOverrides } as any });
    };
    const cells = (html: string, team: number) => [...html.match(new RegExp(`<tr data-team="${team}"[\\s\\S]*?</tr>`))![0].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]);
    test('bare: the two strongest teams, no trade yet', async () => {
        const html = await (await page()).text();
        const top = teamsTonight(F.now, F.minutes, [], F.ids).slice(0, 2).map((l) => l.teamId);
        expect([...html.matchAll(/data-roster="(\d+)"/g)].map((m) => Number(m[1]))).toEqual(top);
        expect(html).toContain('id="trade-builder-empty"');
        expect(cells(html, top[0]).filter((c) => c === '—')).toHaveLength(4);
        expect(withoutRoot(section(html))).not.toMatch(/NaN|undefined|null/);
    });
    test('a trade in the link: the numbers, the players marked, links that undo it', async () => {
        const [a, b] = [busiest(BOS), busiest(LAL)];
        const res = await page(`?team=BOS&with=LAL&send=${a.id}&get=${b.id}`), html = plain(await res.text());
        expect(res.headers.get('X-Robots-Tag')).toBe('noindex');
        const { teams: [bos] } = tradeBuilder(TEAMS, BOS, LAL, [a.id], [b.id])!;
        const c = cells(html, BOS);
        expect(c.slice(3, 5)).toEqual([bos.before.wins, bos.after!.wins].map((w) => String(Math.round(w))));
        expect(c).not.toContain('—');
        // each Change is the difference of the two numbers printed
        for (const k of [0, 3]) expect(Number(c[k + 2])).toBeCloseTo(Number(c[k + 1]) - Number(c[k]), 6);
        const row = html.match(new RegExp(`<tr data-player="${a.id}"[\\s\\S]*?</tr>`))![0];
        expect(row).toContain('text-decoration-line-through');
        expect(row).toContain(`href="/nba/teams/trade?team=BOS&with=LAL&get=${b.id}"`);
        expect(html).toContain('id="trade-builder-reset"');
        expect(html).not.toContain('id="trade-builder-empty"');
    });
    test('the other team\'s select asks for the same team twice: another is picked; an unknown code falls back', async () => {
        const html = await (await page('?team=BOS&with=BOS')).text();
        const shown = [...html.matchAll(/data-roster="(\d+)"/g)].map((m) => Number(m[1]));
        expect(shown[0]).toBe(BOS);
        expect(shown[1]).not.toBe(BOS);
        expect((await page('?team=ZZZ&send=abc,,-1')).status).toBe(200);
    });
    test(`at most ${MOST_MOVED} a side: the links to send more are gone`, async () => {
        const ids = TEAMS.get(LAL)!.slice(0, MOST_MOVED).map((p) => p.id);
        const html = await (await page(`?team=BOS&with=LAL&get=${ids.join(',')}`)).text();
        expect(html).not.toContain('Send to BOS');
        expect(html).toContain('Send to LAL');
    });
    test('off, the 404; locked, the card and no read; a failed read, the 503', async () => {
        const { prepareTradeBuilder } = await import('../src/routes/basketball/tradeBuilder');
        const prep = (flagOverrides: Record<string, boolean>) => prepareTradeBuilder({ url: new URL('https://gameonpaper.com/nba/teams/trade'), locals: { preview: true, flagOverrides }, response: { headers: new Headers() } } as any);
        expect(await prep(bballOnly('bball-current-impact'))).toEqual({ notFound: true });
        expect(await prep(bballOnly('bball-trade-builder'))).toEqual({ notFound: true });
        const locked = await (await page('', { ...ON, 'gop-plus': true })).text();
        expect(locked).not.toContain('data-roster="');
        expect(sdv.latest).not.toHaveBeenCalled();
        sdv.from.mockRejectedValue(new Error('503'));
        expect((await page()).status).toBe(503);
    });
});
