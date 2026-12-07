import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, test } from 'vitest';
import { nflPlayoffBorder } from '../src/utils/misc';

// N7 ('nfl-playoff-borders', on since the owner's go on 2026-12-07; title games gold, as built): NFL postseason cards and phone rows are outlined by conference (AFC red, NFC
// blue), and the AFC/NFC title games and the Super Bowl are gold; the border guide names each outline the page's games
// carry. Every game is real (fixtures/README.md): the whole 2025 postseason (ESPN's title-case notes) and the whole 2019
// one (its upper-case notes, which the public "Championship" test misses), the 2026 week 13 NFL scoreboard and the 2025
// college bowls for the games the flag must leave alone.
const gz = (path: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${path}`, import.meta.url))).toString());
const P2025: any[] = gz('scoreboard-nfl-2025-post.json.gz');
const P2019: any[] = gz('schedule-nfl-2019-post.json.gz');
const POST = [...P2025, ...P2019];
const W13: any[] = gz('scoreboard-nfl-2026-w13.json.gz');
const BOWLS: any[] = gz('schedule-cfb-2025-post.json.gz');
const CFB: any[] = JSON.parse(readFileSync(new URL('./fixtures/cfb/scoreboard-2026-w13.json', import.meta.url), 'utf8')).content.sbData.events;
const note = (e: any) => e.competitions[0].notes?.[0]?.headline ?? '';
const label = (e: any) => `${e.season.year} ${note(e)}`;
const week = (games: any[], n: number) => games.filter((e) => e.week.number === n);

const ON = { league: 'nfl', preview: true };
// the flag is public: off is an explicit override, and a public viewer (no preview cookie) gets it on
const OFF = { league: 'nfl', preview: false, flagOverrides: { 'nfl-playoff-borders': false } };
const PUBLIC = { league: 'nfl', preview: false };
// on by override with no preview cookie: compared with PUBLIC, so another preview flag can't move one side only
const FORCED = { league: 'nfl', preview: false, flagOverrides: { 'nfl-playoff-borders': true } };
// OFF plus another override from a test case, without dropping OFF's own
const off = (c: any) => ({ ...OFF, ...c, flagOverrides: { ...c.flagOverrides, ...OFF.flagOverrides } });

// what each real postseason note must draw with the flag on
const EXPECTED: Record<string, string | null> = {
    'AFC Wild Card Playoffs': 'outline-afc', 'NFC Wild Card Playoffs': 'outline-nfc',
    'AFC Divisional Playoffs': 'outline-afc', 'NFC Divisional Playoffs': 'outline-nfc',
    'AFC Championship': 'outline-championship', 'NFC Championship': 'outline-championship',
    'Super Bowl LX': 'outline-championship', 'Pro Bowl Games': null,
    'AFC WILD CARD PLAYOFFS': 'outline-afc', 'NFC WILD CARD PLAYOFFS': 'outline-nfc',
    'AFC DIVISIONAL PLAYOFFS': 'outline-afc', 'NFC DIVISIONAL PLAYOFFS': 'outline-nfc',
    'AFC CHAMPIONSHIP': 'outline-championship', 'NFC CHAMPIONSHIP': 'outline-championship',
    'Super Bowl LIV': 'outline-championship', 'PRO BOWL': null,
};
// with the flag off, today's rule: gold for a note containing "Championship" (case-sensitive), nothing else
const TODAY = (e: any) => note(e).includes('Championship') ? ['outline-championship'] : [];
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

describe('nflPlayoffBorder reads the ESPN note of a postseason game, in either case', () => {
    test('every 2025 and 2019 postseason note', () => {
        expect(P2025).toHaveLength(14);
        expect(P2019).toHaveLength(12);
        expect(Object.fromEntries(POST.map((e) => [note(e), nflPlayoffBorder(e.season, note(e))]))).toEqual({
            'AFC Wild Card Playoffs': 'afc', 'NFC Wild Card Playoffs': 'nfc', 'AFC Divisional Playoffs': 'afc',
            'NFC Divisional Playoffs': 'nfc', 'AFC Championship': 'championship', 'NFC Championship': 'championship',
            'Super Bowl LX': 'championship', 'Pro Bowl Games': null,
            'AFC WILD CARD PLAYOFFS': 'afc', 'NFC WILD CARD PLAYOFFS': 'nfc', 'AFC DIVISIONAL PLAYOFFS': 'afc',
            'NFC DIVISIONAL PLAYOFFS': 'nfc', 'AFC CHAMPIONSHIP': 'championship', 'NFC CHAMPIONSHIP': 'championship',
            'Super Bowl LIV': 'championship', 'PRO BOWL': null,
        });
    });

    test('a regular-season game gets none', () => {
        expect(W13.map((e) => nflPlayoffBorder(e.season, note(e)))).toEqual(W13.map(() => null));
    });
});

describe.each([['GameThumb', CARD], ['GameCompactRow', ROW]] as const)('%s', (file, root) => {
    test.each(POST.map((e) => [label(e), e]))('flag on: %s', async (_, e) => {
        const want = EXPECTED[note(e)];
        expect(outlines(await render(file, e, ON), root)).toEqual(want ? [want] : []);
    });

    test.each(POST.map((e) => [label(e), e]))('a public viewer sees it on: %s', async (_, e) => {
        expect(stable(await render(file, e, PUBLIC))).toEqual(stable(await render(file, e, FORCED)));
    });

    test.each(POST.map((e) => [label(e), e]))('flag off: %s keeps today\'s outline', async (_, e) => {
        expect(outlines(await render(file, e, OFF), root)).toEqual(TODAY(e));
    });

    test.each(POST.map((e) => [label(e), e]))('the flag root is on a root the flag changes, and only with it on: %s', async (_, e) => {
        // the root's whole opening tag
        const tagged = (html: string) => html.match(new RegExp(`${root.source}[^>]*>`))![0].includes('data-flag="nfl-playoff-borders"');
        const want = EXPECTED[note(e)];
        expect(tagged(await render(file, e, ON))).toBe(JSON.stringify(want ? [want] : []) !== JSON.stringify(TODAY(e)));
        expect(await render(file, e, OFF)).not.toContain('data-flag="nfl-playoff-borders"');
    });

    // the flag adds gold only as an outline: #b3a369 text is about 2.5:1 on white, so a card or row the flag outlines
    // keeps its text and button, and the gold text stays exactly where it is today (a 2021-on title game)
    test.each(POST.map((e) => [label(e), e]))('gold text only where it is today: %s', async (_, e) => {
        for (const locals of [ON, OFF]) {
            const html = await render(file, e, locals);
            expect(html.includes('text-championship')).toBe(TODAY(e).length > 0);
            expect(html.includes('btn-outline-championship')).toBe(file === 'GameThumb' && TODAY(e).length > 0);
        }
    });

    // A live game carries a spice cue, and the row then renders its note in the cue's line (another branch). No fixture
    // holds a live playoff game, so each title game is set to a tied fourth quarter with two minutes left ("Close late").
    test.each(POST.filter((e) => EXPECTED[note(e)] === 'outline-championship').map((e) => [label(e), e]))(
        'live, with a spice cue, gold text only where it is today: %s', async (_, final) => {
            const e = structuredClone(final);
            for (const c of e.competitions[0].competitors) c.score = '17';
            const live = { clock: 120, displayClock: '2:00', period: 4,
                type: { ...e.status.type, name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, detail: '2:00 - 4th', shortDetail: '2:00 - 4th' } };
            e.status = live; e.competitions[0].status = live;
            for (const locals of [ON, OFF]) {
                const html = await render(file, e, locals);
                expect(html).toContain('spice-cue');
                expect(html.includes('text-championship')).toBe(TODAY(e).length > 0);
            }
        });

    test('with the flag on, regular-season NFL games and college bowls render as with it off', async () => {
        for (const [league, games] of [['nfl', W13.slice(0, 4)], ['cfb', [...CFB.slice(0, 4), ...BOWLS]]] as const) {
            for (const e of games) {
                expect(stable(await render(file, e, { league, preview: true })))
                    .toEqual(stable(await render(file, e, { league, preview: true, flagOverrides: { 'nfl-playoff-borders': false } })));
            }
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

    const seasons = { 2025: P2025, 2019: P2019 };
    test.each(Object.entries(cues).flatMap(([k, c]) => Object.entries(seasons).map(([y, g]) => [y, k, g, c] as const)))(
        'flag on, %s, %s', async (_, __, games, c) => {
            expect(await legend(week(games, 1), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Red', 'Blue']);
            expect(await legend(week(games, 2), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Red', 'Blue']);
            expect(await legend(week(games, 3), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Gold']);
            expect(await legend(week(games, 4), { ...ON, ...c })).toEqual(['Gray', 'Green']);
            expect(await legend(week(games, 5), { ...ON, ...c })).toEqual(['Gray', 'Green', 'Gold']);
            expect(await legend(W13, { ...ON, ...c })).toEqual(['Gray', 'Green']);
        });

    test('a public viewer gets the playoff rows', async () => {
        expect(await legend(week(P2025, 1), PUBLIC)).toEqual(['Gray', 'Green', 'Red', 'Blue']);
        expect(await legend(week(P2025, 5), PUBLIC)).toEqual(['Gray', 'Green', 'Gold']);
    });

    test.each(Object.entries(cues))('flag off, %s: no playoff rows', async (_, c) => {
        for (const games of [P2025, P2019]) for (const n of [1, 2, 3, 4, 5]) {
            expect(await legend(week(games, n), off(c))).toEqual(['Gray', 'Green']);
        }
    });

    // one root, on the outermost element the flag adds (the playoff list's wrapper), holding exactly the playoff rows
    test.each(Object.entries(cues))('%s: the guide\'s playoff rows, and only those, sit under one flag root', async (_, c) => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const rows = async (games: any[], locals: Record<string, unknown>, url = 'https://gameonpaper.com/nfl/') => {
            const html = await container.renderToString(SchedulePage, {
                props: { season: 2025, seasontype: 3, week: games[0].week.number, isScoreboard: false, games },
                request: new Request(url), locals: locals as any,
            });
            const guide = html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
            const names = (s: string) => [...s.matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1]);
            const at = guide.indexOf('<div data-flag="nfl-playoff-borders"');
            return { roots: guide.split('data-flag=').length - 1,
                inRoot: at < 0 ? [] : names(guide.slice(at, guide.indexOf('</div>', at))), all: names(guide) };
        };
        expect(await rows(week(P2025, 1), { ...ON, ...c })).toEqual({ roots: 1, inRoot: ['Red', 'Blue'], all: ['Gray', 'Green', 'Red', 'Blue'] });
        expect(await rows(week(P2025, 5), { ...ON, ...c })).toEqual({ roots: 1, inRoot: ['Gold'], all: ['Gray', 'Green', 'Gold'] });
        expect(await rows(week(P2025, 1), off(c))).toEqual({ roots: 0, inRoot: [], all: ['Gray', 'Green'] });
        // the guide reads only NFL notes: the College Football Playoff final's "Championship" note adds no Gold row to the
        // college page, flag on or off
        const college = { league: 'cfb', preview: true, ...c };
        const bowls = await rows(BOWLS, college, 'https://gameonpaper.com/');
        expect(bowls).toEqual({ roots: 0, inRoot: [], all: (await rows(BOWLS, { ...college, flagOverrides: { ...(c as any).flagOverrides, 'nfl-playoff-borders': false } }, 'https://gameonpaper.com/')).all });
        expect(bowls.all).not.toContain('Gold');
    });

    // the outline is not a spice level: its rows are a list of their own, after the spice colours, under their own label
    test.each(Object.entries(cues))('%s: the playoff rows are a separate list', async (_, c) => {
        const { default: SchedulePage } = await import('../src/components/schedule/SchedulePage.astro');
        const want = c === cues['spice-cues on'] ? 'pill' : 'no pill';
        const lists = async (games: any[], locals: Record<string, unknown>) => {
            const html = await container.renderToString(SchedulePage, {
                props: { season: 2025, seasontype: 3, week: games[0].week.number, isScoreboard: false, games },
                request: new Request('https://gameonpaper.com/nfl/'), locals: locals as any,
            });
            const guide = html.slice(html.indexOf('Game border color guide'), html.indexOf('</caption>'));
            // with 'spice-cues' on, a playoff game keeps its spice pill (Green, "Close game late"), so the label says so
            const label = guide.includes('Playoff outline') && (guide.includes('a game with a pill keeps it, in its own color and name (a Gray, normal game has none)') ? 'pill' : 'no pill');
            return { label,
                lists: guide.split('</ul>').slice(0, -1).map((l) => [...l.matchAll(/<strong>([^<]+)<\/strong>/g)].map((m) => m[1])) };
        };
        expect(await lists(week(P2025, 1), { ...ON, ...c })).toEqual({ label: want, lists: [['Gray', 'Green'], ['Red', 'Blue']] });
        expect(await lists(week(P2019, 3), { ...ON, ...c })).toEqual({ label: want, lists: [['Gray', 'Green'], ['Gold']] });
        expect(await lists(W13, { ...ON, ...c })).toEqual({ label: false, lists: [['Gray', 'Green']] });
        expect(await lists(week(P2025, 1), off(c))).toEqual({ label: false, lists: [['Gray', 'Green']] });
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
