// ACC-2026-0458 'live-score-push': the score pushed to an open football game page. The posts are the live writer's own for a
// recorded game and the pages are real /process payloads cut part-way (fixtures/README.md). The Durable Object runs in workerd.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { parse } from 'jsonc-parser';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { createTestHarness } from 'wrangler';
import { DELAY_KEY, initDelayPicker } from '../src/basketball/broadcastDelay';
import { MAX_PER_ADDRESS } from '../src/resources/liveGame';
import { FLAGS } from '../src/utils/features';
import { headerLine, lineOf, listen, playedTo, startLivePush, type LiveLine } from '../src/utils/livePush';
import { applyRender, SNAPSHOT_SCRIPT, type LivePair } from '../src/utils/liveRefresh';
import { livePageAt, scoringPlays } from './helpers/liveGame';
import { loadGzJson } from './helpers/tables';

vi.mock('@astrojs/cloudflare/handler', () => ({ handle: vi.fn() })); // src/worker.ts's
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const POSTS = JSON.parse(readFileSync(new URL('./fixtures/live-push-cfb-401856757.json', import.meta.url), 'utf8'));
const CONFIG = parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
/** what a page should be sent for one of them */
const line = (post: any): LiveLine => lineOf(post, 'cfb', '401856757')!;
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'game-401873094-nfl.json.gz' } as const;
type League = keyof typeof FIXTURES;

describe('the line a page is sent', () => {
    test('is the score, clock and status of the writer\'s post, and nothing else', () => {
        expect(POSTS.map(({ seq, ts }: LiveLine) => ({ seq, ts }))).toEqual(POSTS.map((p: any) => ({ seq: line(p).seq, ts: line(p).ts })));
        expect(line({ ...POSTS[0], seq: 5, ts: 9 })).toMatchObject({ seq: 5, ts: 9 });
        expect(POSTS.map(line)).toMatchObject([
            { status: 'in', detail: '7:11 - Q2', home: 3, away: 14 }, { detail: '6:59 - Q2', home: 3, away: 14 },
            { detail: '6:29 - Q2', home: 10, away: 14 }, { detail: '6:29 - Q2', home: 10, away: 14 },
        ]);
        expect(JSON.stringify(line(POSTS[2])).length).toBeLessThan(120);
    });
    test('a reconnect cannot use a higher sequence to roll the publish time back', async () => {
        const { advancesLine } = await import('../src/utils/livePush');
        const last = line(POSTS[2]);
        const next = { ...last, seq: last.seq + 1 };
        expect(advancesLine(last, { ...next, ts: last.ts - 1 })).toBe(false);
        expect(advancesLine(last, { ...next, status: 'post', ts: last.ts - 1 })).toBe(false);
        expect(advancesLine(last, next)).toBe(true);
        const final = { ...last, status: 'post' as const };
        expect(advancesLine(final, next)).toBe(false);
        expect(advancesLine(final, { ...next, status: 'post', ts: last.ts + 1 })).toBe(true);
    });
    test('a post without a score, a known status or an order is refused', () => {
        const [post] = POSTS;
        for (const bad of [null, {}, [], 'x', { ...post, seq: '1' }, { ...post, ts: null }, { ...post, state: { ...post.state, home_score: null } }, { ...post, state: { ...post.state, away_score: -1 } }, { ...post, state: { ...post.state, status: 'x' } }])
            expect(line(bad)).toBeNull();
        expect([lineOf(post, 'nfl', '401856757'), lineOf(post, 'cfb', '1')]).toEqual([null, null]); // another game's
    });
});

