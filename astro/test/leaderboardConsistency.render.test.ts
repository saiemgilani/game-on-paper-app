import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { League } from '../src/utils/league';
import { entryIsPublic, generateGlossaryItems, type GlossaryEntry } from '../src/resources/glossary';
import { FLAGS } from '../src/utils/features';
import { playerBoardSort } from '../src/utils/players';
import { withoutRoot } from './helpers/astroRoot';

// TFD-5g: the consistency columns (game-to-game sigma, floor, ceiling, boom and bust rates) on the CFB player boards,
// behind 'leaderboard-consistency'. The rows are the 2026 release's own (fixtures/cfb-player-consistency-2026.json).
const fx = JSON.parse(readFileSync(new URL('./fixtures/cfb-player-consistency-2026.json', import.meta.url)).toString());
const nfl = JSON.parse(readFileSync(new URL('./fixtures/nfl-summaries-2025.json', import.meta.url)).toString());

const reads = vi.hoisted(() => ({ calls: [] as unknown[][], edit: undefined as undefined | ((rows: any[]) => any[]) }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200, headers: { 'content-type': 'application/json' } }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePlayerSummaries: async (...a: unknown[]) => {
        reads.calls.push(a);
        const rows = a[7] === 'nfl' ? nfl.passing : fx[a[1] as string];
        return reads.edit ? reads.edit(rows) : rows;
    },
}));
beforeEach(() => { reads.calls = []; reads.edit = undefined; });

/** As the basketball byte-identity tests: the checkout root (island component-urls), island uids and scoped-style ids are host bytes. */
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function render(category: string, metric: string, locals: Record<string, unknown>, league: League = 'cfb', season = 2026) {
    const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
    return container.renderToString(Page, {
        props: { season, category, metric },
        request: new Request(`https://gameonpaper.com/year/${season}/players/${category}?sort=${metric}`),
        locals: { league, ...locals } as any, // the container needs only these; Locals' cfContext is a Workers runtime field
    });
}

// weekly-leaders (on) is off too: these renders are main's boards before either, not boards whose week read came back empty
// 'cfb-conference-ladder' is public and adds a Conferences entry to the college header: off in main's boards
const OFF = { 'glossary-term-pages': false, 'leaderboard-consistency': false, 'leaderboards-v2': false, 'leaderboard-class-filter': false, 'weekly-leaders': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false, 'usage-leaderboard': false, 'football-count-grouping': false, 'print-export': false };
const ON = { 'leaderboard-consistency': true };

describe('flag off: the boards are byte for byte main\'s', () => {
    // the snapshots were written by main's code (2ab8b4622), before this change; since #607 they carry the board's three
    // collapsed sizer rows (PlayerLeaderboardTable), which no flag here touches
    const cases: [string, string][] = [['passing', 'TEPA'], ['rushing', 'TEPA'], ['receiving', 'TEPA'], ['rushing', 'EPAplay_p10'], ['rushing', 'boom_rate']];
    for (const [category, metric] of cases) {
        // the flag is public ('on'), so the anonymous viewer turns it off by override; 'metric-help-above' is public too, and
        // moves every header's "?", so the public render turns it off by override as well
        test(`anonymous, flag overridden off: ${category} ?sort=${metric}`, async () => {
            const html = await render(category, metric, { flagOverrides: { 'leaderboard-consistency': false, 'leaderboard-class-filter': false, 'weekly-leaders': false, 'metric-help-above': false, 'cfb-conference-ladder': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'game-finder': false } });
            await expect(normalize(html)).toMatchFileSnapshot(`./__consistency_byte_identity__/${category}-${metric}.html`);
        });
        test(`preview viewer, flag overridden off: ${category} ?sort=${metric}`, async () => {
            const html = await render(category, metric, { preview: true, flagOverrides: OFF });
            await expect(normalize(html)).toMatchFileSnapshot(`./__consistency_byte_identity__/preview-${category}-${metric}.html`);
        });
    }
    test('the NFL board ignores the flag', async () => {
        // 'nfl-ngs' (a preview flag the preview cookie turns on) adds its own link to the NFL board, and the NFL's own
        // consistency, filter and week flags their own columns and selects; this snapshot is about the college flag
        const html = await render('passing', 'TEPA', { preview: true, flagOverrides: { ...ON, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF, 'nfl-metric-help': false, 'game-finder': false, 'usage-leaderboard': false, 'nfl-ngs': false, 'nfl-leaderboard-consistency': false, 'nfl-leaderboard-division-filter': false, 'nfl-weekly-leaders': false, 'football-count-grouping': false, 'print-export': false, 'leaderboards-v2': false } }, 'nfl', 2025);
        await expect(normalize(html)).toMatchFileSnapshot('./__consistency_byte_identity__/nfl-passing-TEPA.html');
    });
});

