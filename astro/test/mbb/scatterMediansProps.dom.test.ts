// @vitest-environment jsdom
// ACC-2026-0374 / ACC-2026-0383: ScatterExplorer hands its fixed medians and the full-logos option through ScatterChart to
// renderScatter, and its footnote names whose medians the crosshair is.
import { flushSync, mount, unmount } from 'svelte';
import { expect, test, vi } from 'vitest';

vi.mock('../../src/nba/charts/scatterChart', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../../src/nba/charts/scatterChart')>()),
    renderScatter: vi.fn(() => () => {}),
}));
import { renderScatter } from '../../src/nba/charts/scatterChart';
import ScatterExplorer from '../../src/components/nba/ScatterExplorer.svelte';

class FakeResizeObserver {
    static last: FakeResizeObserver | null = null;
    cb: (entries: { contentRect: { width: number } }[]) => void;
    constructor(cb: (entries: { contentRect: { width: number } }[]) => void) { this.cb = cb; FakeResizeObserver.last = this; }
    observe() {}
    disconnect() {}
    fire(width: number) { this.cb([{ contentRect: { width } }]); }
}

test('fixed medians and full logos reach renderScatter; the footnote names the D-I medians', () => {
    (globalThis as any).ResizeObserver = FakeResizeObserver;
    window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as any;
    const points = [{ person_id: 1, name: 'A B', team_id: 1, team: 'T', color: '#000', nets: false, headshot: null, v: [20, 10, 30, 0.45, 0.5, 0.35, 0.55, 0.2] }];
    const medians = { ptsPg: 12, efgPct: 0.51 };
    const target = document.body.appendChild(document.createElement('div'));
    const app = mount(ScatterExplorer, { target, props: { points, subject: 'SEC', medians, mediansLabel: 'D-I', fullLogos: true } });
    flushSync();
    FakeResizeObserver.last!.fire(600);
    const render = vi.mocked(renderScatter);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][2]).toMatchObject({ medians, fullLogos: true });
    expect(target.textContent).toContain('dashed lines are the D-I medians');
    expect(target.querySelector('[data-flag="bball-scatter-full-logos"]')).not.toBeNull();
    unmount(app);
});