describe('an open page', () => {
    let container: AstroContainer;
    beforeAll(async () => {
        vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('no network in this test'); }));
        vi.spyOn(console, 'error').mockImplementation(() => {});
        container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    });
    afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

    const BUILT = Date.parse('2026-12-26T20:00:00Z');
    async function page(league: League, at: number | null, flags: Record<string, boolean> = {}, built = BUILT): Promise<string> {
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        const game = loadGzJson(FIXTURES[league]);
        const props = { id: game.gameId, game: at === null ? { ...structuredClone(game), scoringPlays: scoringPlays(game) } : { ...livePageAt(game, at), updatedAt: new Date(built).toISOString() }, league };
        return container.renderToString(GamePage, { props, locals: { league, preview: true, flagOverrides: { 'game-live-refresh': true, 'live-score-push': true, 'game-story': false, 'nfl-props': false, ...flags } } as unknown as App.Locals });
    }
    const open = (html: string) => {
        const { window } = new JSDOM(html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/g, (tag, body) => (body === SNAPSHOT_SCRIPT ? tag : '')), { runScripts: 'dangerously' });
        return { doc: window.document as Document, pair: (window as unknown as { gopLive: LivePair }).gopLive };
    };
    const header = (doc: Document) => [...doc.querySelectorAll('.blog-header h1, .blog-header p')].map((e) => e.textContent!.replace(/\s+/g, ' ').trim());
    /** the line for a page `at` plays in, as the writer would have posted it */
    const lineAt = (league: League, at: number, ts: number): LiveLine => {
        const { status, competitors } = livePageAt(loadGzJson(FIXTURES[league]), at).header.competitions[0];
        const score = (side: string) => Number(competitors.find((c: any) => c.homeAway === side).score);
        return { seq: 1, ts, status: 'in', detail: status.type.detail, home: score('home'), away: score('away') };
    };

    for (const [league, from, to] of [['cfb', 40, 90], ['nfl', 30, 118]] as [League, number, number][]) {
        for (const links of [true, false]) test(`[${league}] a pushed line leaves the header the server would have rendered${links ? '' : ', without team links'}`, async () => {
            const { doc } = open(await page(league, from));
            // Older open pages can still have plain team names. Preserve this DOM case after retiring the switch.
            if (!links) for (const a of doc.querySelectorAll('.blog-header h1 a')) a.replaceWith(a.textContent!);
            for (const h of doc.querySelectorAll('.blog-header h1')) {
                h.normalize();
                expect(h.querySelectorAll('a')).toHaveLength(links ? 2 : 0);
            }
            const destinations = () => [...doc.querySelectorAll('.blog-header h1 a')].map(a => a.getAttribute('href'));
            const before = destinations();
            const pushed = { ...lineAt(league, to, BUILT + 1), home: 38, away: 35 };
            const want = header(open(await page(league, to)).doc).map((t) => t.replace(/ \d+ @ (.*) \d+$/, ' 35 @ $1 38'));
            expect(header(doc)).not.toEqual(want);
            headerLine(doc)(pushed);
            expect(header(doc)).toEqual(want);
            expect(destinations()).toEqual(before);
            expect(header(doc).filter((t) => t.startsWith('LIVE - '))).toHaveLength(2); // desktop's and the phone's
        });
    }

    test('a line older than the page is not shown, and one newer than a later render goes back on', async () => {
        const { doc, pair } = open(await page('cfb', 40));
        const server = header(doc), show = headerLine(doc);
        show(lineAt('cfb', 30, BUILT - 1));
        expect(header(doc)).toEqual(server);

        show({ ...lineAt('cfb', 90, BUILT + 90_000), home: 99 });
        const pushed = header(doc);
        expect(pushed[0]).toMatch(/ 99$/);
        applyRender(doc, pair, open(await page('cfb', 47, {}, BUILT + 60_000)).doc); // it left before the line did
        expect(header(doc)).toEqual(pushed);
        // a later one says the score was taken back, in the very words the page had before the line
        applyRender(doc, pair, open(await page('cfb', 40, {}, BUILT + 120_000)).doc);
        expect(header(doc)).toEqual(server);
        applyRender(doc, pair, open(await page('cfb', 120, {}, BUILT + 180_000)).doc);
        expect(header(doc)).toEqual(header(open(await page('cfb', 120)).doc));
    });

    test('a line sent after the page was drawn, from before it, is not shown: the writer can be a minute behind on a full slate', async () => {
        for (const [league, at, before] of [['cfb', 90, 60], ['nfl', 118, 60]] as [League, number, number][]) {
            const { doc, pair } = open(await page(league, at));
            const server = header(doc), show = headerLine(doc), same = lineAt(league, at, BUILT + 60_000);
            show(lineAt(league, before, BUILT + 60_000));
            expect(header(doc)).toEqual(server);
            show({ ...same, home: same.home - 6 }); // the touchdown's own clock, read before the touchdown
            expect(header(doc)).toEqual(server);
            show({ ...same, home: same.home - 6, away: same.away + 7 }); // more points in all, but not the home side's
            expect(header(doc)).toEqual(server);
            show({ ...same, home: same.home + 1 }); // the kick after it
            expect(header(doc)[0]).toMatch(new RegExp(` ${same.home + 1}$`));
            // against the page as drawn, not as pushed: a line can take back what a line gave
            show({ ...same, ts: BUILT + 70_000 });
            expect(header(doc)).toEqual(server);
            applyRender(doc, pair, open(await page(league, at, {}, BUILT + 60_000)).doc);
            expect(header(doc)).toEqual(server);
        }
    });
    test('ESPN\'s words in the order they come in a game', () => {
        const words = ['15:00 - 1st Quarter', '0:01 - Q1', '15:00 - Q2', '0:00 - 2nd Quarter', 'Halftime', '15:00 - 3rd Quarter', '0:00 - Q3', 'End of 3rd Quarter', '7:11 - Q4', '0:00 - Q4', 'End of 4th Quarter', '10:00 - OT', '0:00 - OT', 'End of OT', '0:00 - 2OT'].map((w) => playedTo(`LIVE - ${w}`));
        expect(words.every(Number.isFinite)).toBe(true);
        expect(words).toEqual([...words].sort((a, b) => a - b));
        expect(new Set(words).size).toBe(words.length);
        expect(playedTo('LIVE - 7:11 - Q2')).toBe(playedTo('7:11 - 2nd Quarter'));
        for (const w of ['Final/OT', 'Delayed', '']) expect(playedTo(w)).toBeNaN();
    });

    test('nor one over a break the page has got to, or over a page that is no longer live', async () => {
        const { doc } = open(await page('cfb', 40)), late = { ...lineAt('cfb', 40, BUILT + 60_000), home: 99, detail: '0:00 - Q3' };
        for (const words of ['LIVE - End of 3rd Quarter', 'LIVE - 12:00 - Q4', 'Final']) {
            for (const p of doc.querySelectorAll('.blog-header p')) if (/^(LIVE|Final)/.test(p.textContent!)) p.textContent = words;
            const server = header(doc);
            headerLine(doc)(late);
            expect(header(doc), words).toEqual(server);
        }
    });

    test('a page that doesn\'t say when its data is from is left alone', async () => {
        const { doc } = open(await page('cfb', 40, { 'game-updated-stamp': false }));
        const server = header(doc);
        const show = headerLine(doc);
        show({ ...lineAt('cfb', 90, BUILT + 1), home: 99 });
        expect(header(doc)).toEqual(server);
        show({ ...lineAt('cfb', 90, BUILT + 2), home: 99, status: 'post', detail: 'Final' });
        expect(header(doc)).toEqual(server);
    });

    test('a pushed final outlasts newer live renders until the final page takes over', async () => {
        const { doc, pair } = open(await page('nfl', 30));
        const show = headerLine(doc);
        const final: LiveLine = { ...lineAt('nfl', 118, BUILT + 1), status: 'post', detail: 'Final', home: 20, away: 38 };
        show(final);
        const pushed = header(doc);
        expect(pushed.filter((s) => s === 'Final')).toHaveLength(2);
        for (const at of [40, 60]) {
            applyRender(doc, pair, open(await page('nfl', at, {}, BUILT + at * 1000)).doc);
            expect(header(doc)).toEqual(pushed);
        }
        show({ ...final, seq: final.seq + 1, detail: null });
        expect(header(doc)).toEqual(pushed);
    });

    test('a delayed line cannot replace scores after the regular refresh renders the final', async () => {
        const { doc } = open(await page('nfl', 30));
        const show = headerLine(doc);
        const original = header(doc);
        show(lineAt('nfl', 118, BUILT + 1));
        expect(header(doc)).not.toEqual(original);
        doc.dispatchEvent(new doc.defaultView!.Event('gop:refreshing'));
        expect(header(doc)).toEqual(original);
        const final = open(await page('nfl', null)).doc;
        const headers = final.querySelectorAll('.blog-header');
        doc.querySelectorAll('.blog-header').forEach((h, i) => h.replaceWith(headers[i]));
        const before = header(doc);
        expect(before.filter((s) => s.startsWith('Final'))).toHaveLength(2);
        doc.dispatchEvent(new doc.defaultView!.Event('gop:refreshed'));
        expect(header(doc)).toEqual(before);
        show({ ...lineAt('nfl', 118, BUILT + 2), status: 'post', detail: 'Final/OT', home: 99 });
        expect(header(doc)).toEqual(before);
    });

    test('between quarters the score changes and ESPN\'s words, which can name the next quarter, do not', async () => {
        const { doc } = open(await page('cfb', 40));
        const was = header(doc).filter((t) => t.startsWith('LIVE - '));
        headerLine(doc)({ ...lineAt('cfb', 90, BUILT + 1), home: 77, detail: 'End of 3rd Quarter' });
        expect(header(doc).filter((t) => t.startsWith('LIVE - '))).toEqual(was);
        expect(doc.querySelector('.blog-header h1')!.textContent).toMatch(/ 77$/);
    });

    test('the flag off leaves the page as it is, and a final or a page that reloads never asks', async () => {
        expect(await page('cfb', 40)).toContain('data-path="/api/live/cfb/400869270"');
        expect(await page('nfl', 30)).toContain('data-path="/api/live/nfl/401873094"');
        for (const html of [await page('cfb', 40, { 'live-score-push': false }), await page('cfb', null), await page('cfb', 40, { 'game-live-refresh': false })]) {
            expect(html).not.toMatch(/live-push|live-score-push|api\/live/);
        }
    });
});

