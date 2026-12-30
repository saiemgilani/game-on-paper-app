// ACC-2026-0495 'bball-broadcast-delay': a live basketball game page runs the reader's chosen seconds behind. Real processor
// payloads cut part-way through, as test/latestStrip.test.ts does. No network.
import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { DELAY_CHOICES, DELAY_KEY, HOLD_ID, HOLD_SCRIPT, heldSwaps, initDelayPicker, mayHold, readDelay, RECENT_TIP_MS } from '../src/basketball/broadcastDelay';
import { swapLatest } from '../src/basketball/latestPoll';
import { fromProcessor, type NbaGame } from '../src/resources/nbaGame';
import { FLAGS } from '../src/utils/features';
import { selectElement } from '../src/utils/selectElement';

type League = 'nba' | 'wnba' | 'mbb' | 'wbb';
const GAMES: Record<League, string> = { nba: '401766458', wnba: '401736289', mbb: '401808271', wbb: '401805076' };
const final = (league: League) => fromProcessor(JSON.parse(readFileSync(new URL(`./fixtures/${league}/game_${GAMES[league]}_processor.json`, import.meta.url)).toString()), league);
const live = (league: League, share = 0.6): NbaGame => {
    const g = final(league);
    const plays = g.plays.slice(0, Math.round(g.plays.length * share));
    return { ...g, plays, status: { ...g.status, name: 'STATUS_IN_PROGRESS', completed: false, period: plays.at(-1)!.period, displayClock: plays.at(-1)!.clock, detail: 'live' } };
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = (game: NbaGame, league: League, flags: Record<string, boolean> = {}) => container.renderToString(NbaGamePage, { props: { game }, locals: { league, preview: true, flagOverrides: flags } as unknown as App.Locals });
const FLAG = 'data-flag="bball-broadcast-delay"';

/** The page as a browser with `saved` in its storage parses it: the cover's script runs in place, the page's others are left out. */
const open = (html: string, saved: string | null) => {
    const timers = { now: Date.now(), ticks: [] as (() => void)[] };
    const dom = new JSDOM(html.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/g, (tag, body) => (body === HOLD_SCRIPT ? tag : '')), {
        url: 'https://gameonpaper.com/nba/game/1', runScripts: 'dangerously',
        beforeParse(window) {
            if (saved !== null) window.localStorage.setItem(DELAY_KEY, saved);
            window.Date.now = () => timers.now;
            window.setInterval = ((fn: () => void) => timers.ticks.push(fn)) as unknown as typeof window.setInterval;
            window.clearInterval = ((id: number) => { if (id) timers.ticks[id - 1] = () => {}; }) as typeof window.clearInterval;
        },
    });
    const doc = dom.window.document;
    return { doc, cover: doc.getElementById(HOLD_ID)!, held: () => doc.documentElement.hasAttribute('data-broadcast-hold'), after: (ms: number) => { timers.now += ms; timers.ticks.forEach((fn) => fn()); } };
};

afterEach(() => { vi.useRealTimers(); });

