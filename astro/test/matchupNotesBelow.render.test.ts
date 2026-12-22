// ACC-2026-0410, 'matchup-notes-below': the Matchup Builder's notes sit under the tables, each one once. Off is held
// byte for byte by matchupBuilderV2.byteIdentity.test.ts.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import MatchupRoute from '../src/components/routes/MatchupRoute.astro';

vi.mock('../src/resources/sdv', async (orig) => {
    const { team_summaries } = await import('./fixtures/cfb-summaries-2024.json');
    return {
        ...(await orig<typeof import('../src/resources/sdv')>()),
        retrieveTeamSummaries: async ({ team_id }: { team_id: string | number }) => team_summaries.filter((r: any) => String(r.team_id) === String(team_id)),
        retrieveTeamSeasonInformation: async () => null,
        retrieveMatchupHistory: async () => [],
        retrieveCfbRatings: async () => [],
    };
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const TEAMS = { awaySeason: '2024', awayTeamId: '87', homeSeason: '2024', homeTeamId: '194' };
const render = async (on: boolean | null, props: Record<string, unknown> = TEAMS, league = 'cfb') => new JSDOM(await container.renderToString(MatchupRoute, {
    props: { league, ...props } as any,
    request: new Request('https://gameonpaper.com/game/matchup'),
    // null: a visitor's request, no preview and no override
    locals: (on === null ? { league } : { league, preview: true, flagOverrides: { 'matchup-notes-below': on } }) as any,
})).window.document;
const NOTES = ['Data shown is from FBS vs FBS games only.', 'may differ from ESPN', 'Method: the margin is'];
const times = (d: Document, s: string) => d.body.textContent!.split(s).length - 1;
const below = (d: Document) => d.querySelector('[data-flag="matchup-notes-below"]');

describe('Matchup Builder notes below the tables', () => {
    test('public since 2026-12-22: a visitor with no preview or override gets the notes below, both leagues', async () => {
        for (const league of ['cfb', 'nfl']) {
            const doc = await render(null, league === 'cfb' ? TEAMS : {}, league);
            expect(below(doc)?.textContent, league).toContain(NOTES[1]);
            expect(times(doc, NOTES[1]), league).toBe(1);
        }
    }, 60_000);
    test('every note is on the page once, in the block after the last table', async () => {
        const doc = await render(true), block = below(doc)!;
        for (const n of NOTES) { expect(times(doc, n), n).toBe(1); expect(block.textContent, n).toContain(n); }
        const tables = [...doc.querySelectorAll('table')];
        expect(tables.length).toBeGreaterThan(0);
        for (const t of tables) expect(t.compareDocumentPosition(block) & 4).toBe(4);
    }, 60_000);
    test('the same words as with the flag off, in another place', async () => {
        const [on, off] = [await render(true), await render(false)];
        expect(below(off)).toBeNull();
        for (const n of NOTES) expect(times(off, n), n).toBe(1);
        const paragraphs = (d: Document) => [...d.querySelectorAll('p')].map((p) => p.textContent!.trim()).sort();
        expect(paragraphs(on)).toEqual(paragraphs(off));
    }, 60_000);
    test('no teams picked: the data notes only, no projection method', async () => {
        const block = below(await render(true, {}))!;
        expect(block.textContent).toContain(NOTES[0]);
        expect(block.textContent).toContain(NOTES[1]);
        expect(block.textContent).not.toContain('Method:');
    }, 60_000);
    test('the NFL twin has neither the FBS line nor the college method', async () => {
        const doc = await render(true, {}, 'nfl');
        expect(below(doc)!.textContent).toContain(NOTES[1]);
        expect(times(doc, NOTES[0]) + times(doc, 'Method:')).toBe(0);
    }, 60_000);
});