describe('the connection', () => {
    class Fake {
        static made: Fake[] = [];
        onerror: (() => void) | null = null;
        onclose: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null;
        readyState = 1; sent: string[] = []; closed = false;
        constructor(public url: string) { Fake.made.push(this); }
        send(s: string) { this.sent.push(s); }
        close() { this.closed = true; }
    }
    const start = () => { Fake.made = []; vi.useFakeTimers(); const got: LiveLine[] = []; return { got, stop: listen('ws://x/1', (l) => got.push(l), Fake as unknown as typeof WebSocket) }; };
    afterEach(() => { vi.useRealTimers(); });

    test('a clock correction cannot hide a silent socket or invalidate a fresh score', () => {
        const { got, stop } = start();
        const [first] = Fake.made;
        vi.advanceTimersByTime(44_000);
        const snapshot = line(POSTS[0]);
        first.onmessage!({ data: JSON.stringify(snapshot) });
        vi.setSystemTime(Date.now() - 3_600_000);
        vi.advanceTimersByTime(1000);
        stop.check();
        expect(Fake.made).toHaveLength(1);
        vi.advanceTimersByTime(44_000);
        stop.check();
        expect(first.closed).toBe(true);
        expect(Fake.made).toHaveLength(2);
        stop.check();
        expect(Fake.made).toHaveLength(2);
        expect(got).toEqual([snapshot]);
        stop();
    });

    test('hands over each line, asks for a pong, and starts again when none comes', () => {
        const { got, stop } = start();
        const [ws] = Fake.made;
        ws.onmessage!({ data: JSON.stringify(line(POSTS[0])) });
        expect(got).toEqual([line(POSTS[0])]);
        vi.advanceTimersByTime(45_000);
        ws.onmessage!({ data: 'pong' });
        vi.advanceTimersByTime(45_000);
        expect([ws.sent, got.length, Fake.made.length]).toEqual([['ping', 'ping'], 1, 1]);
        vi.advanceTimersByTime(45_000 + 3_000);
        expect([ws.closed, Fake.made.length]).toEqual([true, 2]);
        stop();
    });
    test('returning to the tab respects an active heartbeat, scheduled reconnect and stop', () => {
        const { stop } = start();
        const [ws] = Fake.made;
        vi.advanceTimersByTime(45_000);
        ws.onmessage!({ data: 'pong' });
        stop.check();
        ws.onclose!();
        stop.check();
        expect(Fake.made).toHaveLength(1);
        vi.advanceTimersByTime(3_001);
        expect(Fake.made).toHaveLength(2);
        stop();
        vi.advanceTimersByTime(90_000);
        stop.check();
        expect(Fake.made).toHaveLength(2);
    });
    test('a connection stuck opening never sends a ping and yields to a single retry', () => {
        const { got, stop } = start();
        const [first] = Fake.made;
        first.readyState = 0;
        vi.advanceTimersByTime(45_000);
        expect(first.closed).toBe(false);
        expect(first.sent).toEqual([]);
        vi.advanceTimersByTime(45_000);
        expect(first.closed).toBe(true);
        expect(first.onmessage).toBeNull();
        expect(Fake.made).toHaveLength(1);
        vi.advanceTimersByTime(3001);
        expect(Fake.made).toHaveLength(2);
        const snapshot = line(POSTS[0]);
        Fake.made[1].onmessage!({ data: JSON.stringify(snapshot) });
        expect(got).toEqual([snapshot]);
        stop();
    });

    test('goes on asking, less and less often, and a line starts the count again', () => {
        const { stop } = start();
        /** seconds from losing the connection to the next try */
        const wait = () => { const n = Fake.made.length; Fake.made.at(-1)!.onclose!(); let s = 0; while (Fake.made.length === n) { vi.advanceTimersByTime(1000); s++; } return s; };
        expect(wait()).toBeLessThanOrEqual(3);
        for (let i = 0; i < 12; i++) wait();
        const late = wait();
        expect(late).toBeGreaterThanOrEqual(150); // five minutes, give or take half
        expect(late).toBeLessThanOrEqual(450);
        Fake.made.at(-1)!.onmessage!({ data: JSON.stringify(line(POSTS[0])) });
        expect(wait()).toBeLessThanOrEqual(3);
        stop();
    });
    test('malformed frames cannot keep a silent socket alive through a missed heartbeat', () => {
        const { got, stop } = start();
        const [first] = Fake.made;
        const bad = JSON.stringify({ ...line(POSTS[0]), status: 'unknown' });
        vi.advanceTimersByTime(45_000);
        first.onmessage!({ data: bad });
        vi.advanceTimersByTime(44_999);
        first.onmessage!({ data: '{' });
        vi.advanceTimersByTime(1);
        expect(first.closed).toBe(true);
        expect(got).toEqual([]);
        vi.advanceTimersByTime(3001);
        expect(Fake.made).toHaveLength(2);
        stop();
    });

    test('bad snapshots do not prevent the next valid captured score', () => {
        const { got, stop } = start();
        const [ws] = Fake.made;
        const current = line(POSTS[0]);
        for (const data of ['{', 'null', '{}', JSON.stringify({ ...current, home: -1 }),
            JSON.stringify({ ...current, seq: '99999' }), JSON.stringify({ ...current, status: 'unknown' })]) {
            ws.onmessage!({ data });
        }
        ws.onmessage!({ data: JSON.stringify(current) });
        expect(got).toEqual([current]);
        stop();
    });

    test('a ping that throws on a broken network schedules only one replacement', () => {
        const { got, stop } = start();
        const [first] = Fake.made;
        first.send = () => { throw new Error('network changed'); };
        vi.advanceTimersByTime(45_000);
        expect(first.closed).toBe(true);
        expect(first.onclose).toBeNull();
        stop.check();
        expect(Fake.made).toHaveLength(1);
        vi.advanceTimersByTime(3001);
        expect(Fake.made).toHaveLength(2);
        const latest = line(POSTS[2]);
        Fake.made[1].onmessage!({ data: JSON.stringify(latest) });
        expect(got).toEqual([latest]);
        stop();
    });

    test('a refused connection backs off and a stop cancels the retry', () => {
        vi.useFakeTimers();
        const blocked = vi.fn(class { constructor() { throw new Error('Connection unavailable'); } });
        const stop = listen('ws://x/1', vi.fn(), blocked as unknown as typeof WebSocket);
        vi.advanceTimersByTime(3100);
        expect(blocked.mock.calls.length).toBeGreaterThan(1);
        stop();
        const count = blocked.mock.calls.length;
        vi.advanceTimersByTime(600_000);
        expect(blocked).toHaveBeenCalledTimes(count);
    });

    test('an error starts one retry even when the old close and score arrive later', () => {
        const { got, stop } = start();
        const [first] = Fake.made;
        const lateClose = first.onclose!;
        const lateMessage = first.onmessage!;
        first.onerror!();
        vi.advanceTimersByTime(3100);
        expect(Fake.made).toHaveLength(2);
        lateClose();
        lateMessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(got).toEqual([]);
        expect(Fake.made[1].closed).toBe(false);
        stop();
    });

    test('a recent closing socket is replaced even when its close method throws', () => {
        const { stop } = start();
        Fake.made[0].readyState = 2;
        Fake.made[0].close = () => { throw new Error('already gone'); };
        stop.check();
        stop.check();
        expect(Fake.made).toHaveLength(2);
        stop();
    });

    test('a stop is final', () => {
        const { stop } = start();
        stop();
        vi.advanceTimersByTime(600_000);
        expect([Fake.made.length, Fake.made[0].closed]).toEqual([1, true]);
    });
});

