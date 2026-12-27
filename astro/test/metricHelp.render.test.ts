import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { NFL_METRIC_HELP } from '../src/utils/nflMetricHelp';
import { METRIC_GLOSSARY_TERMS } from '../src/utils/constants';
import { metricHelp } from '../src/utils/metricHelp';
import { METHOD_NOTES } from '../src/utils/methodNotes';
import type { League } from '../src/utils/league';

// N6 metric help on the season leaderboards. The rows are the nfl-data 2025 fixture (as nflLeaderboards.render.test.ts)
// served as mock data. The glossary copy is the college one, so the NFL boards have their own ('nfl-metric-help').
const fx = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url)).toString());

// No read reaches the network: anything the resource mocks below leave to the real module
// (meta, games, splits, percentiles, boards) answers an empty body, and is recorded.
const net = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => (net.calls.push(String(url)), new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } })),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async () => fx.team_summaries,
    retrievePlayerSummaries: async () => fx.passing,
    retrievePercentiles: async () => [],
}));

// the Adj EPA hover is the method note itself
const ADJ_TITLE = METHOD_NOTES.adjusted;

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function renderTeams(locals: Record<string, unknown>, league: League = 'cfb') {
    const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category: 'offensive', metric: modifyMetricForCategory('offensive', 'net_adj_epa') },
        request: new Request('https://gameonpaper.com/year/2025/teams/offensive'),
        locals: { league, ...locals } as any, // the container needs only these; Locals' cfContext is a Workers runtime field
    });
}

async function renderPassing(locals: Record<string, unknown>, league: League = 'cfb') {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season: 2025, category: 'passing', metric: 'EPAplay' },
        request: new Request('https://gameonpaper.com/year/2025/players/passing'),
        locals: { league, ...locals } as any, // the container needs only these; Locals' cfContext is a Workers runtime field
    });
}

const count = (html: string, s: string) => html.split(s).length - 1;
// 'metric-help-above' is public: a render with the "?" after the title turns it off by override
const AFTER = { flagOverrides: { 'metric-help-above': false } };
// 'nfl-metric-help' is public: the NFL boards without their own help turn it off by override
const NFL_OFF = { flagOverrides: { 'nfl-metric-help': false } };

describe('metric help on the team leaderboard', () => {
    test('public, the "?" after the title (metric-help-above overridden off): the SR% header opens the Success Rate popover, one popover per term', async () => {
        // 'metric-help-above' is public, so this render of the "?" after the title turns it off by override
        const html = await renderTeams(AFTER);
        const sr = html.match(/<th[^>]*>SR%[^]*?<\/th>/)![0];
        expect(sr).toContain('popovertarget="help-successful-play-success-rate"');
        expect(count(html, 'id="help-successful-play-success-rate" popover')).toBe(1);
        const pop = html.match(/<div id="help-successful-play-success-rate" popover[^]*?<\/div><\/div>/)![0];
        expect(pop).toContain(metricHelp('success_off')!.definition);
        expect(pop).toContain('href="/glossary/#successful-play-success-rate"');
        // SR%, Pass SR%, Rush SR% share one; EPA/Play, EPA/DB, EPA/Rush share one; Adj EPA; Havoc
        expect(count(html, 'popovertarget="help-successful-play-success-rate"')).toBe(3);
        expect(count(html, ' popover ')).toBe(4);
        // Yards/Play has no glossary entry, so no button
        expect(html.match(/<th[^>]*>Yards\/Play[^]*?<\/th>/)![0]).not.toContain('popovertarget');
        // the hover stays alongside the button
        expect(html).toContain(`<abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <button`);
    }, 60_000);

    test("'glossary-term-pages' in preview: each popover's name links the term's page; off, the board is the same without that flag", async () => {
        const at = (on: boolean) => ({ flagOverrides: { 'glossary-term-pages': on } });
        const [on, off] = [await renderTeams(at(true)), await renderTeams(at(false))];
        const page = '<a href="/glossary/successful-play-success-rate" data-flag="glossary-term-pages">';
        expect(on).toContain(page);
        expect(count(on, 'data-flag="glossary-term-pages"')).toBe(count(on, ' popover '));
        expect(off).not.toContain('glossary-term-pages');
        // the links are all that changes (Astro's island ids aside)
        const plain = (html: string) => html.replace(/uid="[^"]*"/g, '');
        expect(plain(on).replace(/<a href="\/glossary\/([a-z0-9-]+)" data-flag="glossary-term-pages">/g, '<a href="/glossary/#$1">')).toBe(plain(off));
        expect(await renderPassing(at(true))).toContain('<a href="/glossary/epa-per-play-epa-play" data-flag="glossary-term-pages">');
        expect(await renderTeams(at(true), 'nfl')).not.toContain('glossary-term-pages');
    }, 60_000);

    test('the NFL twin gets no help while nfl-metric-help is off: the glossary copy is FBS-only', async () => {
        expect(await renderTeams(NFL_OFF, 'nfl')).not.toContain('popover');
        expect(await renderPassing(NFL_OFF, 'nfl')).not.toContain('popover');
    }, 60_000);

    test('the NFL Adj EPA hover is the NFL note, never the FBS one', async () => {
        const html = await renderTeams({}, 'nfl');
        expect(html).toContain(`<abbr title="${METHOD_NOTES.adjustedNfl}">Adj EPA/Play</abbr>`);
        expect(html).not.toContain(ADJ_TITLE);
    }, 60_000);

    test('flag off: no popover, the abbr hover unchanged', async () => {
        const html = await renderTeams({ flagOverrides: { 'metric-help': false } });
        expect(html).not.toContain('popover');
        expect(html).toContain(`<abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <i`);
    }, 60_000);
});

