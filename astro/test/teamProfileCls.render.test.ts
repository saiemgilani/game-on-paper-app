import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { describe, expect, test } from 'vitest';

// Team profile CLS: TeamTrendsChart and TeamRadarChart are client:only, so the server sends only a spinner
// where the charts land (Lighthouse CLS 0.41 desktop, 0.25-0.48 phones). Each island sits in a slot whose
// min-height is the island's final height at every breakpoint. Fixtures: real Data API rows
// (test/fixtures/README.md) -- Texas A&M (cfb 245), Kansas City (nfl 12).
const CFB = JSON.parse(readFileSync(new URL('./fixtures/team-hub-cfb.json', import.meta.url)).toString());
const NFL = JSON.parse(readFileSync(new URL('./fixtures/team-hub-nfl.json', import.meta.url)).toString());

async function render(league: 'cfb' | 'nfl', id: string, locals: Partial<App.Locals> = {}) {
    const fx = league === 'nfl' ? NFL : CFB;
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { default: Route } = await import('../src/components/routes/TeamProfileRoute.astro');
    const props = {
        league, id,
        team: { id, location: 'Team', name: 'Name', color: '500000', alternateColor: 'ffffff' },
        percentiles: [], teamSummaries: structuredClone(fx.team_summaries[id]), seasonBands: false,
        coachSeasons: fx.coach_tendencies[id],
    };
    return container.renderToString(Route, { props, request: new Request(`https://gameonpaper.com/team/${id}`), locals: locals as App.Locals });
}

// the slot element (its opening tag) directly around the island for `component` (the page's first
// client:only island is preceded by Astro's one-time `astro:only` bootstrap <script>)
const slotAround = (html: string, component: string) =>
    html.match(new RegExp(`<div class="([^"]*team-chart-slot[^"]*)"([^>]*)>\\s*(?:<script>[^<]*</script>)?\\s*<astro-island\\b[^>]*component-url="[^"]*/${component}\\.svelte"`));

// the route's own <style is:global> (global, so the route's markup carries no data-astro-cid attributes),
// comments dropped, as { media query (or '') -> { selector -> min-height } }
const src = readFileSync(new URL('../src/components/routes/TeamProfileRoute.astro', import.meta.url), 'utf8');
const css = src.slice(src.lastIndexOf('<style is:global>')).replace(/\/\*[^]*?\*\//g, '');
function minHeights() {
    const out: Record<string, Record<string, string>> = {};
    const rules = (body: string, at: string) => {
        // the LAST min-height of a rule wins (an xs rule states a 100vw fallback, then the 100cqi value)
        for (const m of body.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            const values = [...m[2].matchAll(/min-height:\s*([^;]+);/g)].map((v) => v[1].trim());
            if (!values.length) continue;
            for (const sel of m[1].split(',').map(s => s.trim())) (out[at] ??= {})[sel] = values.at(-1)!;
        }
    };
    let rest = css;
    for (const m of css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^}]*\})*)\s*\}/g)) {
        rules(m[2], m[1].trim());
        rest = rest.replace(m[0], '');
    }
    rules(rest, '');
    return out;
}
// evaluate one of the calc()s at a viewport width
// (100cqi is the slot's own width, which at xs is the viewport's less any classic scrollbar: the model has none)
const px = (expr: string, vw: number) => Function(`return ${expr.replace(/^calc/, '').replace(/100(?:vw|cqi)/g, String(vw)).replace(/px/g, '')}`)() as number;

