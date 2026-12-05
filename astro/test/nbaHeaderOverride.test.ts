// With the basketball league flags 'on': every viewer's football Header carries the league switch with nba, wnba, mbb
// and wbb beside the nfl, and an admin's ?flags=<league>:off override still hides one for that request (BB-G31).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import Header from '../src/components/Header.astro';
import { FLAGS } from '../src/utils/features';

let container: AstroContainer;
// a preview header carries the search island, so the Svelte renderer is loaded
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
const render = (locals: object) => container.renderToString(Header, { locals: locals as App.Locals });
const BASKETBALL = ['nba', 'wnba', 'mbb', 'wbb'] as const;

describe('Header with the basketball league flags public', () => {
    test('the flags are public', () => {
        for (const lg of BASKETBALL) expect(FLAGS[lg]).toBe('on');
    });
    test('a public cfb viewer sees every basketball league', async () => {
        const html = await render({ league: 'cfb' });
        for (const lg of BASKETBALL) expect(html).toContain(`href="/${lg}"`);
    });
    test('a cfb viewer with an admin nba:off override loses the NBA entry', async () => {
        expect(await render({ league: 'cfb', flagOverrides: { nba: false } })).not.toContain('href="/nba"');
    });
    test('a cfb viewer in preview mode sees all four basketball leagues and the NFL in the dropdown', async () => {
        const html = await render({ league: 'cfb', preview: true });
        for (const lg of [...BASKETBALL, 'nfl']) expect(html).toContain(`href="/${lg}"`);
        expect(html).toContain('title="Switch league"');
    });
    test('an nfl viewer in preview mode sees them too, and cfb', async () => {
        const html = await render({ league: 'nfl', preview: true });
        for (const lg of BASKETBALL) expect(html).toContain(`href="/${lg}"`);
        expect(html).toMatch(/class="dropdown-item" href="\/"/);
    });
    test("an admin's ?view=preview rides the switch links, so a cookieless admin lands on the league offered", async () => {
        const html = await container.renderToString(Header, { request: new Request('https://gameonpaper.com/?view=preview'), locals: { league: 'cfb', preview: true } as App.Locals });
        for (const lg of BASKETBALL) expect(html).toContain(`href="/${lg}?view=preview"`);
        expect(html).toContain('href="/nfl?view=preview"');
    });
    test('in preview mode an admin override that turns a league off still hides it', async () => {
        const html = await render({ league: 'cfb', preview: true, flagOverrides: { wbb: false } });
        expect(html).not.toContain('href="/wbb"');
        expect(html).toContain('href="/mbb"');
    });
});
