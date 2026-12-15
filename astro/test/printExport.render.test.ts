import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import { chartExportTitle, composeChartPng, pngFileName } from '../src/utils/chartExport';

// 'print-export' (ACC-2026-0297): PrintExport.astro is the one line each surface (the team, player and usage boards,
// both team pages, the Matchup Builder) renders. Off, it renders nothing, so those pages are byte-for-byte today's.
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create(); });

async function render(locals: Record<string, unknown>) {
    const { default: PrintExport } = await import('../src/components/PrintExport.astro');
    return container.renderToString(PrintExport, { request: new Request('https://gameonpaper.com/year/2025/teams'), locals: locals as any });
}

describe('the print-export gate', () => {
    test('off (public, or an admin override off): not a byte', async () => {
        expect((await render({})).trim()).toBe('');
        expect((await render({ preview: true, flagOverrides: { 'print-export': false } })).trim()).toBe('');
    });

    test('on: the Print button, the print stylesheet, and the stylesheet only for print', async () => {
        const html = await render({ preview: true });
        expect(html).toContain('data-flag="print-export"');
        expect(html).toMatch(/<button type="button" class="btn btn-sm btn-outline-secondary" data-print-page>Print<\/button>/);
        expect(html).toContain('PrintExportTools.astro?astro&type=script');   // the Download PNG links' module
        expect(html).toContain('@media print {');
        expect(html).toContain('@media print and (prefers-color-scheme: dark)');
        // every rule sits inside a print query: nothing outside one restyles the screen
        const css = html.match(/<style>([\s\S]*?)<\/style>/)![1];
        const outside = css.replace(/@media print[^{]*\{(?:[^{}]*\{[^}]*\})*\s*\}/g, '').trim();
        expect(outside).toBe('');
        // the controls hide themselves in print
        expect(css).toMatch(/\.print-export-control \{ display: none !important; \}/);
    });
});

describe('chart image naming', () => {
    test('title: the page title without the site name, then the panel heading without its toggle', () => {
        expect(chartExportTitle('Alabama | 2025 advanced stats | Game on Paper', '\n  Team Radar\n  [show/hide]\n')).toBe('Alabama | 2025 advanced stats: Team Radar');
        expect(chartExportTitle('Matchup Builder | Game on Paper', undefined)).toBe('Matchup Builder');
        expect(chartExportTitle('Matchup Builder | Game on Paper', null)).toBe('Matchup Builder');
    });

    test('file name: lowercase words joined by dashes, never empty', () => {
        expect(pngFileName('Alabama | 2025 advanced stats: Team Radar')).toBe('alabama-2025-advanced-stats-team-radar.png');
        expect(pngFileName('  ')).toBe('chart.png');
    });
});

describe('composeChartPng', () => {
    afterEach(() => vi.unstubAllGlobals());

    function fakeDom() {
        const calls: unknown[][] = [];
        const out = {
            width: 0, height: 0,
            getContext: () => new Proxy({}, {
                get: (_t, k) => (...args: unknown[]) => { calls.push([k, ...args]); },
                set: (_t, k, v) => { calls.push([k, v]); return true; },
            }),
            toDataURL: (type: string) => `data:${type};fake`,
        };
        vi.stubGlobal('window', { devicePixelRatio: 2 });
        vi.stubGlobal('document', { createElement: () => out });
        return { out, calls };
    }
    const page = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(0, 0, 0)', fontFamily: 'sans-serif' };

    test('one canvas: the WP download layout (title band, chart, footer), unchanged', () => {
        const { out, calls } = fakeDom();
        const src = { width: 800, height: 400 } as HTMLCanvasElement;
        expect(composeChartPng([src], 'T', 'F', page)).toBe('data:image/png;fake');
        // pad 32, title 60, footer 48 at dpr 2
        expect([out.width, out.height]).toEqual([800 + 64, 400 + 60 + 48 + 64]);
        expect(calls).toContainEqual(['drawImage', src, 32, 92]);
        expect(calls).toContainEqual(['fillText', 'T', 32, 68, 800]);
        expect(calls).toContainEqual(['fillText', 'F', 32, out.height - 32, 800]);
    });

    test("a radar's two canvases sit side by side, a pad apart, under one title", () => {
        const { out, calls } = fakeDom();
        const off = { width: 400, height: 400 } as HTMLCanvasElement, def = { width: 400, height: 380 } as HTMLCanvasElement;
        composeChartPng([off, def], 'T', 'F', page);
        expect(out.width).toBe(400 + 32 + 400 + 64);
        expect(out.height).toBe(400 + 60 + 48 + 64);
        expect(calls).toContainEqual(['drawImage', off, 32, 92]);
        expect(calls).toContainEqual(['drawImage', def, 32 + 400 + 32, 92]);
        expect(calls).toContainEqual(['fillText', 'T', 32, 68, 832]);
    });
});
