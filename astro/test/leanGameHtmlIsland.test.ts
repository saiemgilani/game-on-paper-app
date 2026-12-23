// @vitest-environment jsdom
// 'lean-game-html': the Team Stats island holds the Game box only and loads the other spans from spansUrl on the first
// pick: one request, the picked span shown once it lands, the select put back when it fails.
import { selectElement } from '../src/utils/selectElement';
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, test, vi } from 'vitest';
import SituationalSection from '../src/components/game/metrics/SituationalSection.svelte';

const box = (epa: number) => ({
    defensive: [], drives: [], pass: [], receiver: [], rush: [], situational: [], turnover: [],
    team: [{ pos_team: 1, EPA_per_play: epa, EPA_plays: 50 }, { pos_team: 2, EPA_per_play: -epa, EPA_plays: 50 }],
});
const props = { season: 2025, league: 'cfb', percentiles: [], teamIds: [1, 2], advBoxScoreSpans: { all: box(0.111) }, spanKeys: ['q1', 'h1', 'all'], spansUrl: '/game/1/spans.json' };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); flushSync(); };

/** the line that says a picked span did not load */
const note = (target: HTMLElement) => target.querySelector('[role="status"][data-span-failed]')?.textContent ?? undefined;

let app: any;
afterEach(() => { if (app) unmount(app); app = null; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

function render() {
    const target = document.body.appendChild(document.createElement('div'));
    app = mount(SituationalSection, { target, props });
    flushSync();
    const select = selectElement(target, '#span-stats')!;
    const choose = async (v: string) => { select.value = v; select.dispatchEvent(new Event('change', { bubbles: true })); await settle(); };
    return { target, select, choose };
}

test('the select lists every span; the first pick loads spans.json once and shows the span', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { target, select, choose } = render();
    expect([...select.options].map((o) => o.value)).toEqual(['all', 'q1', 'h1']);
    expect(target.textContent).toContain('0.11');
    await choose('q1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/game/1/spans.json');
    expect(target.textContent).toContain('0.78');
    await choose('h1');
    expect(select.value).toBe('h1');
    expect(target.textContent).toContain('0.56');
    await choose('all');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(target.textContent).toContain('0.11');
});

test('a failed load leaves the Game box shown and the select on Game, and the next pick tries again', async () => {
    const fetchMock = vi.fn(async (_url: string) => new Response('no', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { target, select, choose } = render();
    expect(note(target)).toBeUndefined();
    await choose('q1');
    expect(select.value).toBe('all');
    expect(target.textContent).toContain('0.11');
    expect(note(target)).toContain("1st quarter team stats didn't load");
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
    await choose('q1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(target.textContent).toContain('0.78');
    expect(note(target)).toBeUndefined();
});

test('a load that fails after going back to Game says nothing', async () => {
    let land!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { land = r; })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { target, choose } = render();
    await choose('q1');
    await choose('all');
    land(new Response('no', { status: 503 }));
    await settle();
    expect(note(target)).toBeUndefined();
});

test('without spansUrl every span is already there and nothing is fetched', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const target = document.body.appendChild(document.createElement('div'));
    app = mount(SituationalSection, { target, props: { season: 2025, league: 'cfb', percentiles: [], teamIds: [1, 2], advBoxScoreSpans: { q1: box(0.777), all: box(0.111) } } });
    flushSync();
    const select = selectElement(target, '#span-stats')!;
    select.value = 'q1';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(target.textContent).toContain('0.78');
});

test('a later pick wins over a load still pending: q1, then h1, then the load lands', async () => {
    let land!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { land = r; })));
    const { target, select, choose } = render();
    await choose('q1');
    await choose('h1');
    land(new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
    await settle();
    expect(select.value).toBe('h1');
    expect(target.textContent).toContain('0.56');
    expect(target.textContent).not.toContain('0.78');
});

test('while a span loads the tables are dimmed and busy; when it lands, or fails, they are not', async () => {
    let land!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { land = r; })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { target, choose } = render();
    const tables = () => target.querySelector('#span-stats')!.closest('div')!.nextElementSibling as HTMLElement;
    expect(tables().getAttribute('aria-busy')).toBeNull();
    expect(tables().style.opacity).toBe('');
    await choose('q1');
    expect(tables().getAttribute('aria-busy')).toBe('true');
    expect(tables().style.opacity).toBe('0.5');
    land(new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
    await settle();
    expect(tables().getAttribute('aria-busy')).toBeNull();
    expect(tables().style.opacity).toBe('');
    expect(target.textContent).toContain('0.78');
});