describe('the page\'s script, with a broadcast delay', () => {
    class Quiet { static last: Quiet; onmessage!: (e: { data: string }) => void; onclose!: () => void; readyState = 1; constructor(public url: string) { Quiet.last = this; } send() {} close() {} }
    function start(saved: number | null) {
        const { window } = new JSDOM(`<div class="blog-header"><h1>A 3 @ B 0</h1><p>LIVE - 7:00 - Q1</p></div><p data-flag="game-updated-stamp"><time datetime="2026-12-26T20:00:00Z"></time></p>
            <div data-broadcast-delay hidden><select><option value="0"></option><option value="15"></option><option value="60"></option></select></div><div id="live-push" data-path="/api/live/cfb/1"></div>`, { url: 'https://site.test/game/1' });
        const doc = window.document as Document, store = window.localStorage;
        if (saved) store.setItem(DELAY_KEY, String(saved));
        vi.useFakeTimers();
        const stop = startLivePush(doc, () => store, Quiet as unknown as typeof WebSocket);
        const push = (home: number, status = 'in', detail = '6:00 - Q1') => Quiet.last.onmessage({ data: JSON.stringify({ seq: home, ts: Date.parse('2026-12-26T21:00:00Z'), status, detail, home, away: 3 }) });
        return { doc, store, stop, push, header: () => doc.querySelector('.blog-header')!.textContent };
    }
    afterEach(() => { vi.useRealTimers(); });

    test('none: the score shows at once, and a final says so', () => {
        const { push, header, stop } = start(null);
        expect(Quiet.last.url).toBe('wss://site.test/api/live/cfb/1');
        push(7);
        expect(header()).toBe('A 3 @ B 7LIVE - 6:00 - Q1');
        push(10, 'post', 'Final/OT');
        expect(header()).toBe('A 3 @ B 10Final/OT');
        stop();
    });
    test('two reconnects preserve the original delay deadline even across a repeated clock', () => {
        const { doc, stop, header } = start(15);
        const view = doc.defaultView!;
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        const receive = (n: number) => Quiet.last.onmessage({ data: JSON.stringify(line(POSTS[n])) });
        receive(2);
        vi.advanceTimersByTime(5000);
        view.dispatchEvent(new view.Event('offline'));
        view.dispatchEvent(new view.Event('online'));
        receive(0);
        receive(3); // a new publication at the same score and clock
        vi.advanceTimersByTime(5000);
        view.dispatchEvent(new view.Event('pagehide'));
        view.dispatchEvent(new view.Event('pageshow'));
        receive(1);
        vi.advanceTimersByTime(4999);
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(1);
        expect(header()).toContain('B 10');
        vi.advanceTimersByTime(10_000);
        expect(header()).toContain('B 10');
        stop();
    });

    test('a replay after reconnect cannot displace a delayed score or reopen a final', () => {
        const { push, header, stop } = start(15);
        const original = Quiet.last;
        push(7);
        original.onclose();
        vi.advanceTimersByTime(3_000);
        expect(Quiet.last).not.toBe(original);
        push(7, 'in', '7:00 - Q1'); // duplicate sequence
        push(3); // older snapshot
        vi.advanceTimersByTime(15_000);
        expect(header()).toBe('A 3 @ B 7LIVE - 6:00 - Q1');
        push(10, 'post', 'Final');
        push(14);
        vi.advanceTimersByTime(15_000);
        expect(header()).toBe('A 3 @ B 10Final');
        stop();
    });
    test.each([['offline', 'online'], ['pagehide', 'pageshow']])('resumes once after %s with the delay intact', (leave, enter) => {
        const { doc, push, header, stop } = start(15);
        const view = doc.defaultView!;
        const event = (type: string) => view.dispatchEvent(new view.Event(type));
        const first = Quiet.last;
        push(7);
        event(leave);
        expect(first.onmessage).toBeNull();
        vi.advanceTimersByTime(5_000);
        event(enter);
        const second = Quiet.last;
        expect(second).not.toBe(first);
        event(enter);
        expect(Quiet.last).toBe(second);
        push(3);
        vi.advanceTimersByTime(9_999);
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(1);
        expect(header()).toContain('B 7');
        push(14);
        stop();
        event(leave);
        event(enter);
        vi.advanceTimersByTime(60_000);
        expect(Quiet.last).toBe(second);
        expect(header()).toContain('B 7');
    });

    test('parking a page during retry cancels that timer and retains the captured sequence on restore', () => {
        const { doc, stop, header } = start(null);
        const view = doc.defaultView!;
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        const first = Quiet.last;
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        first.onclose();
        view.dispatchEvent(new view.Event('pagehide'));
        vi.advanceTimersByTime(500_000);
        expect(Quiet.last).toBe(first);
        view.dispatchEvent(new view.Event('pageshow'));
        const next = Quiet.last;
        expect(next).not.toBe(first);
        next.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(header()).toContain('B 10');
        stop();
    });

    test('restoring from history rechecks connectivity if the network change was missed', () => {
        const { doc, stop, push, header } = start(15);
        const view = doc.defaultView!;
        const initial = Quiet.last;
        push(7);
        view.dispatchEvent(new view.Event('offline'));
        view.dispatchEvent(new view.Event('pagehide'));
        Object.defineProperty(view.navigator, 'onLine', { configurable: true, value: false });
        view.dispatchEvent(new view.Event('pageshow'));
        expect(Quiet.last).toBe(initial);
        view.dispatchEvent(new view.Event('pagehide'));
        Object.defineProperty(view.navigator, 'onLine', { configurable: true, value: true });
        view.dispatchEvent(new view.Event('pageshow'));
        expect(Quiet.last).not.toBe(initial);
        push(3);
        vi.advanceTimersByTime(15_000);
        expect(header()).toContain('B 7');
        stop();
    });

    test.each(['/api/live/nfl/1', '/api/live/cfb/2', '/api/live/cfb/1?other', '/api/live/cfb/'])(
        'stale markup cannot subscribe a different stream %s', path => {
            const { doc, stop } = start(null);
            stop();
            doc.getElementById('live-push')!.dataset.path = path;
            const previous = Quiet.last;
            startLivePush(doc, () => doc.defaultView!.localStorage, Quiet as unknown as typeof WebSocket)();
            expect(Quiet.last).toBe(previous);
        });

    test('a delay change in another tab reschedules the held score and detaches on stop', () => {
        const { doc, store, push, header, stop } = start(60);
        const picker = doc.querySelector('select')!;
        const view = doc.defaultView!;
        const sync = (key: string | null) => view.dispatchEvent(new view.StorageEvent('storage', { key }));
        picker.value = '60';
        push(7);
        vi.advanceTimersByTime(16_000);
        store.setItem(DELAY_KEY, '15');
        sync('unrelated');
        vi.advanceTimersByTime(0);
        expect(header()).toContain('B 0');
        sync(DELAY_KEY);
        vi.advanceTimersByTime(0);
        expect(header()).toContain('B 7');
        expect(picker.value).toBe('15');
        store.clear();
        sync(null);
        expect(picker.value).toBe('0');
        stop();
        store.setItem(DELAY_KEY, '60');
        sync(DELAY_KEY);
        expect(picker.value).toBe('0');
    });

    test('a missing stream path does not open a stray socket', () => {
        const { doc, stop } = start(null);
        stop();
        doc.getElementById('live-push')!.removeAttribute('data-path');
        const previous = Quiet.last;
        startLivePush(doc, () => doc.defaultView!.localStorage, Quiet as unknown as typeof WebSocket)();
        expect(Quiet.last).toBe(previous);
    });

    test.each(['resume', 'pageshow'])('a missed suspension checks the old connection on %s', event => {
        const { doc, stop } = start(null);
        const view = doc.defaultView!;
        const target = event === 'resume' ? doc : view;
        const first = Quiet.last;
        vi.setSystemTime(Date.now() + 90_000);
        target.dispatchEvent(new view.Event(event));
        const next = Quiet.last;
        expect(next).not.toBe(first);
        target.dispatchEvent(new view.Event(event));
        expect(Quiet.last).toBe(next);
        stop();
    });

    test('foregrounding a suspended tab recovers a missed online event once, without replaying old scores', () => {
        const { doc, stop, header } = start(15);
        const view = doc.defaultView!;
        const first = Quiet.last;
        const visibility = (value: DocumentVisibilityState) => {
            Object.defineProperty(doc, 'visibilityState', { configurable: true, value });
            doc.dispatchEvent(new view.Event('visibilitychange'));
        };
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        view.dispatchEvent(new view.Event('offline'));
        visibility('hidden');
        expect(Quiet.last).toBe(first);
        visibility('visible');
        const resumed = Quiet.last;
        expect(resumed).not.toBe(first);
        visibility('visible');
        expect(Quiet.last).toBe(resumed);
        resumed.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(15_000);
        expect(header()).toContain('B 10');
        view.dispatchEvent(new view.Event('pagehide'));
        visibility('visible');
        expect(Quiet.last).toBe(resumed);
        view.dispatchEvent(new view.Event('pageshow'));
        const last = Quiet.last;
        expect(last).not.toBe(resumed);
        view.dispatchEvent(new view.Event('offline'));
        stop();
        visibility('visible');
        expect(Quiet.last).toBe(last);
    });

    test('foregrounding a suspended connection without freeze replaces it once and preserves delay', () => {
        const { doc, stop, header } = start(15);
        const view = doc.defaultView!;
        const visibility = (value: DocumentVisibilityState) => {
            Object.defineProperty(doc, 'visibilityState', { configurable: true, value });
            doc.dispatchEvent(new view.Event('visibilitychange'));
        };
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        const first = Quiet.last;
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        visibility('hidden');
        visibility('visible');
        expect(Quiet.last).toBe(first); // quick app switch, no missed heartbeat
        visibility('hidden');
        vi.setSystemTime(Date.now() + 90_000); // no timers fired during suspension
        visibility('visible');
        const next = Quiet.last;
        expect(next).not.toBe(first);
        expect(first.onmessage).toBeNull();
        visibility('visible');
        expect(Quiet.last).toBe(next);
        next.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(15_000);
        expect(header()).toContain('B 10');
        stop();
    });

    test('a missed offline event still lets online replace a silent socket once without skipping the delay', () => {
        const { doc, stop, header } = start(15);
        const view = doc.defaultView!;
        const online = () => view.dispatchEvent(new view.Event('online'));
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        const first = Quiet.last;
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        online();
        expect(Quiet.last).toBe(first);
        vi.setSystemTime(Date.now() + 90_000);
        online();
        const next = Quiet.last;
        expect(next).not.toBe(first);
        expect(first.onmessage).toBeNull();
        online();
        expect(Quiet.last).toBe(next);
        next.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(15_000);
        expect(header()).toContain('B 10');
        stop();
    });

    test('a frozen page drops a stale socket and resumes once, without bypassing pagehide or delay', () => {
        const { doc, stop, header } = start(15);
        const view = doc.defaultView!;
        const lifecycle = (type: string) => doc.dispatchEvent(new view.Event(type));
        const first = Quiet.last;
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        lifecycle('freeze');
        expect(first.onmessage).toBeNull();
        view.dispatchEvent(new view.Event('online'));
        expect(Quiet.last).toBe(first);
        lifecycle('resume');
        const resumed = Quiet.last;
        expect(resumed).not.toBe(first);
        lifecycle('resume');
        expect(Quiet.last).toBe(resumed);
        resumed.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        expect(header()).toContain('B 0');
        vi.advanceTimersByTime(15_000);
        expect(header()).toContain('B 10');
        view.dispatchEvent(new view.Event('pagehide'));
        lifecycle('freeze');
        lifecycle('resume');
        expect(Quiet.last).toBe(resumed);
        view.dispatchEvent(new view.Event('pageshow'));
        const last = Quiet.last;
        expect(last).not.toBe(resumed);
        stop();
        lifecycle('freeze');
        lifecycle('resume');
        expect(Quiet.last).toBe(last);
    });

    test('a phone returning online while the page is away waits for history restore', () => {
        const { doc, stop } = start(null);
        const view = doc.defaultView!;
        const first = Quiet.last;
        for (const type of ['pagehide', 'offline', 'online']) view.dispatchEvent(new view.Event(type));
        vi.advanceTimersByTime(90_000);
        expect(Quiet.last).toBe(first);
        view.dispatchEvent(new view.Event('pageshow'));
        expect(Quiet.last).not.toBe(first);
        stop();
    });

    test('shortening the delay while offline releases a held score without needing the reconnect', () => {
        const { doc, store, stop, header } = start(60);
        const view = doc.defaultView!;
        initDelayPicker(doc, () => store, () => {});
        doc.querySelector('time')!.dateTime = new Date(line(POSTS[0]).ts - 1).toISOString();
        const first = Quiet.last;
        first.onmessage({ data: JSON.stringify(line(POSTS[2])) });
        view.dispatchEvent(new view.Event('offline'));
        vi.advanceTimersByTime(20_000);
        expect(header()).toContain('B 0');
        const picker = doc.querySelector('select')!;
        picker.value = '15';
        picker.dispatchEvent(new view.Event('change'));
        vi.advanceTimersByTime(1);
        expect(Quiet.last).toBe(first);
        expect(header()).toContain('B 10');
        view.dispatchEvent(new view.Event('online'));
        Quiet.last.onmessage({ data: JSON.stringify(line(POSTS[0])) });
        vi.advanceTimersByTime(60_000);
        expect(header()).toContain('B 10');
        stop();
    });

    test('a saved one holds the score before the picker shows it, and a shorter one lets it go', () => {
        const { doc, store, push, header, stop } = start(60);
        push(7);
        vi.advanceTimersByTime(59_000);
        expect(header()).toBe('A 3 @ B 0LIVE - 7:00 - Q1');
        vi.advanceTimersByTime(1_000);
        expect(header()).toContain('B 7');
        // the page's own picker, wired after this script as LiveRefresh.astro wires it
        initDelayPicker(doc, () => store, () => {});
        push(14);
        vi.advanceTimersByTime(20_000);
        expect(header()).toContain('B 7');
        const picker = doc.querySelector('select')!;
        picker.value = '15';
        picker.dispatchEvent(new (doc.defaultView as any).Event('change'));
        vi.advanceTimersByTime(1);
        expect(header()).toContain('B 14');
        stop();
    });
});

