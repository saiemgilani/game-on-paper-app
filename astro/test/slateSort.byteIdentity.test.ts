// TFD-3: with 'slate-sorts' off (its default for the public), the CFB and NFL scoreboards render byte for byte as
// main's, with a `?sort=` on the URL or not (the parameter is never read). The snapshots in __slate_sort_byte_identity__/
// were written by main's code (af0b1854a, this branch's base), before the flag existed, from the real slates below
// (fixtures/README.md); this file imports nothing from src/ that the change added, so with its test helper
// (helpers/liveSlate.ts) it runs unchanged on both. nfl.html was refreshed once, for the border legend's NFL rows
// (Gray and Green only; test/scoreboardLegend.render.test.ts), the only byte difference. cfb-live.html was refreshed
// once, when the phone rows of a page without a sort control began listing its games in progress first under one
// "Live now" header (test/scoreboardLivePhone.render.test.ts): its two live games moved there, and the 4:00 PM header,
// whose only game was one of them, went; every row and everything outside the phone list is byte for byte the same.
import './helpers/basketballPreview';
import './helpers/capturedSiteCss';
import { FOOTBALL_DEC22_OFF } from './helpers/footballOff';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { Settings } from 'luxon';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { liveSlate } from './helpers/liveSlate';

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
// CFB championship week 2026 (all scheduled); NFL 2026 week 13 (all final)
const CFB = gz('scoreboard-cfb-2026-ccg.json.gz');
const NFL = gz('scoreboard-nfl-2026-w13.json.gz');
// two games in progress, one of them inside the 20
const CFB_LIVE = liveSlate(CFB, {
    '401869545': { homeWp: 0.62, ball: 'away', text: '2nd & 6 at UGA 12', redZone: true },
    '401869533': { homeWp: 0.48, ball: 'home', text: '1st & 10 at TTU 35', redZone: false },
});

const zone = Settings.defaultZone;
beforeAll(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-05T20:00:00Z')); // the auto-refresh line stamps the render time
    Settings.defaultZone = 'America/New_York'; // each card's kickoff is formatted on the server, in the process's zone
});
afterAll(() => { vi.useRealTimers(); Settings.defaultZone = zone; });

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
// the checkout's absolute path (island component-urls), island uids and scoped-style ids vary by machine and render
const ROOT = fileURLToPath(new URL('../', import.meta.url)).replaceAll('\\', '/').replace(/\/$/, '');
const normalize = (html: string) => html.replaceAll(ROOT, '<astro-root>').replace(/ uid="[^"]*"/g, ' uid=""').replace(/data-astro-cid-[a-z0-9]+/g, 'data-astro-cid-x');

async function scoreboard(league: 'cfb' | 'nfl', games: any[], path: string, locals: Record<string, unknown> = {}) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: games[0]?.week?.number, seasontype: games[0]?.season?.type, isScoreboard: true, games: structuredClone(games) },
        request: new Request(`https://gameonpaper.com${path}`),
        locals: { league, ...locals } as any,
    });
    return normalize(html);
}

// 'cfb-conference-ladder' is public and adds a Conferences entry to the college header, and 'championship-gold-contrast'
// (on) marks the title games' gold, and 'image-fallback' (on) adds the Footer's script, so main's page turns all three off
// by override
const MAIN = { flagOverrides: { 'cfb-conference-ladder': false, 'championship-gold-contrast': false, 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } };
describe('slate-sorts off: ?sort= is never read and the scoreboards are main\'s, byte for byte, apart from the refreshes noted above', () => {
    test('[cfb] pregame slate, no parameter', async () => {
        await expect(await scoreboard('cfb', CFB, '/', MAIN)).toMatchFileSnapshot('./__slate_sort_byte_identity__/cfb-pre.html');
    });
    test('[cfb] pregame slate, ?sort=quality is never read', async () => {
        await expect(await scoreboard('cfb', CFB, '/?sort=quality', MAIN)).toMatchFileSnapshot('./__slate_sort_byte_identity__/cfb-pre.html');
    });
    test('[cfb] two games live, one in the red zone, ?sort=wp is never read', async () => {
        await expect(await scoreboard('cfb', CFB_LIVE, '/?sort=wp', MAIN)).toMatchFileSnapshot('./__slate_sort_byte_identity__/cfb-live.html');
    });
    test('[nfl] week 13 finals, ?sort=margin is never read', async () => {
        await expect(await scoreboard('nfl', NFL, '/nfl?sort=margin', { flagOverrides: { 'image-fallback': false, 'pwa': false, 'data-error-report': false, 'legal-pages': false, 'plus-gold-logo': false, ...FOOTBALL_DEC22_OFF } })).toMatchFileSnapshot('./__slate_sort_byte_identity__/nfl.html');
    });
});
