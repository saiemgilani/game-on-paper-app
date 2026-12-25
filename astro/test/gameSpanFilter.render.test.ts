// ACC-2026-0275 'game-span-filter': the football game page over one quarter, half or clock range, rendered from a real
// game whose payload carries the processor's quarter and half boxes. Off, ?span= changes nothing; on without a span, the
// bar is the only thing added; on with one, every section it names follows it and the rest stays the full game.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { drivesInSpan, pageSpan, spanChoices, spanPhrase, spanShade } from '../src/utils/gameSpan';
import { parseSpan } from '../src/utils/span';
import { keyedRequest } from '../src/utils/cacheKey';

const GAME_ID = 401752696;
const apiPayload = gunzipSync(readFileSync(new URL('./fixtures/game-401752696.json.gz', import.meta.url))).toString();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

let game: any;
let page: (query: string, flags?: Record<string, boolean>, path?: string) => Promise<string>;
const html: Record<string, string> = {};
beforeAll(async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    game = await retrieveProcessedGame(GAME_ID, 30);
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    // island ids are per render; nothing else differs between two renders of one page
    page = async (query, flags = { 'game-span-filter': true }) => (await container.renderToString(GamePage, {
        props: { id: GAME_ID, game },
        request: new Request(`https://gameonpaper.com/game/${GAME_ID}${query}`),
        locals: { league: 'cfb', flagOverrides: { 'decision-in-team-stats': false, ...flags } } as any,
    })).replace(/ uid="[^"]*"/g, '');
    for (const q of ['', '?span=q3', '?span=2700-1200', '?span=ot', '?span=nonsense']) html[q] = await page(q);
}, 120_000);

const count = (s: string, needle: string) => s.split(needle).length - 1;
/** The rows of one PlaysTable or DrivesTable, by its prefix. */
const rows = (s: string, prefix: string) => count(s.slice(s.indexOf(`data-plays-body="${prefix}"`), s.indexOf('</table>', s.indexOf(`data-plays-body="${prefix}"`))), 'data-bs-toggle="collapse"');
const bar = (s: string) => s.slice(s.indexOf('data-flag="game-span-filter"'), s.indexOf('</div>', s.indexOf('data-span-note')));

describe('without a span the page is the full game', () => {
    test('off: ?span= does nothing', async () => {
        const off = { 'game-span-filter': false };
        const plain = await page('', off);
        expect(plain).not.toContain('game-span-filter');
        expect(await page('?span=q3', off)).toBe(plain);
    }, 60_000);

    test('on: the bar is all that is added, and an unreadable span is no span', async () => {
        const plain = await page('', { 'game-span-filter': false });
        const start = html[''].indexOf('<div class="container-fluid" data-flag="game-span-filter"');
        const end = html[''].indexOf('<div class="container-fluid">', start);
        expect(start).toBeGreaterThan(0);
        const without = html[''].slice(0, start) + html[''].slice(end);
        expect(without.replace(/\s+/g, ' ')).toBe(plain.replace(/\s+/g, ' '));
        expect(html['?span=nonsense']).toBe(html['']);
    }, 60_000);

    test('a period with no plays says so and shows the full game', () => {
        expect(html['?span=ot']).toContain('No plays in overtime, so this is the full game.');
        expect(rows(html['?span=ot'], 'all')).toBe(rows(html[''], 'all'));
    });
});