describe('the page', () => {
    test("'bball-broadcast-delay' is a preview flag", () => { expect(FLAGS['bball-broadcast-delay']).toBe('preview'); });
    for (const league of ['nba', 'wnba', 'mbb', 'wbb'] as League[]) {
        test(`${league} live: the picker in the Latest panel, the cover first in the page`, async () => {
            const html = await page(live(league), league);
            expect(html.split(FLAG)).toHaveLength(3);
            expect(html.indexOf(`id="${HOLD_ID}"`)).toBeLessThan(html.indexOf('data-broadcast-delay'));
            const doc = new JSDOM(html).window.document;
            expect(doc.getElementById(HOLD_ID)!.previousElementSibling).toBeNull();
            // every other thing in the page's container comes after the cover, so the cover's rule hides it
            expect(doc.getElementById(HOLD_ID)!.parentElement!.contains(doc.querySelector('#latest-panel'))).toBe(true);
            expect(doc.querySelector('#latest-panel [data-broadcast-delay]')!.closest('[data-latest-poll]')).toBeNull();
            expect([...selectElement(doc, '#broadcast-delay')!.options].map((o) => Number(o.value))).toEqual([0, ...DELAY_CHOICES]);
        });
    }
    test('off, or with the strip off: no trace of it, and off differs from on only by it', async () => {
        const off = await page(live('nba'), 'nba', { 'bball-broadcast-delay': false });
        expect(off).not.toContain('broadcast-delay');
        expect(off).not.toContain(HOLD_ID);
        expect(await page(live('nba'), 'nba', { 'bball-latest-strip': false })).not.toContain('broadcast-');
        const doc = new JSDOM(await page(live('nba'), 'nba')).window.document;
        const cover = doc.getElementById(HOLD_ID)!;
        cover.nextElementSibling!.nextElementSibling!.remove();
        cover.nextElementSibling!.remove();
        cover.remove();
        doc.querySelector('[data-broadcast-delay]')!.remove();
        const text = (d: Document) => d.body.innerHTML.replace(/\s+/g, ' ').replace(/> </g, '><');
        expect(text(doc)).toBe(text(new JSDOM(off).window.document));
    });
    test('a final: the cover only for five hours after tip-off, and never the picker', async () => {
        const g = final('nba');
        const old = await page(g, 'nba');
        expect(old).not.toContain('broadcast-');
        const recent = await page({ ...g, date: new Date(Date.now() - 3 * 3600_000).toISOString() }, 'nba');
        expect(recent).toContain(`id="${HOLD_ID}"`);
        expect(recent).not.toContain('data-broadcast-delay');
        const tip = '2026-12-25T17:00Z', at = Date.parse(tip);
        expect(mayHold(false, tip, at + RECENT_TIP_MS - 1)).toBe(true);
        expect(mayHold(false, tip, at + RECENT_TIP_MS)).toBe(false);
        expect(mayHold(false, tip, at - 1)).toBe(false);
        expect(mayHold(true, tip, at + 2 * RECENT_TIP_MS)).toBe(true);
        expect(mayHold(false, '', at)).toBe(false);
    });
});

describe('the cover', () => {
    test('a saved delay hides the page and the score in the title for that long, counting down', async () => {
        const g = live('nba');
        const html = await page(g, 'nba');
        const { doc, cover, held, after } = open(html, '45');
        const scored = new JSDOM(html).window.document.title;
        expect(scored).toContain(String(g.home.score));
        expect(held()).toBe(true);
        expect(cover.hidden).toBe(false);
        expect(doc.title).toBe(`${g.away.team.displayName} at ${g.home.team.displayName} | Game on Paper`);
        expect(cover.querySelector('[data-left]')!.textContent).toBe('45');
        const panel = doc.querySelector<HTMLElement>('#latest-panel')!;
        expect(doc.defaultView!.getComputedStyle(panel).visibility).toBe('hidden');
        after(44_000);
        expect(cover.querySelector('[data-left]')!.textContent).toBe('1');
        expect(held()).toBe(true);
        after(1_000);
        expect(held()).toBe(false);
        expect(cover.hidden).toBe(true);
        expect(doc.title).toBe(scored);
        expect(doc.defaultView!.getComputedStyle(panel).visibility).toBe('visible');
    });
    test('Show it now lifts it at once', async () => {
        const { cover, held } = open(await page(live('nba'), 'nba'), '120');
        cover.querySelector('button')!.click();
        expect(held()).toBe(false);
        expect(cover.hidden).toBe(true);
    });
    test('nothing saved, or a value that is not a choice: the page is never held', async () => {
        const html = await page(live('nba'), 'nba');
        for (const saved of [null, '0', '17', 'soon', '-30']) {
            const { cover, held } = open(html, saved);
            expect([saved, held(), cover.hidden]).toEqual([saved, false, true]);
        }
    });
    test("a recent final is held; the same page served from a cache after its five hours is not", async () => {
        const g = final('nba');
        const html = await page({ ...g, date: new Date(Date.now() - 3 * 3600_000).toISOString() }, 'nba');
        expect(open(html, '60').held()).toBe(true);
        expect(open(html.replace(/data-until="\d+"/, `data-until="${Date.now() - 1}"`), '60').held()).toBe(false);
    });
});

