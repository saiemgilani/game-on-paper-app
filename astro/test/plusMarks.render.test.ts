import './helpers/basketballPreview';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { modifyMetricForCategory } from '../src/utils/misc';
import { BBALL_PLUS_PARTS, PLUS_MARK, plusMark } from '../src/utils/plus';
import { withPlusMarks, generateGlossaryItems } from '../src/resources/glossary';
import { METRIC_YEAR } from '../src/utils/constants';
import { FLAGS } from '../src/utils/features';

// The ' (Plus)' marker on links to pages Plus gates (NM-0071: label Plus links before 'gop-plus' turns on): the header's
// All-Time, Season Search and Game Finder entries, the team board category select, the glossary's copy links and the
// 2026-12-01 changelog. Each appears only while 'gop-plus' is on for the viewer, so with it off every page is today's.
// The board renders read the same real 2025 NFL rows as nflPlusBoards.render.test.ts (team-summaries-nfl-2025.json,
// captured 2026-09-30; nfl-situational-2025.json, captured 2026-12-06).
const luck = JSON.parse(readFileSync(new URL('./fixtures/team-summaries-nfl-2025.json', import.meta.url)).toString()).data;
const situational = JSON.parse(readFileSync(new URL('./fixtures/nfl-situational-2025.json', import.meta.url)).toString()).data;

vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }),
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveTeamSummaries: async ({ category }: { category?: string }) => {
        if (category === 'situational') return situational;
        if (category === 'turnover-luck') return luck;
        throw new Error(`unexpected team_summaries category ${category}`);
    },
    retrievePercentiles: async () => [],
    sdvIngestStamp: async () => undefined,
}));

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});

const BOARDS = { nfl: true, 'nfl-turnover-luck': true, 'nfl-situational': true };
const PLUS_ON = { ...BOARDS, 'gop-plus': true };
const PLUS_OFF = { ...BOARDS, 'gop-plus': false };

describe('plusMark', () => {
    test('marks a gated page only while gop-plus is on', () => {
        expect(plusMark('/nfl/year/2025/teams/turnover-luck', { flagOverrides: PLUS_ON })).toBe(PLUS_MARK);
        expect(plusMark('/nfl/year/2025/teams/turnover-luck', { flagOverrides: PLUS_OFF })).toBe('');
        // a free board never carries it
        expect(plusMark('/nfl/year/2025/teams/differential', { flagOverrides: PLUS_ON })).toBe('');
        // a preview cookie alone is not the launch: preview viewers' pages stay byte for byte (the byte-identity tests)
        expect(plusMark('/nfl/year/2025/teams/turnover-luck', { preview: true, flagOverrides: BOARDS })).toBe('');
        // a board whose own flag is off is its route's 404, never sold
        expect(plusMark('/nfl/year/2025/teams/turnover-luck', { flagOverrides: { ...PLUS_ON, 'nfl-turnover-luck': false } })).toBe('');
    });
    test("reads a link's query: the basketball boards Plus sells are marked, the free ones are not", () => {
        const on = { preview: true, flagOverrides: { 'gop-plus': true } };
        for (const board of ['value', 'poe', 'lineups']) expect(plusMark(`/nba/leaderboards?board=${board}`, on), board).toBe(PLUS_MARK);
        for (const q of ['?board=impact', '?board=teams&group=ratings', '']) expect(plusMark(`/nba/leaderboards${q}`, on), q).toBe('');
        expect(plusMark('/nba/leaderboards?board=value', { preview: true, flagOverrides: { 'gop-plus': false } })).toBe('');
    });
});