test('src/worker.ts hands a live address to it before the cache, and only with the flag on', async () => {
    const { default: worker } = await import('../src/worker');
    const asked: string[] = [];
    const exports = { LiveGame: { getByName: (name: string) => { asked.push(name); return { fetch: async () => new Response('the game') }; } }, Site: { fetch: async () => new Response('the site') } };
    const ask = async () => { const r = await (worker as any).fetch(new Request('https://site.test/api/live/nfl/7', { headers: { upgrade: 'websocket', origin: 'https://site.test' } }), {}, { exports, waitUntil: () => {}, passThroughOnException: () => {} }); return [await r.text(), r.headers.has('strict-transport-security')]; };
    const flags = FLAGS as Record<string, string>, public_ = flags['live-score-push'];
    try {
        flags['live-score-push'] = 'on';
        expect(await ask()).toEqual(['the game', false]);
        flags['live-score-push'] = 'off';
        expect(await ask()).toEqual(['the site', true]);
    } finally { flags['live-score-push'] = public_; }
    expect(asked).toEqual(['nfl:7']);
});

describe('the Durable Object, in workerd', () => {
    const SITE = 'http://site.test';
    const declared = { LiveGame: CONFIG.exports.LiveGame };
    const worker = (name: string, vars: Record<string, string>, exports = {}, more = {}) => ({ config: { name, main: 'test/workers/livePush.ts', compatibility_date: '2026-05-24', compatibility_flags: ['nodejs_compat'], vars, exports, ...more } });
    const server = createTestHarness({ workers: [
        worker('on', { PUSH: 'on', LIVE_PUBLISH_TOKEN: 'secret' }, declared), worker('off', { PUSH: 'off', LIVE_PUBLISH_TOKEN: 'secret' }, declared),
        worker('undeclared', { PUSH: 'on', LIVE_PUBLISH_TOKEN: 'secret' }), worker('keyless', { PUSH: 'on' }, declared),
        worker('limited', { PUSH: 'on', LIVE_PUBLISH_TOKEN: 'secret' }, declared, { ratelimits: [{ name: 'LIVE_SCORE_RATE', namespace_id: '1', simple: { limit: 3, period: 60 } }] }),
    ] });
    beforeAll(async () => { await server.listen(); });
    afterAll(() => server.close());

    const post = (id: string, body: unknown, token = 'secret', to = 'on') =>
        server.getWorker(to).fetch(`${SITE}/api/live/publish/cfb/${id}`, { method: 'POST', headers: { 'x-publish-token': token }, body: typeof body === 'string' ? body : JSON.stringify({ ...(body as any), state: { ...(body as any).state, league: 'cfb', game_id: id } }) });
    async function join(id: string, origin = SITE, to = 'on', address = '203.0.113.1') {
        const res = await server.getWorker(to).fetch(`${SITE}/api/live/cfb/${id}`, { headers: { upgrade: 'websocket', origin, 'cf-connecting-ip': address } });
        const lines: LiveLine[] = [], other: string[] = [];
        const ws = res.webSocket;
        ws?.addEventListener('message', ({ data }) => { if (String(data).startsWith('{')) lines.push(JSON.parse(String(data))); else other.push(String(data)); });
        ws?.accept();
        return { status: res.status, ws, lines, other };
    }
    const until = (check: () => void) => vi.waitFor(check, { timeout: 5000 });

    test('every open page hears each line, a new one starts with the latest, and each game has its own', async () => {
        expect(await (await post('1', POSTS[0])).json()).toEqual({ sent: 0 });
        await post('2', POSTS[3]);
        const [a, b, other] = [await join('1'), await join('1'), await join('2')];
        await until(() => expect([a.lines, b.lines]).toEqual([[line(POSTS[0])], [line(POSTS[0])]]));
        expect(await (await post('1', POSTS[1])).json()).toEqual({ sent: 2 });
        expect(await (await post('1', POSTS[2])).json()).toEqual({ sent: 2 });
        await until(() => { for (const p of [a, b]) expect(p.lines).toEqual(POSTS.slice(0, 3).map(line)); });
        const late = await join('1');
        await until(() => expect(late.lines).toEqual([line(POSTS[2])]));
        expect(other.lines).toEqual([line(POSTS[3])]);
        b.ws!.close(1000);
        let seq = POSTS[3].seq;
        await vi.waitFor(async () => expect(await (await post('1', { ...POSTS[3], seq: seq++ })).json()).toEqual({ sent: 2 }));
    });
    test('a post that arrives late is skipped, as the writer expects to be told', async () => {
        await post('3', POSTS[2]);
        const page = await join('3');
        expect(await (await post('3', POSTS[1])).json()).toEqual({ skipped: 'stale', seq: POSTS[2].seq });
        expect(await (await post('3', POSTS[2])).json()).toEqual({ skipped: 'stale', seq: POSTS[2].seq });
        await post('3', POSTS[3]);
        await until(() => expect(page.lines).toEqual([line(POSTS[2]), line(POSTS[3])]));
    });
    test('a new reader gets the final even if a later publish replays live data', async () => {
        const final = { ...POSTS[2], state: { ...POSTS[2].state, status: 'post', status_detail: 'Final' } };
        await post('73', final);
        expect(await (await post('73', POSTS[3])).json()).toEqual({ skipped: 'stale', seq: final.seq });
        const page = await join('73');
        await until(() => expect(page.lines).toEqual([line(final)]));
        const corrected = { ...final, seq: POSTS[3].seq, state: { ...final.state, home_score: 13 } };
        expect(await (await post('73', corrected)).json()).toEqual({ sent: 1 });
        await until(() => expect(page.lines).toEqual([line(final), line(corrected)]));
        page.ws!.close(1000);
    });
    test('a ping is answered', async () => {
        await post('4', POSTS[0]);
        const page = await join('4');
        page.ws!.send('ping');
        await until(() => expect(page.other).toEqual(['pong']));
    });
    test('refuses what it should, and keeps nothing for a game no one posted', async () => {
        expect((await join('99')).status).toBe(404);
        expect((await join('4', 'https://elsewhere.test')).status).toBe(403);
        expect((await server.getWorker('on').fetch(`${SITE}/api/live/cfb/4`)).status).toBe(426);
        expect((await server.getWorker('on').fetch(`${SITE}/api/live/publish/cfb/5`)).status).toBe(405);
        expect((await post('5', POSTS[0], 'wrong')).status).toBe(403);
        expect((await post('5', '{')).status).toBe(400);
        expect((await post('5', { ...POSTS[0], state: {} })).status).toBe(400);
        expect((await join('5')).status).toBe(404);
        expect((await post('5', POSTS[0], '', 'keyless')).status).toBe(503);
        expect((await post('5', POSTS[0], 'secret', 'undeclared')).status).toBe(503);
        expect((await join('5', SITE, 'undeclared')).status).toBe(503);
    });
    test('one address can\'t take every place on a game', async () => {
        await post('6', POSTS[0]);
        const all = await Promise.all(Array.from({ length: MAX_PER_ADDRESS + 5 }, () => join('6')));
        expect(all.filter((p) => p.status === 101)).toHaveLength(MAX_PER_ADDRESS);
        expect(all.filter((p) => p.status === 503)).toHaveLength(5);
        expect((await join('6', SITE, 'on', '203.0.113.9')).status).toBe(101);
    });
    test('one address can\'t go through every id', async () => {
        const all = []; for (let i = 0; i < 5; i++) all.push((await join(String(700 + i), SITE, 'limited')).status);
        expect(all).toEqual([404, 404, 404, 429, 429]);
        expect((await join('700', SITE, 'limited', '203.0.113.9')).status).toBe(404);
    });
    test('posts and pages arriving together leave every page on the newest line', async () => {
        await post('8', POSTS[0]);
        const seqs = Array.from({ length: 20 }, (_, i) => POSTS[0].seq + 1 + i);
        const [pages] = await Promise.all([Promise.all(seqs.map(() => join('8'))), ...[...seqs].reverse().map((seq) => post('8', { ...POSTS[1], seq }))]);
        await until(() => { for (const p of pages) expect(p.lines.at(-1)!.seq).toBe(seqs.at(-1)); });
        for (const p of pages) expect(p.lines.map((l) => l.seq)).toEqual(p.lines.map((l) => l.seq).sort((a, b) => a - b));
    });
    test('with the flag off both addresses are the site\'s', async () => {
        expect(await (await post('1', POSTS[0], 'secret', 'off')).text()).toBe('the site');
        expect((await join('1', SITE, 'off')).status).toBe(404);
    });
});

test('it is public, and the class stays declared whatever the flag says', () => {
    expect(FLAGS['live-score-push']).toBe('on'); // rolling back is this line and the flag's, never the one below
    // Cloudflare refuses a deploy that has the class in the code and not here
    expect(CONFIG.exports.LiveGame).toEqual({ type: 'durable-object', storage: 'sqlite' });
});
