// TFD-15: with 'ball-spot-strip' off (the admin override; the flag is on), the game header renders byte for byte as
// main's, live or final. The snapshots in __ball_spot_byte_identity__/ were written by main's code (6d1dd4153),
// before the flag existed, from the real /process payloads below (fixtures/README.md); this file imports nothing
// the change added under src/, so it runs unchanged on both.
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { Settings } from 'luxon';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { loadGzJson } from './helpers/tables';
import { liveAt } from './helpers/liveGame';

// CMU at OKST 2016 and JAX at CLE 2026, both final. "Live" = the same payload cut after one play, with ESPN's
// in-progress status: play 51 (CFB) and 31 (NFL) end inside the 20, play 10 (both) between the 20s.
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;

let container: AstroContainer;
const zone = Settings.defaultZone;
beforeAll(async () => {
    // a final header carries its kickoff formatted on the server, in the process's zone: pinned, as the snapshots were
    Settings.defaultZone = 'America/New_York';
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
afterAll(() => { Settings.defaultZone = zone; });
// the checkout's absolute path (island component-urls), island uids and scoped-style ids vary by machine and render
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

async function header(league: 'cfb' | 'nfl', game: any, locals: Record<string, unknown> = {}) {
    const { default: GameHeader } = await import('../src/components/game/GameHeader.astro');
    return normalize(await container.renderToString(GameHeader, { props: { game }, locals: { league, ...locals } as any }));
}

// the flag is 'on', so "off" is the admin override
const OFF = { flagOverrides: { 'ball-spot-strip': false } };

describe('ball-spot-strip off: the game header is main\'s, byte for byte', () => {
    const cases = { cfb: [51, 10], nfl: [31, 10] } as const;
    for (const league of ['cfb', 'nfl'] as const) {
        const game = loadGzJson(FIXTURES[league]);
        for (const at of cases[league]) {
            test(`[${league}] live after play ${at}`, async () => {
                await expect(await header(league, liveAt(game, at), OFF)).toMatchFileSnapshot(`./__ball_spot_byte_identity__/${league}-live-${at}.html`);
            });
        }
        test(`[${league}] final`, async () => {
            await expect(await header(league, game, OFF)).toMatchFileSnapshot(`./__ball_spot_byte_identity__/${league}-final.html`);
        });
    }
});