describe('metric help on the player leaderboard', () => {
    test('public, the "?" after the title (metric-help-above overridden off): EPA/DB and Pass SR% get help, Dropbacks does not', async () => {
        // 'metric-help-above' is public, so this render of the "?" after the title turns it off by override
        const html = await renderPassing(AFTER);
        expect(html.match(/<th[^>]*>EPA\/DB[^]*?<\/th>/)![0]).toContain('popovertarget="help-epa-per-play-epa-play"');
        expect(html.match(/<th[^>]*>Pass SR%[^]*?<\/th>/)![0]).toContain('popovertarget="help-successful-play-success-rate"');
        expect(html.match(/<th[^>]*>Dropbacks[^]*?<\/th>/)![0]).not.toContain('popovertarget');
        expect(count(html, 'id="help-epa-per-play-epa-play" popover')).toBe(1);
    }, 60_000);

    test('flag off: no popover', async () => {
        expect(await renderPassing({ flagOverrides: { 'metric-help': false } })).not.toContain('popover');
    }, 60_000);
});

// 'metric-help-above' (public): the "?" is drawn on its own centred line above the title (flex column-reverse), so
// in Bootstrap's bottom-aligned header row every title sits on one baseline, help or not. The title stays first in
// the DOM, so a header cell's accessible name still starts with the metric, not "What is ...?".
describe('metric help above the title (flag metric-help-above)', () => {
    const ABOVE = { flagOverrides: { 'metric-help-above': true } };
    const heads = (html: string) => html.match(/<th\b(?!ead)[^>]*>[^]*?<\/th>/g)!;
    // per header cell: its visible text and the popover its "?" opens (null without help)
    const pairs = (html: string) => heads(html).map((h) => [h.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(), h.match(/popovertarget="([^"]+)"/)?.[1] ?? null]);
    // title (and sort arrow) first, then a real focusable <button> (Enter/Space open its popover natively) with a name
    const ABOVE_CELL = /^<th[^>]*><span class="metric-help-above d-inline-flex flex-column-reverse align-items-center"><span>(?!<button)[^]+? <i class="bi bi-arrow-[a-z]+"[^>]*><\/i><\/span><button type="button" class="btn btn-link p-0 metric-help-btn" popovertarget="help-[a-z0-9-]+" aria-label="What is [^"]+\?"><i class="bi bi-question-circle" aria-hidden="true"><\/i><\/button><\/span><\/th>$/;

    for (const [board, render] of [['team', renderTeams], ['player', renderPassing]] as const) {
        test(`${board} board: every "?" sits above its title, same columns and popovers as the "?"-after-the-title render`, async () => {
            const html = await render(ABOVE);
            const withHelp = heads(html).filter((h) => h.includes('popovertarget'));
            expect(withHelp.length).toBeGreaterThan(0);
            for (const h of withHelp) expect(h.trim()).toMatch(ABOVE_CELL);
            // moved, not added or re-targeted: the same (column, popover) pairs as today, incl. the phone-only sorted copy
            expect(pairs(html)).toEqual(pairs(await render(AFTER)));
            // no "?" is left after a title, and a cell without help has no wrapper
            expect(html).not.toContain('align-baseline metric-help-btn');
            for (const h of heads(html).filter((x) => !x.includes('popovertarget'))) expect(h).not.toContain('metric-help-above');
        }, 60_000);
    }

    test('the titles: SR%, the Adj EPA hover and EPA/DB come before their "?"', async () => {
        const teams = await renderTeams(ABOVE);
        expect(teams).toMatch(/<span>SR% <i[^>]*><\/i><\/span><button[^>]*popovertarget="help-successful-play-success-rate"/);
        expect(teams).toContain(`<span><abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <i`);
        expect(teams.match(/<th\b(?!ead)[^>]*>Yards\/Play[^]*?<\/th>/)![0]).not.toContain('popovertarget');
        expect(count(teams, ' popover ')).toBe(4);
        expect(await renderPassing(ABOVE)).toMatch(/<span>EPA\/DB <i[^>]*><\/i><\/span><button[^>]*popovertarget="help-epa-per-play-epa-play"/);
    }, 60_000);

    test('it moves help, never adds it: metric-help off, or the NFL twin with its own help off, still render none', async () => {
        const off = { flagOverrides: { 'metric-help': false, 'metric-help-above': true } };
        const nflOff = { flagOverrides: { 'nfl-metric-help': false, 'metric-help-above': true } };
        for (const html of [await renderTeams(off), await renderPassing(off), await renderTeams(nflOff, 'nfl'), await renderPassing(nflOff, 'nfl')]) {
            expect(html).not.toContain('popover');
            expect(html).not.toContain('metric-help-above');
        }
    }, 60_000);

    test('the gate: the flag is public, so an anonymous viewer gets it; with the flag overridden off the "?" stays after the title', async () => {
        expect(await renderTeams({})).toContain(`<span><abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <i`);
        const off = await renderTeams(AFTER);
        expect(off).not.toContain('metric-help-above');
        expect(off).toContain(`<abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <button`);
    }, 60_000);
});

