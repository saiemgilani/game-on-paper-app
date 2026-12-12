// @vitest-environment jsdom
// 'bball-scatter-extras': the island as the page mounts it. A shared link's axes reach the chart (with its corner
// labels), a pick rewrites the address, the season picker's links and the college conference form carry the axes.
import { zoomIdentity } from 'd3-zoom';
import { flushSync, mount, unmount } from 'svelte';
import { expect, test, vi } from 'vitest';

vi.mock('../../src/nba/charts/scatterChart', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../src/nba/charts/scatterChart')>()),
    renderScatter: vi.fn((_svg: unknown, _points: unknown, opts: any) => { opts.onZoom(zoomIdentity); return () => {}; }),
}));
import { renderScatter } from '../../src/nba/charts/scatterChart';
import ScatterBuilder from '../../src/components/nba/ScatterBuilder.svelte';

class FakeResizeObserver {
    static last: FakeResizeObserver | null = null;
    cb: (entries: { contentRect: { width: number } }[]) => void;
    constructor(cb: (entries: { contentRect: { width: number } }[]) => void) { this.cb = cb; FakeResizeObserver.last = this; }
    observe() {}
    disconnect() {}
    fire(width: number) { this.cb([{ contentRect: { width } }]); }
}

test('a shared link, a pick and the links that carry the axes', () => {
    (globalThis as any).ResizeObserver = FakeResizeObserver;
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    history.replaceState(null, '', '/mbb/scatter?season=2025&x=tsPct&y=usgPct');
    // the route's season picker and conference form, outside the island
    document.body.innerHTML = `<select id="nba-season"><option value="/mbb/scatter?season=2024">2023-24</option></select>
        <form><input type="hidden" name="season" value="2025"><select id="nba-conference" name="conference"><option value="acc">ACC</option></select></form>`;
    const points = [{ person_id: 1, name: 'A B', team_id: 1, team: 'X', color: '#000', nets: false, headshot: null, v: [20, 10, 30, 0.45, 0.5, 0.35, 0.55, 0.2] }];
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(ScatterBuilder, { target, props: { points, subject: 'MBB 2024-25' } as any });
    flushSync();
    FakeResizeObserver.last!.fire(1000);
    const render = vi.mocked(renderScatter);
    const last = () => render.mock.calls.at(-1)![2];
    expect(last()).toMatchObject({ x: 'tsPct', y: 'usgPct' });
    expect(last().quadrants).toEqual({ topRight: 'High USG% / Better TS%', topLeft: 'High USG% / Worse TS%', bottomRight: 'Low USG% / Better TS%', bottomLeft: 'Low USG% / Worse TS%' });
    expect(target.querySelector('#nba-scatter-title')!.textContent).toBe('USG% vs TS% (MBB 2024-25)');
    const sel = (n: string) => [...target.querySelectorAll('select')].find((s) => s.name === n)!;
    expect([sel('x').value, sel('y').value]).toEqual(['tsPct', 'usgPct']);
    expect(location.search).toBe('?season=2025&x=tsPct&y=usgPct'); // opening a link writes nothing new
    expect(document.querySelector<HTMLOptionElement>('#nba-season option')!.value).toBe('/mbb/scatter?season=2024&x=tsPct&y=usgPct');
    const form = document.querySelector('form')!;
    expect(new URLSearchParams(new FormData(form) as any).toString()).toBe('season=2025&conference=acc&x=tsPct&y=usgPct');

    sel('y').value = 'ptsPg';
    sel('y').dispatchEvent(new Event('change'));
    flushSync();
    expect(last()).toMatchObject({ x: 'tsPct', y: 'ptsPg' });
    expect(location.search).toBe('?season=2025&x=tsPct&y=ptsPg');
    expect(document.querySelector<HTMLOptionElement>('#nba-season option')!.value).toBe('/mbb/scatter?season=2024&x=tsPct&y=ptsPg');
    expect(new URLSearchParams(new FormData(form) as any).toString()).toBe('season=2025&conference=acc&x=tsPct&y=ptsPg');
    expect(target.querySelector('#nba-scatter-title')!.textContent).toBe('PTS/g vs TS% (MBB 2024-25)');
    expect(target.querySelector('#nba-scatter-summary')!.textContent).toMatch(/^1 player\. Median TS%: .+ Median PTS\/g: /);
    unmount(app);
});
