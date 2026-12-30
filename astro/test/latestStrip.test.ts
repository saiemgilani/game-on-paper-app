// BB-G41: the live game page's Latest strip, behind 'bball-latest-strip'. Real processor payloads from each league
// (test/fixtures/<league>/game_*_processor.json), cut part-way through and marked in progress as a live render would
// see them. No network: the page is rendered from the payload, with no route and no read.
import './helpers/basketballPreview';
import { selectElement } from '../src/utils/selectElement';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import { LATEST_DEADLINE_MS, LATEST_POLL_MS, pollLatest, swapLatest } from '../src/basketball/latestPoll';
import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { fromProcessor, type NbaGame } from '../src/resources/nbaGame';
import { isLiveGame, latestStrip, RECENT_SHOTS } from '../src/basketball/latest';
import { FLAGS } from '../src/utils/features';
import { courtFor } from '../src/basketball/config';
import { onDrawnCourt } from '../src/nba/charts/gameShotChart';
import { ESPN_TIMEOUT_MS } from '../src/resources/espn';
import { NBA_PROCESSOR_TIMEOUT_MS } from '../src/resources/nbaGames';
import { withoutRoot } from './helpers/astroRoot';

type League = 'nba' | 'wnba' | 'mbb' | 'wbb';
const raw = (league: League, id: string) => JSON.parse(readFileSync(new URL(`./fixtures/${league}/game_${id}_processor.json`, import.meta.url)).toString());
const GAMES: Record<League, string> = { nba: '401766458', wnba: '401736289', mbb: '401808271', wbb: '401805076' };
const final = (league: League, id = GAMES[league]) => fromProcessor(raw(league, id), league);
/** The same game with only its first `share` of plays, in progress in the last play's period. */
const live = (league: League, id = GAMES[league], share = 0.6, name = 'STATUS_IN_PROGRESS'): NbaGame => {
    const g = final(league, id);
    const plays = g.plays.slice(0, Math.round(g.plays.length * share));
    return { ...g, plays, status: { ...g.status, name, completed: false, period: plays.at(-1)!.period, displayClock: plays.at(-1)!.clock, detail: 'live' } };
};

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = (game: NbaGame, league: League, flag?: boolean) => container.renderToString(NbaGamePage, { props: { game }, locals: { league, preview: true, ...(flag === undefined ? {} : { flagOverrides: { 'bball-latest-strip': flag } }) } as App.Locals });
const strip = (html: string) => html.split('id="latest"')[1]?.split('id="wp"')[0] ?? '';

