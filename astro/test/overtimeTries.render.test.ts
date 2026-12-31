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
import { withoutRoot } from './helpers/astroRoot';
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
    test("takes the defense's return of one too", () => {
        const plays = raw.plays.map((p: any, i: number) => (i === first ? { ...p, type: { ...p.type, text: 'Defensive 2pt Conversion' } } : p));
        expect(decodeFootballGame(JSON.stringify({ ...raw, plays }), 'cfb', ID).plays).toHaveLength(201);
    });
    test.each([
        ['a play in regulation without one', 10, { before: null, after: null, added: null }],
        ['an overtime play that is not a try without one', raw.plays.findIndex((p: any) => p.period === 5 && !/two.point/i.test(p.type.text)), { before: null, after: null, added: null }],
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
    let overtime: string;
    beforeAll(async () => {
        const { retrieveProcessedGame } = await import('../src/resources/python');
        game = await retrieveProcessedGame(ID, 30, 'cfb');
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: GamePage } = await import('../src/components/game/GamePage.astro');
        html = await container.renderToString(GamePage, { props: { id: ID, game }, locals: locals('cfb') });
        overtime = await container.renderToString(GamePage, {
            props: { id: ID, game }, request: new Request(`https://gameonpaper.com/game/${ID}?span=ot`),
            locals: { ...locals('cfb'), flagOverrides: { 'game-span-filter': true } } as any,
        });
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
    /** one prop of the win probability chart's island, as the browser reads it */
    const chartProp = (page: string, key: string) => {
        const props = [...page.matchAll(/ props="([^"]*)"/g)].map((m) => decodeEntities(m[1])).find((p) => p.includes('"homeTeamSpread"') && p.includes('"plays"'))!;
        const unwrap = (v: any): any => (Array.isArray(v) && v[0] === 1 ? v[1].map(unwrap) : Array.isArray(v) && v[0] === 0
            ? (v[1] && typeof v[1] === 'object' ? Object.fromEntries(Object.entries(v[1]).map(([k, x]) => [k, unwrap(x)])) : v[1]) : v);
        return unwrap(JSON.parse(props)[key]);
    };
    test('the lenses and the overtime band line up with the plays drawn', () => {
        const drawn = wpChartPlays(game.plays);
        const lenses = chartProp(html, 'lenses');
        expect(lenses.map((l: any) => l.values.length)).toEqual([drawn.length, drawn.length]);
        expect(lenses.flatMap((l: any) => l.values).every(Number.isFinite)).toBe(true);
        const band = chartProp(overtime, 'spanShade');
        expect(band.to).toBe(drawn.length - 1);
        expect(drawn[band.from].period).toBe(5);
        expect(drawn[band.from - 1].period).toBeLessThan(5); // ESPN puts a 2nd-quarter play last before overtime
    });
    test('a drive of tries without one has a dash in its win probability cells and names no most important play', async () => {
        const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
        const { default: DriveRow } = await import('../src/components/game/drives/DriveRow.astro');
        const teams = game.header.competitions[0].competitors;
        const drive = async (drivePlays: any[]) => (await container.renderToString(DriveRow, {
            props: { drive: { id: '1', result: '', displayResult: '', description: '' } as any, drivePlays, prefix: 'all', expandable: true, isNeutralSite: false, homeTeam: teams[0].team, awayTeam: teams[1].team },
            locals: locals('cfb'),
        }));
        const wps = (row: string) => [...row.slice(0, row.indexOf('hiddenRow')).matchAll(/<td class="numeral[^"]*"[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]).slice(-2);
        const none = await drive([game.plays[absent[0]], game.plays[absent[1]]]);
        expect(wps(none)).toEqual(['-', '-']);
        expect(none).toMatch(/Most Important Play:<\/strong> <span>-<\/span>/);
        // beside a play the model priced, that one is the most important, even at a loss
        const priced = game.plays.find((p) => (p.wpa ?? 0) < 0)!;
        const both = await drive([game.plays[absent[0]], priced, game.plays[absent[1]]]);
        expect(decodeEntities(both)).toContain(`${priced.text} - WPA: ${wpPercent(priced.winProbability.added)}`);
    });
    test('the tables print a dash, never 0.0%, for a try without one', () => {
        expect([wpPercent(null), wpPercent(undefined), wpPercent(0), wpPercent(0.5495)]).toEqual(['-', '-', '0.0%', '55.0%']);
        const rows = html.split(/<tr\b/).filter((r) => r.includes('pbp-text') && raw.plays[absent[0]].text && decodeEntities(r).includes(raw.plays[absent[0]].text));
        const tries = rows.map((r) => [...r.matchAll(/class="numeral"[^>]*>([^<]*)<\/td>/g)].map((m) => m[1].trim()));
        expect(tries.length).toBeGreaterThanOrEqual(9);
        expect(tries.filter((t) => t[0] === '-' && t[1] === '-').length).toBeGreaterThanOrEqual(9);
        for (const side of ['Before', 'After']) {
            expect([...html.matchAll(new RegExp(`Win Probability \\(${side}\\):</strong> -<`, 'g'))].length).toBeGreaterThanOrEqual(9);
        }
        expect(withoutRoot(html)).not.toMatch(/NaN|undefined%|null%/);
    });
});
