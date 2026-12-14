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

async function guide(path: string, locals: Record<string, unknown>) {
    const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
    const html = await container.renderToString(SchedulePage, {
        props: { season: 2026, week: 13, isScoreboard: true, games: events(path) },
        request: new Request('https://gameonpaper.com/'),
        locals: locals as any,
    });
    return html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
}

async function legend(path: string, locals: Record<string, unknown>) {
    return [...(await guide(path, locals)).matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
}

// each color's row text after "<strong>Colour</strong> - ", tags and the HTML-escaped characters undone
async function legendRows(path: string, locals: Record<string, unknown>) {
    const rows: Record<string, string> = {};
    for (const m of (await guide(path, locals)).matchAll(/<li><strong>([^<]+)<\/strong> - ([\s\S]*?)<\/li>/g)) {
        rows[m[1]] = m[2].replace(/<[^>]+>/g, '').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
    }
    return rows;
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

    // Green and Orange state the margin half of "close late" (calculateSpiceLevel: two scores with 2:00+ left, one score
    // with 1:00+ left, under 8 at any clock), not only the clock half
    const GREEN = ': the last 8:00 of the 4th quarter or overtime, within 16 points (two scores);'
        + ' inside the last 2:00, within 8 (one score); inside the last 1:00, or in a college overtime, within 7';
    const ORANGE = ': the same, in the 4th quarter with 1:00 or more left; inside the last 1:00, and in overtime, the Green rule applies';
    test.each(Object.entries(flags))("NFL and CFB, 'spice-cues' %s: Green and Orange state the two-score margin", async (name, locals) => {
        const [green, orange] = name === 'on' ? ['Close late', 'Ranked, close late'] : ['Close game late', 'Ranked Opponents + close game late'];
        for (const [path, league] of [[NFL, 'nfl'], [CFB, 'cfb']]) {
            const rows = await legendRows(path, { ...locals, league });
            expect(rows.Green).toBe(green + GREEN);
            expect(rows.Orange).toBe(league === 'cfb' ? orange + ORANGE : undefined);
        }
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
