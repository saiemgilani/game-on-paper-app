// The basketball game page's flagged panels carry the [data-flag] root the nightly flag evidence job looks for
// (scripts/flag-evidence.mjs E2). The POE and Situations panels rendered without one, so both flags failed E2 on
// 2026-12-05 while the panels were on the page. A real processor payload; no network.
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import NbaGamePage from '../src/components/nba/game/NbaGamePage.astro';
import { fromProcessor } from '../src/resources/nbaGame';
import { parseSituation, situationsFor } from '../src/utils/situations';

const game = fromProcessor(JSON.parse(readFileSync(new URL('./fixtures/nba/game_401766458_processor.json', import.meta.url)).toString()), 'nba');

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const page = (props: Record<string, unknown>) => container.renderToString(NbaGamePage, { props: { game, ...props }, locals: { league: 'nba', preview: true } as App.Locals });
/** the panel's own markup: from its wrapper (GenericPanel's `<id>-panel`) to the next panel's wrapper */
const panel = (html: string, id: string) => html.split(`id="${id}-panel"`)[1]?.split('class="panel-group')[0] ?? '';

describe('game page flag roots', () => {
    test('the POE panel carries data-flag="bball-poe", also when its read failed', async () => {
        const html = await page({ poe: null });
        expect(panel(html, 'poe')).toContain('data-flag="bball-poe"');
        // the slice is the POE panel alone: it ends before the next panel starts
        expect(panel(html, 'poe')).not.toContain('-panel"');
    });

    test('the Situations panel carries data-flag="bball-situational", also when its reads failed', async () => {
        const options = situationsFor('nba', 2026);
        const html = await page({ situations: { situation: parseSituation('leading', options), options, reads: null } });
        expect(panel(html, 'situations')).toContain('data-flag="bball-situational"');
    });

    test('neither root renders when its flag left the panel out', async () => {
        const html = await page({});
        expect(html).not.toContain('data-flag="bball-poe"');
        expect(html).not.toContain('data-flag="bball-situational"');
    });
});