test('a load that fails clears the busy state', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('no', { status: 503 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { target, choose } = render();
    await choose('q1');
    const row = target.querySelector('[aria-busy]');
    expect(row).toBeNull();
});

test('back to Game while a load is pending stays on Game', async () => {
    let land!: (r: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { land = r; })));
    const { target, select, choose } = render();
    await choose('q1');
    await choose('all');
    land(new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
    await settle();
    expect(select.value).toBe('all');
    expect(target.textContent).toContain('0.11');
    expect(target.textContent).not.toContain('0.78');
});

describe('the phone bar (phoneTabs)', () => {
    // the bar as GamePhoneBlock.astro builds it: a select whose change (apply()) sets window.gopSpan, announces gop:span,
    // and shows only the player window of that span
    function bar() {
        const s = document.body.appendChild(document.createElement('select'));
        s.id = 'gp-span';
        for (const v of ['all', 'q1', 'h1']) {
            s.appendChild(new Option(v, v));
            const w = document.body.appendChild(document.createElement('div'));
            w.dataset.playerSpan = v;
            w.hidden = v !== 'all';
        }
        s.addEventListener('change', () => {
            (window as any).gopSpan = s.value;
            document.dispatchEvent(new CustomEvent('gop:span', { detail: s.value }));
            for (const w of document.querySelectorAll<HTMLElement>('[data-player-span]')) w.hidden = w.dataset.playerSpan !== s.value;
        });
        return s;
    }
    const shownWindow = () => [...document.querySelectorAll<HTMLElement>('[data-player-span]')].filter((w) => !w.hidden).map((w) => w.dataset.playerSpan);
    const mountPhone = () => {
        const target = document.body.appendChild(document.createElement('div'));
        app = mount(SituationalSection, { target, props: { ...props, phoneTabs: true } });
        flushSync();
        return target;
    };
    afterEach(() => { delete (window as any).gopSpan; });

    test('a pick made before hydration (window.gopSpan) loads and shows that span', async () => {
        const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        (window as any).gopSpan = 'h1';
        const target = mountPhone();
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(target.textContent).toContain('0.56');
    });

    test('a bar pick loads once; the load does not re-apply an older bar pick', async () => {
        const fetchMock = vi.fn(async (_url: string) => new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
        vi.stubGlobal('fetch', fetchMock);
        const s = bar();
        const target = mountPhone();
        s.value = 'q1';
        s.dispatchEvent(new Event('change'));
        await settle();
        expect(target.textContent).toContain('0.78');
        // the island's own select, then: the stale window.gopSpan ('q1') must not come back
        const select = selectElement(target, '#span-stats')!;
        select.value = 'h1';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
        expect(target.textContent).toContain('0.56');
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    test('a load landing does not re-apply the bar pick it was started for once a later pick replaced it', async () => {
        // a bar pick made before hydration (q1) starts the load; before it lands the island's own select asks for h1. When
        // the load lands, h1 shows, and the old q1 on window.gopSpan is not applied again
        let land!: (r: Response) => void;
        vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((r) => { land = r; })));
        (window as any).gopSpan = 'q1';
        const target = mountPhone();
        await settle();
        const select = selectElement(target, '#span-stats')!;
        select.value = 'h1';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await settle();
        land(new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
        await settle();
        expect(target.textContent).toContain('0.56');
        expect(target.textContent).not.toContain('0.78');
    });

    test('a bar pick that cannot load puts the bar and the player windows back on what Team Stats shows; the same pick then retries', async () => {
        const fetchMock = vi.fn(async (_url: string) => new Response('no', { status: 503 }));
        vi.stubGlobal('fetch', fetchMock);
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const s = bar();
        const target = mountPhone();
        s.value = 'q1';
        s.dispatchEvent(new Event('change'));
        await settle();
        expect(s.value).toBe('all');
        expect((window as any).gopSpan).toBe('all');
        expect(shownWindow()).toEqual(['all']);
        expect(target.textContent).toContain('0.11');
        // the bar's own trip back to Game does not clear the line
        expect(note(target)).toContain("1st quarter team stats didn't load");
        // the endpoint is back: the same bar pick loads and everything follows it
        fetchMock.mockImplementation(async () => new Response(JSON.stringify({ q1: box(0.777), h1: box(0.555) }), { status: 200 }));
        s.value = 'q1';
        s.dispatchEvent(new Event('change'));
        await settle();
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(s.value).toBe('q1');
        expect(shownWindow()).toEqual(['q1']);
        expect(target.textContent).toContain('0.78');
        expect(note(target)).toBeUndefined();
    });
});