describe('the 3rd quarter', () => {
    const q3 = parseSpan('q3')!;
    test('the bar: a link for each period played, the open one marked, and what it covers', () => {
        const s = bar(html['?span=q3']);
        expect([...s.matchAll(/span=([a-z0-9]+)"/g)].map((m) => m[1])).toEqual(['q1', 'q2', 'h1', 'q3', 'q4', 'h2']);
        expect(count(s, 'aria-current="page"')).toBe(1);
        expect(s).toMatch(/span=q3"[^>]*aria-current="page"/);
        expect(s).toContain('<strong>3rd quarter only</strong>: team stats, player stats, fourth downs');
    });

    test('the play lists hold its plays only', () => {
        const plays = game.plays.filter(q3.test);
        expect(plays.length).toBeGreaterThan(10);
        expect(plays.length).toBeLessThan(game.plays.length);
        expect(rows(html[''], 'all')).toBe(game.plays.length);
        expect(rows(html['?span=q3'], 'all')).toBe(plays.length);
        expect(rows(html['?span=q3'], 'big-play')).toBe(Math.min(10, plays.length));
        const scoring = game.scoringPlays.filter(q3.test).length;
        if (scoring) expect(rows(html['?span=q3'], 'scoring-play')).toBe(scoring);
        else expect(html['?span=q3']).toContain('No scoring plays in the 3rd quarter.');
        for (const t of ['Big Plays', 'Most Important Plays', 'Scoring Plays', 'Drives', 'All Plays']) expect(html['?span=q3']).toContain(`${t}: 3rd quarter`);
    });

    test('team and player stats open on its box, in every control', () => {
        const s = html['?span=q3'];
        expect(count(html[''], '<option value="q3" selected')).toBe(0);
        // the phone bar, Team Stats and each team's player section
        expect(count(s, '<option value="q3" selected')).toBe(4);
        expect(count(s, '<option value="all" selected')).toBe(0);
        expect([...s.matchAll(/data-player-span="([a-z0-9]+)"( hidden)?/g)].filter((m) => !m[2]).map((m) => m[1])).toEqual(['q3', 'q3']);
    });

    test('the win probability chart keeps the full game and shades the quarter', () => {
        const charted = game.plays.filter((p: any) => p.scrimmage_play == true);
        const shade = spanShade(charted, q3)!;
        expect(charted.slice(shade.from, shade.to + 1).every(q3.test)).toBe(true);
        expect(charted.filter(q3.test).length).toBe(shade.to - shade.from + 1);
        expect(html['?span=q3']).toContain('spanShade');
        expect(html['']).not.toContain('spanShade');
    });

    test('the whole-game drive summary is not shown under its heading', () => {
        const table = 'box-heading">Drive Summary<'; // the play rows have a "Drive Summary:" line of their own
        expect(html[''].includes(table)).toBe(true);
        expect(html['?span=q3'].includes(table)).toBe(false);
    });

    test('the canonical page is the full game', () => {
        expect(html['?span=q3']).toMatch(new RegExp(`rel="canonical" href="[^"?]*/game/${GAME_ID}"`));
    });
});

describe('a clock range', () => {
    test('has no box score, and says team and player stats are the full game', () => {
        const s = html['?span=2700-1200'];
        const range = parseSpan('2700-1200')!;
        expect(rows(s, 'all')).toBe(game.plays.filter(range.test).length);
        expect(bar(s)).toContain('Everything else is the full game, team and player stats too.');
        expect(bar(s)).toContain('<option value="2700">Q2 15:00</option>');
        expect(s).not.toContain('<option value="q3" selected');
    });
});

describe('utils/gameSpan', () => {
    test('a half is offered once its second quarter starts', () => {
        const at = (period: number) => ({ period, scrimmage_play: true });
        expect(spanChoices([at(1)]).map((c) => c.key)).toEqual(['q1']);
        expect(spanChoices([at(1), at(2), at(3)]).map((c) => c.key)).toEqual(['q1', 'q2', 'h1', 'q3']);
        expect(spanChoices([at(4), at(5)]).map((c) => c.key)).toEqual(['q4', 'h2', 'ot']);
        expect(spanChoices([{ period: 1, scrimmage_play: false }])).toEqual([]);
    });

    test('every drive is in one quarter, the one it started in, and is kept whole', () => {
        const drives = (game.drives.previous ?? []).filter((d: any) => game.plays.some((p: any) => p['drive.id'] == d.id));
        const by = ['q1', 'q2', 'q3', 'q4'].map((k) => drivesInSpan(drives, game.plays, parseSpan(k)!) as any[]);
        expect(by.flat().map((d) => d.id).sort()).toEqual(drives.map((d: any) => d.id).sort());
        expect(by.every((d) => d.length > 0)).toBe(true);
    });

    test('phrases, and a span with no plays', () => {
        expect(['q3', 'h1', 'ot', '3300-1800'].map((k) => spanPhrase(parseSpan(k)!))).toEqual(['in the 3rd quarter', 'in the 1st half', 'in overtime', 'from Q1 10:00 to Q3 15:00']);
        expect(pageSpan('ot', game.plays)).toMatchObject({ span: null, empty: { key: 'ot' } });
        expect(pageSpan(null, game.plays)).toEqual({ span: null, empty: null });
    });

    test('the cache keys one page once: a span as it is read, an unreadable one dropped', () => {
        const keyed = (q: string) => new URL(keyedRequest(new Request(`https://gameonpaper.com/game/1${q}`)).url).search;
        expect(keyed('?span=Q3')).toBe('?span=q3');
        expect(keyed('?span=1807-893')).toBe('?span=1800-900');
        expect(keyed('?span=zzz')).toBe('');
        expect(keyed('?span=q1&span=q2')).toBe('?span=q1');
    });
});