describe('the header marks its Plus entries', () => {
    async function header(league: 'cfb' | 'nfl', flags: Record<string, boolean>) {
        const { default: Header } = await import('../src/components/Header.astro');
        return container.renderToString(Header, { locals: { league, flagOverrides: flags } as any });
    }
    const ENTRIES = { 'all-time-leaderboards': true, 'stat-search': true, 'game-finder': true, nfl: true };

    test('on: All-Time, coach Careers, Season Search and Game Finder say Plus; free entries do not', async () => {
        for (const league of ['cfb', 'nfl'] as const) {
            const html = await header(league, { ...ENTRIES, 'gop-plus': true });
            expect(html, league).toContain(`>All-Time${PLUS_MARK}</a>`);
            expect(html, league).toContain(`>Season Search${PLUS_MARK}</a>`);
            expect(html, league).toContain(`>Game Finder${PLUS_MARK}</a>`);
            expect(html, league).toContain('>Net Statistics</a>');
            expect(html, league).toContain(`>Careers${PLUS_MARK}</a>`);
            expect(html.split(PLUS_MARK).length - 1, league).toBe(4);
        }
    });

    test('the leaders boards (ACC-2026-0450): Team All-Time says Plus; Special Teams opens the current season, which is free', async () => {
        for (const league of ['cfb', 'nfl'] as const) {
            const html = await header(league, { nfl: true, 'gop-plus': true, 'team-leaders': true, 'special-teams-leaders': true });
            const link = (id: string) => /href="([^"]*)" id="ID"[^>]*>([^<]*)</.source.replace('ID', id);
            const [, teams, teamsLabel] = html.match(new RegExp(link('nav-team-leaders')))!;
            const [, special, specialLabel] = html.match(new RegExp(link('nav-special-teams-leaders')))!;
            const lg = league === 'nfl' ? '/nfl' : '';
            expect([teams, teamsLabel]).toEqual([`${lg}/leaders/teams`, `All-Time${PLUS_MARK}`]);
            expect([special, specialLabel]).toEqual([`${lg}/leaders/special-teams?season=${METRIC_YEAR}`, 'Special Teams']);
            expect(plusMark(special, { flagOverrides: { nfl: true, 'gop-plus': true, 'special-teams-leaders': true } })).toBe('');
        }
    });

    test('off, or only a preview cookie: no entry is marked', async () => {
        for (const league of ['cfb', 'nfl'] as const) {
            const { default: Header } = await import('../src/components/Header.astro');
            const preview = await container.renderToString(Header, { locals: { league, preview: true } as any });
            expect(preview, league).not.toContain(PLUS_MARK);
            const html = await header(league, { ...ENTRIES, 'gop-plus': false });
            expect(html, league).toContain('>All-Time</a>');
            expect(html, league).not.toContain(PLUS_MARK);
        }
    });
});

describe('the team board category select marks the Plus boards', () => {
    async function board(flags: Record<string, boolean>) {
        const { default: Page } = await import('../src/components/leaderboards/TeamLeaderboardPage.astro');
        return container.renderToString(Page, {
            props: { season: 2025, category: 'turnover-luck', metric: modifyMetricForCategory('turnover-luck', 'net_adj_epa') },
            request: new Request('https://gameonpaper.com/nfl/year/2025/teams/turnover-luck'),
            locals: { league: 'nfl', flagOverrides: flags } as any,
        });
    }
    const options = (html: string) => [...html.matchAll(/<option value="([a-z-]+)"[^>]*>([^<]*)<\/option>/g)].map((m): [string, string] => [m[1], m[2]]);

    test('on: the gated categories carry the marker, the free ones do not', async () => {
        const opts = new Map(options(await board(PLUS_ON)));
        expect(opts.get('turnover-luck')).toBe(`Turnover Luck${PLUS_MARK}`);
        expect(opts.get('situational')).toBe(`Situational${PLUS_MARK}`);
        expect(opts.get('differential')).toBe('Net Statistics');
        expect(opts.get('offensive')).toBe('Offensive');
    }, 60_000);

    test('off: no marker, and the island gets no plusCategories prop', async () => {
        const html = await board(PLUS_OFF);
        const opts = new Map(options(html));
        expect(opts.get('turnover-luck')).toBe('Turnover Luck');
        expect(html).not.toContain(PLUS_MARK);
        expect(html).not.toContain('plusCategories');
    }, 60_000);
});