describe('the strip', () => {
    test('each refetched page waits out the delay, in order; no delay hands it over at once', () => {
        vi.useFakeTimers();
        let delay = 60;
        const shown: string[] = [];
        const held = heldSwaps(() => delay, (s: string) => { shown.push(s); });
        held.add('a');
        vi.advanceTimersByTime(30_000);
        held.add('b');
        vi.advanceTimersByTime(29_999);
        expect(shown).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(shown).toEqual(['a']);
        vi.advanceTimersByTime(30_000);
        expect(shown).toEqual(['a', 'b']);
        delay = 0;
        held.add('c');
        expect(shown).toEqual(['a', 'b', 'c']);
        vi.advanceTimersByTime(600_000);
        expect(shown).toHaveLength(3);
    });
    test('a shorter choice shows the newest page it no longer covers; a longer one keeps waiting', () => {
        vi.useFakeTimers();
        let delay = 90;
        const shown: string[] = [];
        const held = heldSwaps(() => delay, (s: string) => { shown.push(s); });
        for (const s of ['a', 'b', 'c']) { held.add(s); vi.advanceTimersByTime(20_000); }
        delay = 30;
        held.check(); // a, b and c are 60, 40 and 20 s old
        expect(shown).toEqual(['b']);
        delay = 120;
        held.check();
        vi.advanceTimersByTime(99_999);
        expect(shown).toEqual(['b']);
        vi.advanceTimersByTime(1);
        expect(shown).toEqual(['b', 'c']);
    });
    test('the picker shows, saves and clears the choice; on real renders a held play appears only when it is due', async () => {
        const dom = new JSDOM(await page(live('nba', 0.5), 'nba'), { url: 'https://gameonpaper.com/' });
        const later = live('nba', 0.6);
        const next = new JSDOM(await page(later, 'nba')).window.document;
        const doc = dom.window.document;
        const store = dom.window.localStorage;
        store.setItem(DELAY_KEY, '30');
        vi.useFakeTimers();
        const newest = () => doc.querySelector('[data-latest-poll] tbody tr td:nth-child(4)')!.textContent;
        const held = heldSwaps((): number => delay(), (next: Document) => { swapLatest(doc, next); });
        const delay = initDelayPicker(doc, () => store, () => held.check());
        const picker = selectElement(doc, '#broadcast-delay')!;
        const choose = (v: string) => { picker.value = v; picker.dispatchEvent(new dom.window.Event('change')); };
        expect(doc.querySelector<HTMLElement>('[data-broadcast-delay]')!.hidden).toBe(false);
        expect([picker.value, delay()]).toEqual(['30', 30]);
        const before = newest();
        held.add(next);
        vi.advanceTimersByTime(29_999);
        expect(newest()).toBe(before);
        vi.advanceTimersByTime(1);
        expect(newest()).toBe(later.plays.at(-1)!.text);
        expect(picker.isConnected).toBe(true); // the swap leaves the picker alone
        choose('90');
        expect([store.getItem(DELAY_KEY), delay()]).toEqual(['90', 90]);
        choose('0');
        expect([store.getItem(DELAY_KEY), delay()]).toEqual([null, 0]);
    });
    test('storage that is off or throws reads as no delay, and a choice still holds for the page', async () => {
        const off = (): never => { throw new Error('blocked'); };
        expect(readDelay(off)).toBe(0);
        const dom = new JSDOM(await page(live('nba'), 'nba'));
        const delay = initDelayPicker(dom.window.document, off, () => {});
        const picker = selectElement(dom.window.document, '#broadcast-delay')!;
        picker.value = '45';
        picker.dispatchEvent(new dom.window.Event('change'));
        expect(delay()).toBe(45);
    });
});

test('storage changes keep full renders aligned without persisting invalid choices', () => {
    const { window } = new JSDOM('<div data-broadcast-delay><select><option>0</option><option>30</option><option>bad</option></select></div>', { url: 'https://site.test' });
    try {
        const store = window.localStorage;
        const change = vi.fn();
        const delay = initDelayPicker(window.document, () => store, change);
        store.setItem(DELAY_KEY, '30');
        const sync = (storageArea: Storage) => window.dispatchEvent(new window.StorageEvent('storage', { storageArea, key: DELAY_KEY }));
        sync(window.sessionStorage);
        expect(delay()).toBe(0);
        sync(store);
        expect(delay()).toBe(30);
        const picker = window.document.querySelector('select')!;
        picker.value = 'bad';
        picker.dispatchEvent(new window.Event('change'));
        expect(picker.value).toBe('30');
        expect(change).toHaveBeenCalledOnce();
    } finally { window.close(); }
});
