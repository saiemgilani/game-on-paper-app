// ACC-2026-0293: who is on the floor in a live college game and its shift chart so far, behind 'bball-live-lineups'. The
// payload is the processor's for San Diego State at UCLA, read from ESPN with 5:39 left (fixtures/README.md). No network.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test } from 'vitest';
import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { liveLineups } from '../src/basketball/liveLineups';
import { shiftView } from '../src/basketball/shiftChart';
import { fromProcessor, type NbaGame } from '../src/resources/nbaGame';
import { FLAGS } from '../src/utils/features';
import { withoutRoot } from './helpers/astroRoot';

const payload = () => JSON.parse(readFileSync(new URL('./fixtures/mbb/game_401926140_live_processor.json', import.meta.url)).toString());
const live = () => fromProcessor(payload(), 'mbb');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = (game: NbaGame, on: boolean) => container.renderToString(NbaGamePage, { props: { game }, locals: { league: 'mbb', preview: true, flagOverrides: { 'bball-live-lineups': on } } as unknown as App.Locals });

describe('liveLineups', () => {
    test("'bball-live-lineups' is a preview flag", () => { expect(FLAGS['bball-live-lineups']).toBe('preview'); });
    test('ten on the floor, the longest stint first, each in the stint the producer says he is in', () => {
        const { floor, reads } = liveLineups(live())!;
        expect(floor.home.map((p) => [p.name, p.seconds, p.plusMinus])).toEqual([
            ['Eric Dailey Jr.', 372, 2], ['Xavier Booker', 372, 2], ['Jaylen Petty', 273, 5], ['Nikola Kusturica', 151, 6], ['Trent Perry', 151, 6]]);
        expect(floor.away.map((p) => p.name)).toEqual(['Isaiah Sy', 'Luka Skoric', 'David Torresani', 'Latrell Davis', 'Tae Simmons']);
        // five a side for the 34:20 played
        for (const side of ['home', 'away'] as const) expect(reads.stints.filter((s) => s.side === side).reduce((n, s) => n + s.seconds!, 0)).toBe(5 * 2060);
    });
    test('nothing for a final, a suspended game, a payload from before the stints or one with none', () => {
        const g = live();
        expect(liveLineups({ ...g, status: { ...g.status, completed: true } })).toBeNull();
        expect(liveLineups({ ...g, status: { ...g.status, name: 'STATUS_SUSPENDED' } })).toBeNull();
        const { liveStints: _, ...before } = payload();
        expect(liveLineups(fromProcessor(before, 'mbb'))).toBeNull();
        expect(liveLineups({ ...g, liveStints: [] })).toBeNull();
    });
});

describe('the shift chart of a live game', () => {
    test('both halves on the axis, every bar in the played part, and no gap', () => {
        const g = live();
        const view = shiftView(g, liveLineups(g)!.reads, 20);
        expect(view.periods.map((p) => [p.at, p.label])).toEqual([[0, 'H1'], [50, 'H2']]);
        const ends = view.sides.flatMap((s) => s.rows.flatMap((r) => r.bars.map((b) => b.to)));
        expect(Math.max(...ends)).toBeCloseTo((2060 / 2400) * 100, 6);
        expect(view.sides.map((s) => s.gap)).toEqual([false, false]);
    });
    test('in the first half the second still has its place', () => {
        const g = live();
        const first = { ...g, periods: 1, liveStints: g.liveStints!.filter((s) => s.period === 1) };
        expect(shiftView(first, liveLineups(first)!.reads, 20).periods.map((p) => p.label)).toEqual(['H1', 'H2']);
    });
    test('a side ESPN left short says so', () => {
        const g = live();
        const short = { ...g, liveStints: g.liveStints!.filter((s) => !(s.side === 'home' && s.period === 1)) };
        expect(shiftView(short, liveLineups(short)!.reads, 20).sides.map((s) => [s.key, s.gap])).toEqual([['away', false], ['home', true]]);
    });
});

describe('the page', () => {
    test('flag on: the ten in the Latest strip, inside what each refresh replaces, and one shift chart', async () => {
        const doc = new JSDOM(await render(live(), true)).window.document;
        const tables = [...doc.querySelectorAll('[data-latest-poll] #on-floor table')];
        expect(tables.map((t) => t.querySelectorAll('tbody tr').length)).toEqual([5, 5]);
        expect(tables[1].querySelector('tbody tr')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('Eric Dailey Jr.6:12+2');
        expect(doc.querySelectorAll('#shifts-key')).toHaveLength(1);
        expect(doc.querySelector('#shifts-panel')?.textContent).toContain('time on the floor so far');
        expect(doc.querySelectorAll('a[href="#shifts"]').length).toBeGreaterThan(0);
        expect(doc.body.textContent).not.toMatch(/NaN|undefined/);
    });
    test('a side that is not five names nobody and says why', async () => {
        const g = live();
        const doc = new JSDOM(await render({ ...g, liveStints: g.liveStints!.map((s) => (s.side === 'away' ? { ...s, onFloor: false } : s)) }, true)).window.document;
        expect(doc.querySelectorAll('#on-floor table')).toHaveLength(1);
        expect(doc.querySelector('#on-floor')!.textContent).toContain("San Diego State don't add up to five");
    });
    test('a player ESPN gives no name for is said, not left as a hole', async () => {
        const g = live();
        const out = g.liveStints!.find((s) => s.side === 'home' && s.onFloor)!;
        const doc = new JSDOM(await render({ ...g, liveStints: g.liveStints!.filter((s) => s !== out) }, true)).window.document;
        expect(doc.querySelector('#on-floor')!.textContent).toContain('ESPN gives no name for the other player.');
    });
    test('flag off: the page is the one a payload without the stints gives, byte for byte', async () => {
        const { liveStints: _, ...before } = payload();
        const off = withoutRoot(await render(live(), false));
        expect(off).toBe(withoutRoot(await render(fromProcessor(before, 'mbb'), false)));
        expect(off).not.toContain('on-floor');
        expect(off).not.toContain('id="shifts"');
    });
});