/** A row's cell texts, by the player's name; the consistency columns are its last five. */
function cells(html: string, name: string): string[] {
    const tr = html.split('<tr>').find((t) => t.includes(`<strong>${name}</strong>`));
    if (!tr) throw new Error(`no row for ${name}`);
    return [...tr.split('</tr>')[0].matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1].trim());
}
const TITLES = ['Game σ', 'Floor', 'Ceiling', 'Boom %', 'Bust %'];
const TERMS = ['Game-to-game spread (σ)', 'Floor (EPA/play)', 'Ceiling (EPA/play)', 'Boom rate', 'Bust rate'];

describe('flag on: the five columns on the 2026 boards, as the release publishes them', () => {
    test('the flag is public', () => {
        expect(FLAGS['leaderboard-consistency']).toBe('on');
    });

    // the release's own numbers (fixtures/cfb-player-consistency-2026.json), at the board's 2-decimal / 1-decimal-% format
    const leaders: [string, string, string[]][] = [
        ['passing', 'Darian Mensah', ['0.26', '0.13', '0.75', '18.2%', '27.3%']],
        ['rushing', 'Jackson Gutierrez', ['0.54', '0.06', '0.74', '10.0%', '10.0%']],
        ['receiving', 'Jeremiah Smith', ['0.57', '0.39', '1.78', '25.0%', '8.3%']],
    ];
    for (const [category, name, want] of leaders) {
        test(`${category}: the headers follow the category's own, and ${name}'s cells are the release's`, async () => {
            const html = await render(category, 'TEPA', { preview: true });
            const at = TITLES.map((t) => html.indexOf(`>${t}`));
            expect(html.indexOf('>EPA<')).toBeGreaterThan(-1);
            expect(at.every((i) => i > html.indexOf('>EPA<'))).toBe(true);
            expect(at).toEqual([...at].sort((x, y) => x - y));
            expect(cells(html, name).slice(-5)).toEqual(want);
            // the dropdown island offers them too
            expect(html).toMatch(/<astro-island[^>]*PlayerMetricDropdown[^>]*consistency/);
        });
    }

    test('an anonymous viewer gets all five; a viewer with the flag overridden off gets none of it', async () => {
        const anonymous = await render('rushing', 'TEPA', {});
        for (const t of TITLES) expect(anonymous).toContain(`>${t}`);
        for (const locals of [{ flagOverrides: { 'leaderboard-consistency': false } }, { preview: true, flagOverrides: OFF }]) {
            const html = await render('rushing', 'TEPA', locals);
            for (const t of TITLES) expect(html).not.toContain(`>${t}`);
        }
    });

    test('Floor sorts by value over the qualifiers: the read filters on TEPA_rank, the highest floor leads, Rk is the position', async () => {
        const html = await render('rushing', 'EPAplay_p10', { preview: true });
        expect(reads.calls).toHaveLength(1);
        const [, , , sortBy, ascending, , , , , filters] = reads.calls[0];
        expect([sortBy, ascending, filters]).toEqual(['EPAplay_p10', false, { TEPA_rank__isnull: 'false' }]);
        // LaNorris Sellers has the fixture's best floor (0.2258)
        expect(cells(html, 'LaNorris Sellers')[0]).toBe('1');
        expect(html.indexOf('<strong>LaNorris Sellers</strong>')).toBeLessThan(html.indexOf('<strong>Jackson Gutierrez</strong>'));
    });

    test('Boom % sorts by its published rank, with no extra filter', async () => {
        await render('rushing', 'boom_rate', { preview: true });
        const [, , , sortBy, ascending, , , , , filters] = reads.calls[0];
        expect([sortBy, ascending, filters]).toEqual(['boom_rate_rank', true, undefined]);
        expect(playerBoardSort('rushing', 'boom_rate', true)).toEqual({ sortBy: 'boom_rate_rank', ranked: true });
        // flag off, the sort is what it was (an unknown metric reads its _rank)
        expect(playerBoardSort('rushing', 'EPAplay_p10')).toEqual({ sortBy: 'EPAplay_p10_rank', ranked: true });
    });

    test('a Group of 6 board keeps the qualifier filter on each of its reads', async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        await container.renderToString(Page, {
            props: { season: 2026, category: 'rushing', metric: 'bust_rate' },
            request: new Request('https://gameonpaper.com/year/2026/players/rushing?sort=bust_rate&tier=g6'),
            locals: { league: 'cfb', preview: true } as any,
        });
        expect(reads.calls.length).toBeGreaterThan(0);
        for (const c of reads.calls) expect(c[9]).toMatchObject({ TEPA_rank__isnull: 'false' });
    });

    test('a null (under 3 games, so every row early in a season) is a blank cell, not NaN', async () => {
        reads.edit = (rows) => rows.map((r) => ({ ...r, EPAplay_sd: null, EPAplay_p10: null, EPAplay_p90: null, boom_rate: null, bust_rate: null }));
        const html = await render('rushing', 'TEPA', { preview: true });
        expect(cells(html, 'Jackson Gutierrez').slice(-5)).toEqual(['', '', '', '', '']);
        expect(withoutRoot(html)).not.toContain('NaN');
    });

    test('each header has its own glossary help, not the EPA/play entry its EPAplay_ key would otherwise match', async () => {
        const html = await render('rushing', 'TEPA', { preview: true, flagOverrides: { 'glossary-term-pages': false } });
        for (const t of TERMS) expect(html).toContain(`aria-label="What is ${t}?"`);
        expect(html).toContain('position 1 + 0.1 × (games − 1)');
        // the flag is public, so /glossary/ prerenders them and each help links to its own entry there, as the category's do
        const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        for (const t of TERMS) {
            expect(html).toMatch(new RegExp(`popover class="metric-help border rounded p-2 small bg-body text-body"><a href="/glossary/#[^"]+"><strong>${esc(t)}</strong></a>`));
        }
        expect(html).toMatch(/<a href="\/glossary\/#[^"]+"><strong>Expected points added \(EPA\)<\/strong><\/a>/);
    });

    test('only Boom %, the one with a published percentile, is shaded', async () => {
        const html = await render('rushing', 'TEPA', { preview: true });
        const tr = html.split('<tr>').find((t) => t.includes('<strong>Jackson Gutierrez</strong>'))!;
        const classes = [...tr.split('</tr>')[0].matchAll(/<td class="([^"]*)"/g)].map((m) => m[1]).slice(-5);
        // Gutierrez's boom_rate_pct is 27.0: the ramp's level 3
        expect(classes.map((c) => /hulk-bg-level-/.test(c))).toEqual([false, false, false, true, false]);
        expect(classes[3]).toContain('hulk-bg-level-3');
    });

    test('an "NA" from the API is blank too', async () => {
        reads.edit = (rows) => rows.map((r) => ({ ...r, EPAplay_p10: 'NA', bust_rate: 'NA' }));
        const html = await render('rushing', 'TEPA', { preview: true });
        const c = cells(html, 'Jackson Gutierrez').slice(-5);
        expect([c[1], c[4]]).toEqual(['', '']);
        expect(withoutRoot(html)).not.toContain('NaN');
    });
});