describe('team profile chart slots', () => {
    test('each client:only chart island is wrapped in a flow-root slot; the radar slot carries the league', async () => {
        for (const [league, id] of [['cfb', '245'], ['nfl', '12']] as const) {
            const html = await render(league, id);
            // The team chart can switch to a net metric without percentile bands.
            const regression = 'src="/assets/js/d3-regression.min.js"';
            expect(html.split(regression)).toHaveLength(2);
            // A classic parser-blocking script must finish before hydration. An async tag can race.
            const script = `<script ${regression}></script>`;
            expect(html).toContain(script);
            expect(html.indexOf(script)).toBeLessThan(html.indexOf('team-trends-slot'));
            const trends = slotAround(html, 'TeamTrendsChart');
            const radar = slotAround(html, 'TeamRadarChart');
            expect(trends?.[1]).toBe('team-chart-slot team-trends-slot');
            expect(radar?.[1]).toBe('team-chart-slot team-radar-slot');
            expect(radar?.[2]).toContain(`data-league="${league}"`);
            // a scoped <style> would stamp data-astro-cid-* on every element of the route (and break its tests)
            expect(`${trends?.[2]}${radar?.[2]}`).not.toContain('data-astro-cid');
        }
        expect(css).toMatch(/\.team-chart-slot\s*\{\s*display:\s*flow-root;/);
        // each slot sits in an inline-size container, so the xs heights track the slot's width, not 100vw
        // (100vw counts a classic scrollbar: ~45px over-reserved in a narrow Windows window)
        expect(css).toMatch(/\.team-chart-cq\s*\{\s*container-type:\s*inline-size;/);
        for (const [league, id] of [['cfb', '245'], ['nfl', '12']] as const) {
            const html = await render(league, id);
            expect([...html.matchAll(/<div class="team-chart-cq"><div class="team-chart-slot /g)]).toHaveLength(2);
        }
        const mh = minHeights();
        for (const sel of ['.team-trends-slot', '.team-radar-slot', '.team-radar-slot[data-league="cfb"]']) expect(mh[''][sel]).toContain('100cqi');
        expect(mh['(max-width: 379.98px)']['.team-trends-slot']).toContain('100cqi');
    });

    test('the reserved min-height is the rendered chart height at every breakpoint', () => {
        const mh = minHeights();
        const at = (media: string, sel: string) => mh[media]?.[sel];
        // fixed-width containers (sm..xxl): header row + 16 + canvas + 16. Trends canvas is 3:2 at the container
        // width less 48px; the radar's square canvases sit at col-lg-6 width less 24px, stacked below lg.
        // Island heights measured on /team/194 and /nfl/team/25 (production, Chromium): the slot is within 2px under.
        const cases: [string, string, number][] = [
            ['(min-width: 576px)', '.team-trends-slot', 466.9 + 16],
            ['(min-width: 768px)', '.team-trends-slot', 589.1 + 16],
            ['(min-width: 992px)', '.team-trends-slot', 697.5 + 16],
            ['(min-width: 1200px)', '.team-trends-slot', 819.4 + 16], // Lighthouse desktop (1350px)
            ['(min-width: 1400px)', '.team-trends-slot', 939.4 + 16],
            ['(min-width: 576px)', '.team-radar-slot', 1154.9 + 16],
            ['(min-width: 576px)', '.team-radar-slot[data-league="cfb"]', 1175.9 + 16],
            ['(min-width: 768px)', '.team-radar-slot', 1517.1 + 16],
            ['(min-width: 768px)', '.team-radar-slot[data-league="cfb"]', 1517.1 + 16],
            ['(min-width: 992px)', '.team-radar-slot', 545.5 + 16],
            ['(min-width: 992px)', '.team-radar-slot[data-league="cfb"]', 566.5 + 16],
            ['(min-width: 1200px)', '.team-radar-slot', 637.4 + 16],
            ['(min-width: 1200px)', '.team-radar-slot[data-league="cfb"]', 658.4 + 16],
            ['(min-width: 1400px)', '.team-radar-slot', 727.4 + 16],
            ['(min-width: 1400px)', '.team-radar-slot[data-league="cfb"]', 727.4 + 16],
        ];
        for (const [media, sel, rendered] of cases) {
            const v = at(media, sel);
            expect(v, `${media} ${sel}`).toBeDefined();
            const reserved = px(v!, 0);
            expect(reserved, `${media} ${sel}`).toBeLessThanOrEqual(rendered);
            expect(reserved, `${media} ${sel}`).toBeGreaterThan(rendered - 2);
        }
        // xs scales with the viewport: Lighthouse's phone (412px), an iPhone SE-width (375px) and 360px
        const xs: [number, string, string, number][] = [
            [412, '', '.team-trends-slot', 378.8 + 16],
            [412, '', '.team-radar-slot', 896.9 + 16],
            [412, '', '.team-radar-slot[data-league="cfb"]', 917.3 + 16],
            [360, '(max-width: 379.98px)', '.team-trends-slot', 397.1 + 16],
            [360, '', '.team-radar-slot[data-league="cfb"]', 813.7 + 16],
        ];
        for (const [vw, media, sel, rendered] of xs) {
            const reserved = px(at(media, sel)!, vw);
            expect(reserved, `${vw}px ${sel}`).toBeLessThanOrEqual(rendered);
            expect(reserved, `${vw}px ${sel}`).toBeGreaterThan(rendered - 2);
        }
    });

    test('before Chart.js sizes them, the canvases already take their final aspect ratio', () => {
        // waitForElement sleeps a tick before the chart exists, so this first box is painted
        const trends = readFileSync(new URL('../src/components/charts/TrendsChart.svelte', import.meta.url), 'utf8');
        const radar = readFileSync(new URL('../src/components/charts/TeamRadarChart.svelte', import.meta.url), 'utf8');
        expect(trends).toMatch(/<canvas id="metric_chart_canvas"[^>]*style="[^"]*width: 100%; height: auto; aspect-ratio: 3 \/ 2;[^"]*"[^>]*width="1200" height="800"/);
        for (const id of ['offensive-canvas', 'defensive-canvas']) {
            expect(radar).toMatch(new RegExp(`<canvas id="${id}"[^>]*style="[^"]*width: 100%; height: auto; aspect-ratio: 1 / 1;[^"]*"[^>]*width="400px" height="400px"`));
        }
        expect(trends).not.toContain('height: 1200px');
    });
});

test.each([
    ['cfb', '245', '/charts/team-epa?team=245'],
    ['nfl', '12', '/nfl/charts/team-epa?team=12'],
] as const)('team EPA links follow the %s preview and explicit overrides', async (league, id, destination) => {
    const link = `href="${destination}"`;
    expect(await render(league, id)).not.toContain(link);
    expect(await render(league, id, { preview: true })).toContain(link);
    expect(await render(league, id, { preview: true, flagOverrides: { 'team-epa-timeline': false } })).not.toContain(link);
});
