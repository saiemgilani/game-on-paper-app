import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { calculateSpiceLevel, SpiceLevel } from '../src/utils/misc';

// The scoreboard's "Game border color guide" names only the spice colours the page's games can get. calculateSpiceLevel
// skips the ranked and FBS/FCS branches for an NFL game, so Yellow and Orange (a team ranked under 26) and Red (an
// FBS-FCS split on FBS_CONFERENCES) never draw there: Gray and Green only. The sweep below replays every game of the
// real ESPN NFL scoreboards (fixtures/README.md: nfl/scoreboard-20261129.json, scoreboard-nfl-2026-w13.json.gz), and
// once more with AFC/NFC group ids ("8", which FBS_CONFERENCES reads as the SEC, and "7") and top-25 ranks attached.
// A championship's gold outline is not a spice level and is not in either legend.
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

    // every real NFL game replayed live at any period, clock and margin; `tagged` also gives the teams the AFC/NFC group
    // ids and top-25 ranks, which an NFL spice level must ignore
    const sweep = (league: string, tagged: boolean) => {
        const seen = new Set<SpiceLevel>();
        const games = [...events(NFL), ...NFL_W13];
        expect(games).toHaveLength(21);
        const tag = (c: any, conferenceId: string, rank: number) =>
            tagged ? { ...c, curatedRank: { current: rank }, team: { ...c.team, conferenceId } } : c;
        for (const e of games) {
            for (const period of [1, 2, 3, 4, 5]) for (const clock of [0, 30, 90, 150, 300, 450, 600, 900]) for (let margin = -24; margin <= 24; margin++) {
                const [home, away] = e.competitions[0].competitors;
                const g = {
                    ...e,
                    status: { period, clock, type: { name: 'STATUS_IN_PROGRESS', completed: false, detail: 'live' } },
                    competitions: [{ ...e.competitions[0], competitors: [tag({ ...home, score: String(24 + margin) }, '7', 3), tag({ ...away, score: '24' }, '8', 40)] }],
                };
                seen.add(calculateSpiceLevel(g, league));
            }
        }
        return [...seen].sort();
    };

    test.each([false, true])('every real NFL game, replayed live (AFC/NFC ids and ranks attached: %s), is Gray or Green', (tagged) => {
        expect(sweep('nfl', tagged)).toEqual([SpiceLevel.SERRANO, SpiceLevel.BELL].sort());
    });

    test('the same tagged games read as college would draw Yellow and Red: the league is what keeps them off', () => {
        expect(sweep('cfb', true)).toEqual(expect.arrayContaining([SpiceLevel.CAYENNE, SpiceLevel.REAPER]));
    });
});
