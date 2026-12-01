import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { metricHelp } from '../src/utils/metricHelp';
import { METHOD_NOTES } from '../src/utils/methodNotes';
import type { League } from '../src/utils/league';

// N6 metric help on the season leaderboards. The rows are the nfl-data 2025 fixture (as nflLeaderboards.render.test.ts)
// served as mock data; the help itself renders on the college boards only, since the glossary copy is the college one.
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

describe('metric help on the team leaderboard', () => {
    test('public (the flag is on): the SR% header opens the Success Rate popover, one popover per term', async () => {
        const html = await renderTeams({});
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

    test('the NFL twin gets no help: the glossary copy is FBS-only', async () => {
        expect(await renderTeams({}, 'nfl')).not.toContain('popover');
        expect(await renderPassing({}, 'nfl')).not.toContain('popover');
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
    test('public (the flag is on): EPA/DB and Pass SR% get help, Dropbacks does not', async () => {
        const html = await renderPassing({});
        expect(html.match(/<th[^>]*>EPA\/DB[^]*?<\/th>/)![0]).toContain('popovertarget="help-epa-per-play-epa-play"');
        expect(html.match(/<th[^>]*>Pass SR%[^]*?<\/th>/)![0]).toContain('popovertarget="help-successful-play-success-rate"');
        expect(html.match(/<th[^>]*>Dropbacks[^]*?<\/th>/)![0]).not.toContain('popovertarget');
        expect(count(html, 'id="help-epa-per-play-epa-play" popover')).toBe(1);
    }, 60_000);

    test('flag off: no popover', async () => {
        expect(await renderPassing({ flagOverrides: { 'metric-help': false } })).not.toContain('popover');
    }, 60_000);
});

// 'metric-help-above' (preview): the "?" moves onto its own centred line above the title. Bootstrap bottom-aligns
// header cells, so with the "?" first every title in the row sits on one baseline, help or not.
describe('metric help above the title (flag metric-help-above)', () => {
    const ABOVE = { flagOverrides: { 'metric-help-above': true } };
    const heads = (html: string) => html.match(/<th[^>]*>[^]*?<\/th>/g)!;
    // the button opens the cell, is a real focusable <button> (Enter/Space open its popover natively) with a name
    const LEADING = /^<th[^>]*><button type="button" class="btn btn-link p-0 d-block mx-auto metric-help-btn" popovertarget="help-[a-z0-9-]+" aria-label="What is [^"]+\?"><i class="bi bi-question-circle" aria-hidden="true"><\/i><\/button>(?:<abbr |[^<\s])/;

    test('team board: every "?" opens its header cell, before the title; the same buttons as today', async () => {
        const html = await renderTeams(ABOVE);
        const withHelp = heads(html).filter((h) => h.includes('popovertarget'));
        for (const h of withHelp) expect(h).toMatch(LEADING);
        // the same set of buttons the public render has (incl. the phone-only copy of the sorted column), just moved
        expect(count(html, 'popovertarget=')).toBe(count(await renderTeams({}), 'popovertarget='));
        expect(withHelp.length).toBeGreaterThan(0);
        expect(html).toMatch(/<button[^>]*popovertarget="help-successful-play-success-rate"[^>]*>[^]*?<\/button>SR% <i/);
        expect(html).toContain(`</button><abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <i`);
        // no "?" is left after a title, and a title without help is untouched
        expect(html).not.toContain('align-baseline metric-help-btn');
        expect(html.match(/<th[^>]*>Yards\/Play[^]*?<\/th>/)![0]).not.toContain('popovertarget');
        expect(count(html, ' popover ')).toBe(4);
    }, 60_000);

    test('player board: the same placement', async () => {
        const html = await renderPassing(ABOVE);
        const withHelp = heads(html).filter((h) => h.includes('popovertarget'));
        for (const h of withHelp) expect(h).toMatch(LEADING);
        expect(count(html, 'popovertarget=')).toBe(count(await renderPassing({}), 'popovertarget='));
        expect(html).toMatch(/<button[^>]*popovertarget="help-epa-per-play-epa-play"[^>]*>[^]*?<\/button>EPA\/DB <i/);
        expect(html).not.toContain('align-baseline metric-help-btn');
        expect(html.match(/<th[^>]*>Dropbacks[^]*?<\/th>/)![0]).not.toContain('popovertarget');
    }, 60_000);

    test('it moves help, never adds it: metric-help off or the NFL twin still render none', async () => {
        expect(await renderTeams({ flagOverrides: { 'metric-help': false, 'metric-help-above': true } })).not.toContain('popover');
        expect(await renderPassing({ flagOverrides: { 'metric-help': false, 'metric-help-above': true } })).not.toContain('popover');
        expect(await renderTeams(ABOVE, 'nfl')).not.toContain('popover');
    }, 60_000);

    test('public (preview flag, no cookie): the "?" stays after the title', async () => {
        const html = await renderTeams({});
        expect(html).not.toContain('d-block mx-auto metric-help-btn');
        expect(html).toContain(`<abbr title="${ADJ_TITLE}">Adj EPA/Play</abbr> <button`);
    }, 60_000);
});
