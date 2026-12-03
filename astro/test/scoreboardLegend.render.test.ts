import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { calculateSpiceLevel, SpiceLevel } from '../src/utils/misc';

// The scoreboard's "Game border color guide" names only the colours the page's games can get. On real ESPN NFL
// scoreboards (fixtures/README.md: nfl/scoreboard-20261129.json, scoreboard-nfl-2026-w13.json.gz) every competitor's
// curatedRank.current is 99 and team.conferenceId is absent, so Yellow and Orange (a team ranked under 26) and Red (an
// FBS-FCS split on FBS_CONFERENCES) never draw there: Gray and Green only.
const events = (path: string) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8')).content.sbData.events;
const NFL_W13 = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/scoreboard-nfl-2026-w13.json.gz', import.meta.url))).toString());
const NFL = 'nfl/scoreboard-20261129.json';
const CFB = 'cfb/scoreboard-2026-w13.json';

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

async function legend(path: string, locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games: events(path) },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as any,
    });
    const guide = html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
    return [...guide.matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
}

describe('the border colour guide lists only the colours the league can draw', () => {
    // 'spice-cues' is public ('on'): off is the admin override
    const flags = { on: {}, off: { flagOverrides: { 'spice-cues': false } } };

    test.each(Object.entries(flags))("NFL, 'spice-cues' %s: Gray and Green only", async (_, locals) => {
        expect(await legend(NFL, { ...locals, league: 'nfl' })).toEqual(['Gray', 'Green']);
    });

    test.each(Object.entries(flags))("CFB, 'spice-cues' %s: all five colours", async (_, locals) => {
        expect(await legend(CFB, { ...locals, league: 'cfb' })).toEqual(['Gray', 'Green', 'Yellow', 'Orange', 'Red']);
    });

    test('every real NFL game, replayed live at any period, clock and margin, is Gray or Green', () => {
        const seen = new Set<SpiceLevel>();
        const games = [...events(NFL), ...NFL_W13];
        expect(games).toHaveLength(21);
        for (const e of games) {
            for (const period of [1, 2, 3, 4, 5]) for (const clock of [0, 30, 90, 150, 300, 450, 600, 900]) for (let margin = -24; margin <= 24; margin++) {
                const [home, away] = e.competitions[0].competitors;
                const g = {
                    ...e,
                    status: { period, clock, type: { name: 'STATUS_IN_PROGRESS', completed: false, detail: 'live' } },
                    competitions: [{ ...e.competitions[0], competitors: [{ ...home, score: String(24 + margin) }, { ...away, score: '24' }] }],
                };
                seen.add(calculateSpiceLevel(g));
            }
        }
        expect([...seen].sort()).toEqual([SpiceLevel.SERRANO, SpiceLevel.BELL].sort());
    });
});