describe('latestStrip', () => {
    test("'bball-latest-strip' is a preview flag", () => { expect(FLAGS['bball-latest-strip']).toBe('preview'); });
    test('live: in progress, halftime and end of period; never a final, a suspended or a delayed game', () => {
        const s = final('nba').status;
        for (const name of ['STATUS_IN_PROGRESS', 'STATUS_HALFTIME', 'STATUS_END_PERIOD']) expect(isLiveGame({ ...s, name, completed: false })).toBe(true);
        for (const name of ['STATUS_SUSPENDED', 'STATUS_DELAYED', 'STATUS_POSTPONED']) expect(isLiveGame({ ...s, name, completed: false })).toBe(false);
        expect(isLiveGame({ ...s, name: 'STATUS_IN_PROGRESS', completed: true })).toBe(false);
        expect(latestStrip(final('nba'))).toBeNull();
        expect(latestStrip({ ...live('nba'), plays: [] })).toBeNull();
    });
    for (const league of ['nba', 'wnba', 'mbb', 'wbb'] as League[]) {
        test(`${league}: the last five plays newest first, the last ${RECENT_SHOTS} located shots newest first`, () => {
            const g = live(league);
            const court = courtFor(league, g.season);
            const l = latestStrip(g, { court })!;
            expect(l.plays).toEqual(g.plays.slice(-5).reverse());
            const located = g.plays.filter((p) => p.xLegacy != null && p.yLegacy != null && onDrawnCourt({ x: p.xLegacy, y: p.yLegacy, made: true, value: 2, label: '', period: 1 }, court));
            expect(l.shots.map((s) => s.play)).toEqual(located.slice(-RECENT_SHOTS).reverse());
            expect(l.shots.map((s) => s.age)).toEqual(l.shots.map((_, i) => i));
            for (const s of l.shots) expect(s.home).toBe(s.play.teamId === Number(g.home.team.id));
            expect(new Set(l.shots.map((s) => s.home)).size).toBe(2); // both teams on the court
        });
    }
    test("college: a field goal ESPN put at the rim as its 'no location' is not drawn (mbb 401706366: every one)", () => {
        const g = live('mbb', '401706366');
        expect(g.plays.some((p) => p.xLegacy === 0 && p.yLegacy === 0)).toBe(true);
        expect(latestStrip(g, { rimPlaceholder: true })!.shots).toEqual([]);
        expect(latestStrip(g, { rimPlaceholder: true })!.plays).toHaveLength(5); // the plays still list
        expect(latestStrip(g)!.shots.length).toBe(RECENT_SHOTS);
    });

    describe('pollLatest (#445)', () => {
        afterEach(() => { vi.useRealTimers(); });
        test('every 30 s while live; stops once the page has no strip (final)', async () => {
            vi.useFakeTimers();
            const answers = [true, true, false];
            const next = vi.fn(async () => answers.shift()!);
            pollLatest(next);
            await vi.advanceTimersByTimeAsync(LATEST_POLL_MS - 1);
            expect(next).not.toHaveBeenCalled();
            expect(LATEST_POLL_MS).toBe(30_000);
            await vi.advanceTimersByTimeAsync(1);
            expect(next).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(2 * LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(3); // the third saw a final
            await vi.advanceTimersByTimeAsync(10 * LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(3);
        });
        test('a failed refetch keeps polling; a hidden tab skips its turns; stop() ends it', async () => {
            vi.useFakeTimers();
            let hidden = false;
            const next = vi.fn(async () => { throw new Error('offline'); });
            const stop = pollLatest(next, { hidden: () => hidden });
            await vi.advanceTimersByTimeAsync(2 * LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(2);
            hidden = true;
            await vi.advanceTimersByTimeAsync(3 * LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(2);
            hidden = false;
            await vi.advanceTimersByTimeAsync(LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(3);
            stop();
            await vi.advanceTimersByTimeAsync(5 * LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(3);
        });
        test('the deadline outlasts the slowest render that still succeeds (an ESPN read, then the processor)', () => {
            expect(LATEST_DEADLINE_MS).toBeGreaterThanOrEqual(ESPN_TIMEOUT_MS + NBA_PROCESSOR_TIMEOUT_MS);
        });
        test('a stalled refetch is aborted at the deadline and the poll goes on', async () => {
            vi.useFakeTimers();
            const signals: AbortSignal[] = [];
            const next = vi.fn((signal: AbortSignal) => { signals.push(signal); return new Promise<boolean>(() => {}); }); // never settles
            pollLatest(next);
            await vi.advanceTimersByTimeAsync(LATEST_POLL_MS + LATEST_DEADLINE_MS - 1);
            expect(signals[0].aborted).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(signals[0].aborted).toBe(true);
            await vi.advanceTimersByTimeAsync(LATEST_POLL_MS);
            expect(next).toHaveBeenCalledTimes(2);
        });
    });

    test('a heave from past the drawn court is skipped before the count, so the newest drawn shot is age 0 and ringed', () => {
        const g = live('nba');
        const last = g.plays.filter((p) => p.xLegacy != null).at(-1)!;
        const heave = { ...last, id: 'heave', n: last.n + 1000, yLegacy: 600, text: 'heave' };
        const l = latestStrip({ ...g, plays: [...g.plays, heave] })!;
        expect(l.shots[0].play).toBe(last);
        expect(l.shots).toHaveLength(RECENT_SHOTS);
    });
});

describe('the game page', () => {
    // a live game's share card is named by the 5-minute step it was rendered in, so two renders either side of one differ
    beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }); });
    afterEach(() => { vi.useRealTimers(); });
    for (const league of ['nba', 'wnba', 'mbb', 'wbb'] as League[]) {
        test(`${league} live, flag on: the Latest panel first, its nav item, five rows and a faded court`, async () => {
            const g = live(league);
            const html = await page(g, league);
            expect(html.indexOf('id="latest"')).toBeGreaterThan(-1);
            expect(html.indexOf('id="latest"')).toBeLessThan(html.indexOf('id="wp"'));
            expect(html).toContain('href="#latest"');
            const s = strip(html);
            expect(s.split('<tbody>')[1].split('</tbody>')[0].match(/<tr/g)).toHaveLength(5);
            expect(s).toContain(g.plays.at(-1)!.text.replace(/&/g, '&amp;').replace(/'/g, '&#39;'));
            const shots = latestStrip(g, { rimPlaceholder: league === 'mbb' || league === 'wbb', court: courtFor(league, g.season) })!.shots;
            expect(s.match(/<g opacity=/g)?.length).toBe(shots.length);
            expect(s).toContain('opacity="1"'); // the newest, ringed
            expect(s).toContain('opacity="0.3"'); // the eighth, faded (1 - 0.75 * 7/7, rounded)
            expect(s).toContain(`The last ${shots.length} located shots`);
            expect(withoutRoot(s)).not.toMatch(/NaN|undefined|Infinity/);
        });
    }
    test('ACC-2026-0642: a game whose teams carry the Knicks and Spurs colors serves orange for the first of them on light, in the chart and the strip', async () => {
        const g = live('nba');
        const team = (side: typeof g.home, color: string, alternateColor: string) => ({ ...side, team: { ...side.team, color, alternateColor } });
        const html = await page({ ...g, home: team(g.home, '1d428a', 'f58426'), away: team(g.away, '000000', 'c4ced4') }, 'nba', true);
        expect(html).toContain('--latest-home:#f58426;--latest-away:#000000');
        const chart = html.replace(/&quot;/g, '"').match(/<astro-island[^>]*WinProbabilityChart[^>]*/)![0];
        expect(chart).toContain('"light":[0,{"home":[0,"#f58426"],"away":[0,"#000000"]}]');
    });
    test('#445: the live strip carries the poll hook and its script; a final has neither', async () => {
        const html = await page(live('nba'), 'nba');
        expect(strip(html)).toContain('data-latest-poll');
        expect(html).toMatch(/<script type="module" src="[^"]*NbaLatest\.astro\?astro&type=script/);
        const done = await page(final('nba'), 'nba');
        expect(done).not.toContain('data-latest-poll');
        expect(done).not.toContain('NbaLatest.astro?astro&type=script');
    });
    test('#445 swapLatest on real renders: a later live page swaps the plays in; the final removes the panel and its nav item', async () => {
        const dom = (html: string) => new JSDOM(html).window.document;
        const now = dom(await page(live('nba', GAMES.nba, 0.5), 'nba'));
        const later = live('nba', GAMES.nba, 0.6);
        expect(now.querySelector('#latest-panel [data-latest-poll]')).not.toBeNull();
        expect(now.querySelector('#game-section-picker option[value="#latest"]')).not.toBeNull();
        expect(swapLatest(now, dom(await page(later, 'nba')))).toBe(true);
        expect(now.querySelector('[data-latest-poll] tbody tr td:nth-child(4)')!.textContent).toBe(later.plays.at(-1)!.text);
        // a refetched page not final but with no strip (suspended) keeps this strip and the poll
        const suspended = dom(await page(live('nba', GAMES.nba, 0.6, 'STATUS_SUSPENDED'), 'nba'));
        expect(suspended.querySelector('[data-latest-poll]')).toBeNull();
        expect(swapLatest(now, suspended)).toBe(true);
        expect(now.querySelector('#latest-panel [data-latest-poll]')).not.toBeNull();
        // a selected Latest hands the phone-width picker back to its placeholder
        const picker = selectElement(now, '#game-section-picker')!;
        picker.querySelector<HTMLOptionElement>('option[value="#latest"]')!.selected = true;
        let told = 0;
        now.addEventListener('gop:refreshed', () => told++); // "Open all" counts the panels again
        expect(swapLatest(now, dom(await page(final('nba'), 'nba')))).toBe(false);
        expect(told).toBe(1);
        expect(picker.selectedIndex).toBe(0);
        expect(now.querySelector('#latest-panel')).toBeNull();
        expect(now.querySelector('[data-latest-poll]')).toBeNull();
        expect(now.querySelector('a[href="#latest"]')).toBeNull();
        expect(now.querySelector('#game-section-picker option[value="#latest"]')).toBeNull();
        expect(now.querySelector('#wp')).not.toBeNull(); // the rest of the page stays
    });
    test('flag off, a live game: no panel and no nav item', async () => {
        const html = await page(live('nba'), 'nba', false);
        expect(html).not.toContain('id="latest"');
        expect(html).not.toContain('href="#latest"');
    });
    test('a final with the flag on renders byte for byte as with it off; a suspended game adds only the pending marker', async () => {
        const on = await page(final('nba'), 'nba', true);
        expect(on).not.toContain('id="latest"');
        expect(on).toBe(await page(final('nba'), 'nba', false));
        const g = live('nba', GAMES.nba, 0.6, 'STATUS_SUSPENDED');
        const sus = await page(g, 'nba', true);
        expect(sus).not.toContain('id="latest"');
        expect(sus).toContain('<template data-latest-pending></template>');
        expect(sus.replace('<template data-latest-pending></template>', '')).toBe(await page(g, 'nba', false));
    });
    test("end of regulation: the End Period row's change is the settle (wnba 401736289: -60.3 into OT), so a dash", async () => {
        const g0 = final('wnba');
        const end = g0.plays.findIndex((p) => p.typeText === 'End Period' && (p.wpDelta ?? 0) < -0.5);
        expect(end).toBeGreaterThan(0);
        const g = { ...live('wnba', GAMES.wnba, 1, 'STATUS_END_PERIOD'), plays: g0.plays.slice(0, end + 1) };
        const first = strip(await page(g, 'wnba')).split('<tbody>')[1].split('</tr>')[0];
        expect(first).toContain('End of');
        expect(first.endsWith('<td class="text-end">–</td>')).toBe(true);
        expect(first).not.toContain('60.3');
    });
    test('halftime: the strip shows, with a missing WP as a dash', async () => {
        const g = live('wnba', GAMES.wnba, 0.5, 'STATUS_HALFTIME');
        g.plays[g.plays.length - 1] = { ...g.plays.at(-1)!, homeWinProb: null, wpDelta: null };
        const s = strip(await page(g, 'wnba'));
        expect(s.split('<tbody>')[1].split('</tr>')[0]).toContain('<td class="text-end">–</td><td class="text-end">–</td>');
    });
});