describe('glossary: the entries are in the source, and the prerendered page shows them only once the flag is on', () => {
    test('on /glossary/ now that the flag is on, and for metric help; the held entries are the only difference', () => {
        const page = [...generateGlossaryItems().values()].flat().map((e) => e.term);
        const help = [...generateGlossaryItems(true).values()].flat().map((e) => e.term);
        for (const t of TERMS) {
            expect(page).toContain(t);
            expect(help).toContain(t);
        }
        // every entry held back by a flag that is not 'on' (any other preview surface's), or by leagues none of which is
        // public yet (a basketball term while its leagues are in preview), is the only difference
        const leaguesHeld = (e: GlossaryEntry) => !entryIsPublic(e);
        // keyed by name and sport: a name can be in both sports with its own definition ("Garbage time")
        const key = (e: GlossaryEntry) => `${e.term}|${(e.sports ?? []).join(' ')}`;
        const held = [...generateGlossaryItems(true).values()].flat().filter((e) => (e.flag && FLAGS[e.flag] !== 'on') || leaguesHeld(e)).map(key);
        expect(TERMS.some((t) => held.includes(`${t}|football`))).toBe(false);
        expect([...generateGlossaryItems(true).values()].flat().map(key).filter((k) => !held.includes(k)))
            .toEqual([...generateGlossaryItems().values()].flat().map(key));
    });

    test('each entry names its percentile, threshold and minimum games', () => {
        const byTerm = new Map([...generateGlossaryItems(true).values()].flat().map((e) => [e.term, e.definition]));
        for (const t of TERMS) expect(byTerm.get(t)).toContain('fewer than 3 such games');
        expect(byTerm.get('Floor (EPA/play)')).toContain('10th percentile');
        expect(byTerm.get('Ceiling (EPA/play)')).toContain('90th percentile');
        expect(byTerm.get('Boom rate')).toContain('more than one σ above');
        expect(byTerm.get('Bust rate')).toContain('more than one σ below');
        expect(byTerm.get('Game-to-game spread (σ)')).toContain('population standard deviation');
    });
});
