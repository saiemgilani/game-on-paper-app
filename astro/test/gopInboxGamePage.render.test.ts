// The game page's #gop-inbox flags, rendered from the real game gamePage.render.test.ts uses: G23 'game-drive-filters'
// (the Drives filter and sort bar) and G26 'decision-in-team-stats' (Fourth Down Decisions under Turnovers inside Team
// Stats). Off, neither leaves a trace; on, each renders where it should and nothing renders twice.
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';

const GAME_ID = 401729745;
const apiPayload = gunzipSync(readFileSync(new URL('./fixtures/game-401729745.json.gz', import.meta.url))).toString();
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        if (!String(url).includes(`/cfb/${GAME_ID}/process`)) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(apiPayload, { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

const FLAGS = ['game-drive-filters', 'decision-in-team-stats'];
let off = '';
let on = '';
let drives = 0;
beforeAll(async () => {
    const container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    const game = await retrieveProcessedGame(GAME_ID, 30);
    drives = (game.drives.previous ?? []).filter((d: any) => game.plays.some((p: any) => p['drive.id'] == d.id)).length;
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    const render = (value: boolean) => container.renderToString(GamePage, {
        props: { id: GAME_ID, game },
        request: new Request(`https://gameonpaper.com/game/${GAME_ID}`),
        locals: { league: 'cfb', flagOverrides: Object.fromEntries(FLAGS.map((f) => [f, value])) } as any,
    });
    [off, on] = [await render(false), await render(true)];
}, 90_000);

const count = (html: string, s: string) => html.split(s).length - 1;

describe('G23 the Drives filter and sort bar', () => {
    test('off: no bar and no row facts', () => {
        expect(off).not.toContain('data-drive-filters');
        expect(off).not.toContain('data-drive-order');
    });

    test('on: one bar, and every drive row carries its game-order place once', () => {
        expect(count(on, 'data-flag="game-drive-filters"')).toBe(1);
        expect(drives).toBeGreaterThan(10);
        const orders = [...on.matchAll(/data-drive-order="(\d+)"/g)].map((m) => Number(m[1]));
        expect(orders).toEqual([...Array(drives).keys()]);
        // the bar's choices: both offenses, the sorts, and the shading groups
        for (const s of ['data-drive-choice="team"', 'data-drive-choice="period"', 'data-drive-choice="result"', 'data-drive-choice="sort"',
            '<option value="sr">Success rate</option>', '<option value="g:score">Scoring drives</option>', '<option value="h2">2nd half</option>']) {
            expect(on).toContain(s);
        }
        expect(count(on.slice(on.indexOf('data-drive-choice="team"'), on.indexOf('data-drive-choice="period"')), '<option value="')).toBe(3);
    });
});

describe('G26 Fourth Down Decisions inside Team Stats', () => {
    test('the game has decisions, so the panel renders off', () => {
        expect(off).toContain('id="decision-summary-panel"');
        expect(off).not.toContain('data-flag="decision-in-team-stats"');
        expect(off).not.toContain('Full game, whatever the span above.');
    });

    test('on: the table sits in Team Stats after Turnovers, once, and its panel is gone', () => {
        expect(count(on, 'id="decision-summary-panel"')).toBe(1);
        expect(count(on, 'data-flag="decision-in-team-stats"')).toBe(1);
        const teamStats = on.indexOf('id="team-stats-panel"');
        const turnovers = on.indexOf('>Turnovers<', teamStats);
        const decisions = on.indexOf('data-flag="decision-in-team-stats"');
        const players = on.indexOf('id="player-stats"');
        expect(teamStats).toBeGreaterThan(0);
        expect(turnovers).toBeGreaterThan(teamStats);
        expect(decisions).toBeGreaterThan(turnovers);
        expect(players).toBeGreaterThan(decisions);
        expect(on).toContain('Full game, whatever the span above.');
        expect(on).toContain('<th class="box-heading">Fourth Down Decisions</th>');
        // the page's 4th Downs link still has its anchor
        expect(on).toContain('href="#decision-summary-panel"');
    });

    test('the Team Stats island is the same markup either way: the table is its sibling, never a slot (off stays main)', () => {
        // a slot or an {#if} inside the island would leave a <template> or Svelte markers in the flag-off page
        const island = (html: string) => html.match(/<astro-island[^>]*SituationalSection[\s\S]*?<\/astro-island>/)?.[0];
        expect(island(off)).toBeTruthy();
        expect(island(on)).toBe(island(off));
        expect(off).not.toContain('data-astro-template="decisions"');
        expect(island(on)).not.toContain('Fourth Down Decisions');
    });
});
