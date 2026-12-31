/**
 * An overtime game whose two-point tries carry no win probability: Georgia Tech at Georgia, Nov 29, 2024, eight
 * overtimes. ESPN gives most tries of that shootout a score the game never had, so sportsdataverse-py leaves the
 * model's number out (null) on 12 of the game's 201 plays. The page shows the rest of the game, and "-" there.
 * The fixture is the processor's own answer (test/fixtures/README.md).
 */
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { decodeFootballGame } from '../src/resources/footballResponse';
import type { ProcessedGame } from '../src/resources/python';
import { wpChartPlays } from '../src/utils/gameCharts';
import { wpPercent } from '../src/utils/numberDisplay';
import { decodeEntities, loadGzJson, locals } from './helpers/tables';

const ID = 401628439;
const raw = loadGzJson(`game-${ID}.json.gz`);
const absent: number[] = raw.plays.flatMap((p: any, i: number) => (p.winProbability.before === null ? [i] : []));

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(JSON.stringify(raw), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [], retrieveTeamSummaries: async () => [], retrieveTeamSeasonInformation: async () => null, retrieveMatchupHistory: async () => [],
}));

describe('the response check', () => {
    // one play's win probability changed, the rest of the real game as it came
    const withPlay = (index: number, wp: object) => JSON.stringify({ ...raw, plays: raw.plays.map((p: any, i: number) => (i === index ? { ...p, winProbability: { ...p.winProbability, ...wp } } : p)) });
    const first = absent[0];

    test('takes the overtime tries that have none', () => {
        expect(absent).toHaveLength(12);
        expect(absent.every((i) => raw.plays[i].period >= 7 && raw.plays[i].type.text.startsWith('Two Point'))).toBe(true);
        expect(decodeFootballGame(JSON.stringify(raw), 'cfb', ID).plays).toHaveLength(201);
    });
    test.each([
        ['a play in regulation without one', 10, { before: null, after: null, added: null }],
        ['half of one', first, { before: 0.5 }],
        ['a change with nothing before it', first, { added: 0.1 }],
        ['a chance past 1 after the play', first, { after: 1.2 }],
        ['text', first, { before: '' }],
    ])('still refuses %s', (_, index, wp) => {
        expect(() => decodeFootballGame(withPlay(index, wp), 'cfb', ID)).toThrow(`invalid probabilities at index ${index}`);
    });
});

describe('the game page', () => {
    let game: ProcessedGame;
    let html: string;
    beforeAll(async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        game = await retrieveProcessedGame(ID, 30, 'cfb');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        html = await container.renderToString(GamePage, { props: { id: ID, game }, locals: locals('cfb') });
        if (process.env.DUMP_HTML) (await import('node:fs')).writeFileSync(process.env.DUMP_HTML, html);
    });

    test('excitement leaves out a swing with no number on one side, as the share card counts it', () => {
        // python/excitement.py `_gei` on the same payload
        expect(game.gei).toBeCloseTo(5.623626229307305, 10);
    });
    test('the chart draws the plays that have a number', () => {
        const drawn = wpChartPlays(game.plays);
        expect(drawn).toHaveLength(raw.plays.filter((p: any) => p.scrimmage_play).length - 12);
        expect(drawn.every((p) => Number.isFinite(p.winProbability.before))).toBe(true);
    });
    test('the tables print a dash, never 0.0%, for a try without one', () => {
        expect([wpPercent(null), wpPercent(undefined), wpPercent(0), wpPercent(0.5495)]).toEqual(['-', '-', '0.0%', '55.0%']);
        const rows = html.split(/<tr\b/).filter((r) => r.includes('pbp-text') && raw.plays[absent[0]].text && decodeEntities(r).includes(raw.plays[absent[0]].text));
        const tries = rows.map((r) => [...r.matchAll(/class="numeral"[^>]*>([^<]*)<\/td>/g)].map((m) => m[1].trim()));
        expect(tries.length).toBeGreaterThanOrEqual(9);
        expect(tries.filter((t) => t[0] === '-' && t[1] === '-').length).toBeGreaterThanOrEqual(9);
        expect(html).toMatch(/Win Probability \(Before\):<\/strong> -</);
        expect(html).not.toMatch(/NaN|undefined%|null%/);
    });
});