describe('the glossary marks its links to Plus pages', () => {
    const entries = [...generateGlossaryItems().values()].flat();
    const dvp = entries.find((e) => e.term === 'Defense vs position')!;

    test('on: the Position Defense link is marked; a free link is not', () => {
        const flags = { 'cfb-position-defense': true };
        const marked = withPlusMarks(dvp, true, { flagOverrides: flags });
        expect(marked.definition).toMatch(/teams\/position-defense'>[^<]*<\/a> \(Plus\)/);
        const net = entries.find((e) => e.term === 'Net EPA per play')!;
        expect(withPlusMarks(net, true, { flagOverrides: flags })).toBe(net);
    });

    test('off: the entry is untouched', () => {
        expect(withPlusMarks(dvp, false)).toBe(dvp);
    });

    test('generateGlossaryItems applies it: launched, the generated Position Defense entry is marked', () => {
        const flags = ['gop-plus', 'cfb-position-defense'] as const;
        const was = flags.map((f) => FLAGS[f]);
        flags.forEach((f) => { FLAGS[f] = 'on'; });
        try {
            const live = [...generateGlossaryItems().values()].flat();
            expect(live.find((e) => e.term === 'Defense vs position')!.definition).toMatch(/teams\/position-defense'>[^<]*<\/a> \(Plus\)/);
            expect(live.find((e) => e.term === 'Net EPA per play')!.definition).not.toContain(PLUS_MARK);
        } finally { flags.forEach((f, i) => { FLAGS[f] = was[i]; }); }
        expect(dvp.definition).not.toContain(PLUS_MARK);
    });
});

describe('the changelog notes what became Plus', () => {
    async function changelog(flags: Record<string, boolean>) {
        const { default: Layout } = await import('../src/layouts/ContentPage.astro');
        return container.renderToString(Layout, {
            props: { frontmatter: { title: '2026-12-01', subtitle: 'Late-Season Updates', plus: 'Since this update, X has become part of Plus.' }, url: '/changelog/2026-12-01' },
            locals: { flagOverrides: flags } as any,
        });
    }

    test('on: the note and its link', async () => {
        const html = await changelog({ 'gop-plus': true });
        expect(html).toContain('data-changelog-plus');
        expect(html).toContain('Since this update, X has become part of Plus. They come with <a href="/pricing#plus" data-plus-return>GoP Plus</a>.');
    });

    test('off: no note', async () => {
        expect(await changelog({ 'gop-plus': false })).not.toContain('data-changelog-plus');
    });

    test('the 2026-12-01 entry carries its note', () => {
        const md = readFileSync(new URL('../src/pages/changelog/2026-12-01.md', import.meta.url)).toString();
        expect(md.split('---')[1]).toMatch(/\nplus: ".+part of Plus\."\r?\n/);
    });

    // the basketball depth layer's note (owner 2026-12-11: drafted now, shown once 'gop-plus' launches): only live leagues and parts
    async function bball(locals: Record<string, unknown>, plusBasketball = true) {
        const { default: Layout } = await import('../src/layouts/ContentPage.astro');
        return container.renderToString(Layout, {
            props: { frontmatter: { title: '2026-12-04', subtitle: 'S', ...(plusBasketball ? { plusBasketball: true } : {}) }, url: '/changelog/2026-12-04' },
            locals: locals as any,
        });
    }
    const note = (html: string) => html.match(/<p[^>]*data-changelog-plus-basketball[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? null;
    // every flag the note reads, pinned (not the FLAGS defaults): the four leagues and each part's flags
    const LEAGUES_ON = { nba: true, wnba: true, mbb: true, wbb: true, 'bball-bracketology': true };
    const PART_FLAGS = Object.values(BBALL_PLUS_PARTS).flat();
    const parts = (on: string[]) => Object.fromEntries(PART_FLAGS.map((f) => [f, on.includes(f)]));
    const ALL_PARTS = parts(PART_FLAGS);
    test('basketball, launched, every league and part live: the full note', async () => {
        expect(note(await bball({ flagOverrides: { 'gop-plus': true, ...LEAGUES_ON, ...ALL_PARTS } }))).toBe(
            'In the NBA, the WNBA, men’s college basketball and women’s college basketball, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes lineups, on/off, WAR, impact beyond BPM, play types, the shot finder, build-your-own player tables, projected box scores, projected minutes for the whole league, splits without garbage time, tournament odds, three-year playoff numbers and draft picks’ college seasons.');
    });
    test('basketball, launched, one league and some parts live: only those', async () => {
        const on = { 'gop-plus': true, nba: true, wnba: false, mbb: false, wbb: false, ...parts(['bball-lineups', 'bball-war', 'bball-league-shots']) };
        expect(note(await bball({ flagOverrides: on }))).toBe('In the NBA, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes lineups, WAR and the shot finder.');
    });
    test('basketball, launched, WAR and impact each from their own flags', async () => {
        const at = (on: string[]) => bball({ flagOverrides: { 'gop-plus': true, nba: true, wnba: false, mbb: false, wbb: false, ...parts(on) } });
        expect(note(await at(['bball-impact']))).toBe('In the NBA, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes impact beyond BPM.');
        expect(note(await at(['bball-war-boards', 'bball-leaderboards-v2', 'bball-poe']))).toBe('In the NBA, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes lineups, WAR and impact beyond BPM.');
        // the WAR boards render only inside 'bball-leaderboards-v2': without it they name nothing
        expect(note(await at(['bball-war-boards', 'bball-poe']))).toBe('In the NBA, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes impact beyond BPM.');
    });
    test('basketball, launched, one part live: one item', async () => {
        const on = { 'gop-plus': true, nba: false, wnba: true, mbb: false, wbb: true, ...parts(['bball-shot-filters']) };
        expect(note(await bball({ flagOverrides: on }))).toBe('In the WNBA and women’s college basketball, <a href="/pricing#plus" data-plus-return>GoP Plus</a> includes the shot finder.');
    });
    test('basketball, launched, no basketball league live: no note', async () => {
        expect(note(await bball({ flagOverrides: { 'gop-plus': true, nba: false, wnba: false, mbb: false, wbb: false, ...ALL_PARTS } }))).toBeNull();
        expect(note(await bball({ flagOverrides: { 'gop-plus': true, ...LEAGUES_ON, ...parts([]) } })), 'no part live').toBeNull();
    });
    test('basketball, not launched: no note, and the page is the one without the field', async () => {
        const locals = { flagOverrides: { 'gop-plus': false, ...LEAGUES_ON, ...ALL_PARTS } };
        expect(note(await bball(locals))).toBeNull();
        expect(await bball(locals)).toBe(await bball(locals, false));
        // the defaults ('gop-plus' preview) and a preview cookie: still not launched
        for (const l of [{}, { preview: true }]) expect(await bball(l)).toBe(await bball(l, false));
    });
    test('an entry without the field: no basketball note, launched or not', async () => {
        expect(note(await bball({ flagOverrides: { 'gop-plus': true, ...LEAGUES_ON, ...ALL_PARTS } }, false))).toBeNull();
    });
    test('the 2026-12-04 entry carries the basketball note', () => {
        const md = readFileSync(new URL('../src/pages/changelog/2026-12-04.md', import.meta.url)).toString();
        expect(md.split('---')[1]).toMatch(/\nplusBasketball: true\r?\n/);
    });
});

// The links ACC-2026-0181 found unmarked after the four places above: each names a Plus page only once Plus launched.
describe('the links outside the header', () => {
    test("the player boards' category select: All-Time says Plus once launched", async () => {
        const { default: Page } = await import('../src/components/leaderboards/PlayerLeaderboardPage.astro');
        const at = (on: boolean) => container.renderToString(Page, {
            props: { season: 2025, category: 'passing', metric: 'TEPA' },
            request: new Request('https://gameonpaper.com/year/2025/players/passing'),
            locals: { league: 'cfb', flagOverrides: { 'all-time-leaderboards': true, 'gop-plus': on } } as unknown as App.Locals,
        });
        expect(await at(true)).toMatch(/<option value="all-time"[^>]*>All-Time \(Plus\)<\/option>/);
        const off = await at(false);
        expect(off).toMatch(/<option value="all-time"[^>]*>All-Time<\/option>/);
        // the island's props too: a new key would change every board's bytes
        expect(off).not.toContain('allTimeMark');
    }, 60_000);
    test('/for/agents: Season search says Plus, and "every page is free" gives way, once launched', async () => {
        const { default: Page } = await import('../src/pages/for/agents.astro');
        const at = (on: boolean) => container.renderToString(Page, {
            request: new Request('https://gameonpaper.com/for/agents'),
            locals: { league: 'cfb', flagOverrides: { 'agent-demo': true, 'stat-search': true, 'gop-plus': on } } as unknown as App.Locals,
        });
        const on = await at(true);
        expect(on).toMatch(/href="\/search\/seasons"[^>]*>\s*Season search \(Plus\)/);
        expect(on).toContain('most pages are free to open and share.');
        expect(on).not.toContain('every page');
        const off = await at(false);
        expect(off).toMatch(/href="\/search\/seasons"[^>]*>\s*Season search\s*</);
        expect(off).toContain('every page is free to open and share.');
        expect(off).toContain('every page free to share.');
    });
});