// ACC-2026-0421
describe("the NFL boards' own help (flag nfl-metric-help)", () => {
    const NFL_ON = { flagOverrides: { 'nfl-metric-help': true } };
    test('public since 2026-12-22: a visitor with no preview or override gets it on both boards', async () => {
        expect(await renderTeams({}, 'nfl')).toContain('data-flag="nfl-metric-help"');
        expect(await renderPassing({}, 'nfl')).toContain('data-flag="nfl-metric-help"');
    }, 60_000);
    test('no definition speaks of college, and every one is under a glossary term name', () => {
        const names = new Set(METRIC_GLOSSARY_TERMS.map(([, name]) => name));
        for (const [name, text] of Object.entries(NFL_METRIC_HELP)) {
            expect(names.has(name), name).toBe(true);
            expect(text, name).not.toMatch(/\bFBS\b|\bFCS\b|college|conference|href=/i);
        }
    });
    test('an NFL key never falls back to the college copy; the college one is unchanged', () => {
        for (const key of ['net_adj_epa', 'success_off', 'EPAplay', 'havoc_def']) {
            const [nfl, cfb] = [metricHelp(key, 'football', 'nfl'), metricHelp(key)!];
            expect(nfl, key).toMatchObject({ slug: cfb.slug, term: cfb.term, definition: NFL_METRIC_HELP[cfb.term], href: null });
            expect(cfb.href, key).toBe(`/glossary/#${cfb.slug}`);
        }
        expect(metricHelp('yards_off', 'football', 'nfl')).toBeNull();
    });
    test('a term the net board shares with the one-sided boards says net is offense minus defense', () => {
        for (const key of ['EPAplay_margin', 'success_margin', 'net_adj_epa']) expect(metricHelp(key, 'football', 'nfl')!.definition, key).toContain('On the net board it is offense minus defense');
    });
    for (const [board, render] of [['team', renderTeams], ['player', renderPassing]] as const) {
        test(`${board} board: the college twin's buttons, NFL definitions, no glossary link`, async () => {
            const targets = (html: string) => [...new Set([...html.matchAll(/popovertarget="([^"]+)"/g)].map((m) => m[1]))].sort();
            const html = await render(NFL_ON, 'nfl');
            expect(targets(html).length).toBeGreaterThan(0);
            const college = targets(await render({}));
            for (const t of targets(html)) {
                expect(college).toContain(t);
                expect(count(html, `id="${t}" popover`)).toBe(1);
            }
            const pops = html.match(/<div id="help-[^"]+" popover[^]*?<\/div><\/div>/g)!;
            expect(pops).toHaveLength(targets(html).length);
            for (const p of pops) {
                expect(p).not.toMatch(/FBS|college|\/glossary\//i);
                const [, term, definition] = p.match(/<strong>(.+?)<\/strong><div>([^]+)<\/div><\/div>$/)!;
                expect(definition, term).toBe(NFL_METRIC_HELP[term]);
            }
            expect(html).toContain('data-flag="nfl-metric-help"');
            const off = await render({ flagOverrides: { 'nfl-metric-help': false } }, 'nfl');
            expect(off).not.toMatch(/metric-help|popovertarget|nfl-metric-help/);
            // the college board does not read the flag
            expect(await render(NFL_ON)).toBe(await render({ flagOverrides: { 'nfl-metric-help': false } }));
        }, 60_000);
    }
});
