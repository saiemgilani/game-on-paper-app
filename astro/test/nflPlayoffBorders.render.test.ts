import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { nflPlayoffBorder } from '../src/utils/misc';

// N7 ('nfl-playoff-borders', preview): NFL postseason cards and phone rows are outlined by conference (AFC red, NFC
// blue) and the Super Bowl takes the gold the AFC/NFC title games already get; the border guide names each outline the
// page's games carry. Every game is real: the whole 2025 postseason (fixtures/README.md: scoreboard-nfl-2025-post.json.gz)
// and, for the regular season, the 2026 week 13 scoreboard.
const gz = (path: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${path}`, import.meta.url))).toString());
const POST: any[] = gz('scoreboard-nfl-2025-post.json.gz');
const W13: any[] = gz('scoreboard-nfl-2026-w13.json.gz');
const CFB: any[] = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;
const note = (e: any) => e.competitions[0].notes?.[0]?.headline ?? '';
const week = (n: number) => POST.filter((e) => e.week.number === n);

const ON = { league: 'nfl', preview: true };
const OFF = { league: 'nfl', preview: false };

// what each real postseason note must draw with the flag on
const EXPECTED: Record<string, string | null> = {
    'AFC Wild Card Playoffs': 'outline-afc', 'NFC Wild Card Playoffs': 'outline-nfc',
    'AFC Divisional Playoffs': 'outline-afc', 'NFC Divisional Playoffs': 'outline-nfc',
    'AFC Championship': 'outline-championship', 'NFC Championship': 'outline-championship',
    'Super Bowl LX': 'outline-championship', 'Pro Bowl Games': null,
};
const OUTLINES = ['outline-afc', 'outline-nfc', 'outline-championship'];

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const render = async (file: string, game: any, locals: Record<string, unknown>) => {
    const { default: C } = await import(`../src/components/schedule/${file}.astro`);
    return container.renderToString(C, { props: { game }, request: new Request('https://gameonpaper.com/'), locals: locals as any });
};
// the outline classes on the card's bordered div / the phone row's link
const outlines = (html: string, root: RegExp) => {
    const cls = html.match(root)?.[1];
    expect(cls, 'root not found').toBeTruthy();
    return cls!.split(/\s+/).filter((c) => OUTLINES.includes(c));
};
const CARD = /<div class="(row border rounded m-2 mb-4[^"]*)"/;
const ROW = /<a class="(game-banner [^"]*)"/;
// Astro's random island uids are the only difference between two renders of the same markup
const stable = (html: string) => html.replace(/\buid="[^"]*"/g, 'uid=""');

describe('nflPlayoffBorder reads the ESPN note of a postseason game', () => {
    test('every 2025 postseason note', () => {
        expect(POST).toHaveLength(14);
        expect(Object.fromEntries(POST.map((e) => [note(e), nflPlayoffBorder(e.season, note(e))]))).toEqual({
            'AFC Wild Card Playoffs': 'afc', 'NFC Wild Card Playoffs': 'nfc', 'AFC Divisional Playoffs': 'afc',
            'NFC Divisional Playoffs': 'nfc', 'AFC Championship': 'afc', 'NFC Championship': 'nfc',
            'Super Bowl LX': 'super-bowl', 'Pro Bowl Games': null,
        });
    });

    test('a regular-season game gets none, even with a conference in its note', () => {
        expect(W13.map((e) => nflPlayoffBorder(e.season, note(e)))).toEqual(W13.map(() => null));
        expect(nflPlayoffBorder({ type: 2 }, 'AFC Wild Card Playoffs')).toBeNull();
    });

    test('a Pro Bowl note that names both conferences gets none (the pre-2023 game was "AFC-NFC Pro Bowl")', () => {
        expect(nflPlayoffBorder({ type: 3 }, 'AFC-NFC Pro Bowl')).toBeNull();
    });
});

describe.each([['GameThumb', CARD], ['GameCompactRow', ROW]] as const)('%s', (file, root) => {
    test.each(POST.map((e) => [note(e), e]))('flag on: %s', async (n, e) => {
        const want = EXPECTED[n];
        expect(outlines(await render(file, e, ON), root)).toEqual(want ? [want] : []);
    });

    test.each(POST.map((e) => [note(e), e]))('flag off: %s keeps today\'s outline (gold for the title games only)', async (n, e) => {
        expect(outlines(await render(file, e, OFF), root)).toEqual(n.includes('Championship') ? ['outline-championship'] : []);
    });

    test.each(POST.map((e) => [note(e), e]))('the flag root is on the outlined root only, with the flag on: %s', async (n, e) => {
        // the root's whole opening tag
        const tagged = (html: string) => html.match(new RegExp(`${root.source}[^>]*>`))![0].includes('data-flag="nfl-playoff-borders"');
        expect(tagged(await render(file, e, ON))).toBe(EXPECTED[n] !== null);
        expect(await render(file, e, OFF)).not.toContain('data-flag="nfl-playoff-borders"');
    });

    test('the Super Bowl takes the championship text colour too, with the flag on only', async () => {
        const sb = POST.find((e) => note(e).startsWith('Super Bowl'));
        expect(await render(file, sb, ON)).toContain('text-championship');
        expect(await render(file, sb, OFF)).not.toContain('text-championship');
    });

    test('with the flag on, a regular-season NFL game and a CFB game render as with it off', async () => {
        for (const e of [...W13.slice(0, 4), ...CFB.slice(0, 4)]) {
            const league = W13.includes(e) ? 'nfl' : 'cfb';
            expect(stable(await render(file, e, { league, preview: true })))
                .toEqual(stable(await render(file, e, { league, preview: true, flagOverrides: { 'nfl-playoff-borders': false } })));
        }
    });
});

describe('the border colour guide names the outlines on the page', () => {
    const legend = async (games: any[], locals: Record<string, unknown>) => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const html = await container.renderToString(SchedulePage, {
            props: { season: 2025, seasontype: 3, week: games[0]?.week?.number ?? 1, isScoreboard: false, games },
            request: new Request('https://gameonpaper.com/nfl/'),
            locals: locals as any,
        });
        const guide = html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
        return [...guide.matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
    };
    // 'spice-cues' is public; the guide has a branch for each state
    const cues = { 'spice-cues on': {}, 'spice-cues off': { flagOverrides: { 'spice-cues': false } } };

    test.each(Object.entries(cues))('flag on, %s', async (_, c) => {
        expect(await legend(week(1), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Red', 'Blue']);
        expect(await legend(week(2), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Red', 'Blue']);
        expect(await legend(week(3), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Gold']);
        expect(await legend(week(4), { ...ON, ...c })).toEqual(['Gray', 'Green']);
        expect(await legend(week(5), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Gold']);
        expect(await legend(W13, { ...ON, ...c })).toEqual(['Gray', 'Green']);
    });

    test.each(Object.entries(cues))('flag off, %s: no playoff rows', async (_, c) => {
        for (const n of [1, 2, 3, 4, 5]) expect(await legend(week(n), { ...OFF, ...c })).toEqual(['Gray', 'Green']);
    });

    test.each(Object.entries(cues))('%s: each playoff row of the guide, and only those, carries the flag root', async (_, c) => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const rows = async (games: any[], locals: Record<string, unknown>) => {
            const html = await container.renderToString(SchedulePage, {
                props: { season: 2025, seasontype: 3, week: games[0].week.number, isScoreboard: false, games },
                request: new Request('https://gameonpaper.com/nfl/'), locals: locals as any,
            });
            const guide = html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
            return [...guide.matchAll(/<li([^>]*)><strong>([^<]+)<\/strong>/g)].map((m) => [m[2], m[1].includes('data-flag="nfl-playoff-borders"')]);
        };
        expect(await rows(week(1), { ...ON, ...c })).toEqual([['Gray', false], ['Green', false], ['Red', true], ['Blue', true]]);
        expect(await rows(week(5), { ...ON, ...c })).toEqual([['Gray', false], ['Green', false], ['Gold', true]]);
        expect(await rows(week(1), { ...OFF, ...c })).toEqual([['Gray', false], ['Green', false]]);
    });
});

// The outline and a live spice border are both `border-color … !important` on the same card, so source order decides:
// each sheet must define the outlines after its own spice levels (dark-index.css loads after index.css and repeats its
// spice levels, so it repeats the outlines too).
describe.each(['index.css', 'dark-index.css'])('%s', (sheet) => {
    const css = readFileSync(new URL(`../public/assets/css/${sheet}`, import.meta.url), 'utf8');
    test.each(['.outline-afc', '.outline-nfc'])('%s comes after every spice level', (rule) => {
        const at = css.indexOf(`${rule} {`);
        expect(at).toBeGreaterThan(-1);
        for (const level of ['none', 'testing', 'close-late', 'ranked-upset', 'ranked-close-late', 'fcs-upset']) {
            expect(at, `${rule} before .spice-level-${level}`).toBeGreaterThan(css.lastIndexOf(`.spice-level-${level} {`));
        }
    });
});
