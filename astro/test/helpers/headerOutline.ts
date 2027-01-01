// The Header's nav list as an outline, one line per entry in render order: a top-row link `Label /href`, a menu `Label ▾`,
// a menu's section heading `  # Heading` and a menu entry `  Label /href`. Only the nav list is read: the site search before
// it and the league switch after it are left out.
import { freeFirst } from '../../src/utils/freeFirst';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import Header from '../../src/components/Header.astro';
import { FLAGS } from '../../src/utils/features';

const decode = (s: string) => s.replace(/&amp;/g, '&');

function navOutline(html: string): string[] {
    const start = html.indexOf('<ul class="navbar-nav me-auto');
    const end = html.indexOf('league-switch', start);
    const nav = html.slice(start, end < 0 ? undefined : end);
    const re = /<a href="([^"]+)" class="nav-link px-2 link-secondary">([^<]+)<\/a>|dropdown-toggle"[^>]*>\s*([^<]*?)\s*<\/a>|<h6 class="dropdown-header">([^<]+)<\/h6>|<a (?:class="dropdown-item" href="([^"]+)"|href="([^"]+)" class="dropdown-item")[^>]*>([^<]+)<\/a>/g;
    return [...nav.matchAll(re)].map((m) => decode(
        m[1] != null ? `${m[2]} ${m[1]}` : m[3] != null ? `${m[3]} ▾` : m[4] != null ? `  # ${m[4]}` : `  ${m[7]} ${m[5] ?? m[6]}`,
    ));
}

/** Every flag a basketball Header entry reads (basketball/config.ts BASKETBALL_NAV, plus Tools' shared Game Finder), each off. */
export const BBALL_NAV_FLAGS = ['bball-leaderboards-v2', 'bball-war-boards', 'bball-coaches', 'bball-college-coaches', 'bball-playoff-picture', 'bball-series', 'bball-nba-cup',
    'bball-best-games', 'bball-daily', 'bball-mini-games', 'bball-compare', 'bball-team-compare', 'bball-league-shots', 'bball-bracketology', 'bball-all-time', 'bball-conferences', 'bball-lineup-builder', 'bball-trade-builder', 'bball-past-ratings', 'bball-player-table', 'bball-skills', 'bball-lineup-finder', 'bball-team-tonight', 'bball-projected-box', 'bball-league-minutes', 'bball-player-rank-table', 'bball-timeout-habits', 'bball-best-stretches', 'bball-multi-year-impact', 'bball-shot-defense', 'game-finder'] as const;
const allNavFlagsOff = (): Record<string, boolean> => Object.fromEntries(BBALL_NAV_FLAGS.map((f) => [f, false]));
// a test that names a flag must name a real one: a renamed flag would otherwise leave its entry silently unchecked
for (const f of BBALL_NAV_FLAGS) if (!(f in FLAGS)) throw new Error(`not a flag: ${f}`);

/**
 * The per-league basketball nav tests: with every preview flag on (in the NBA Cup window) the Header renders `allOn`; with
 * every nav flag off, `allOff`; and each nav flag off on its own drops exactly the lines `gone[flag]` names (a menu
 * section's heading included when the section empties), so a gate taken off its entry turns one of these red.
 */
export function describeBballNav(league: string, expected: { allOn: string[]; allOff: string[]; gone: Record<(typeof BBALL_NAV_FLAGS)[number], string[]> }) {
    let container: AstroContainer;
    const render = async (flagOverrides: Record<string, boolean>, day = '2026-12-15T17:00:00Z') => {
        vi.setSystemTime(new Date(day));
        return navOutline(await container.renderToString(Header, { locals: { league, preview: true, flagOverrides } as unknown as App.Locals }));
    };
    describe(`the ${league} Header's menus`, () => {
        // the Cup entry reads today's date: each render pins it
        beforeAll(async () => {
            container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
            vi.useFakeTimers({ toFake: ['Date'] });
        });
        afterAll(() => { vi.useRealTimers(); });
        test('every flag on: Scoreboard, Leaderboards, Season, Teams, Players, Tools', async () => {
            expect(await render({})).toEqual(expected.allOn);
        });
        test('every nav flag off: an emptied section and menu do not render', async () => {
            expect(await render(allNavFlagsOff())).toEqual(expected.allOff);
        });
        test('the table names every nav flag', () => { expect(Object.keys(expected.gone).sort()).toEqual([...BBALL_NAV_FLAGS].sort()); });
        test.each(BBALL_NAV_FLAGS.map((f) => [f]))('%s off drops exactly its entries', async (flag) => {
            const gone = expected.gone[flag];
            expect(await render({ [flag]: false })).toEqual(expected.allOn.filter((l) => !gone.includes(l)));
        });
        // the pages Plus sells (utils/plus.ts isBasketballPlusPage, isGameFinderPage) read " (Plus)" once 'gop-plus' launches,
        // and stay in a viewer-without-Plus's menu (the Plus card answers them); before the launch the menus are unmarked
        test("'gop-plus' not launched: no entry is marked", async () => {
            expect(await render({ 'gop-plus': false })).toEqual(expected.allOn);
        });
        // college adds its impact board, RAPM alone (owner 2026-12-11, NM-0374: "BPM free, rest Plus"); the pros' stays free (BPM)
        const college = league === 'mbb' || league === 'wbb';
        test("'gop-plus' launched: the WAR, Shot Making, Career Leaders, Lineups, Shot Charts and Game Finder entries (and college's Impact) read (Plus), for a viewer without Plus too", async () => {
            const sold = college ? /^(  (?:Impact \(RAPM\)|Wins Above Replacement|Shot Making|Career Leaders|Lineups|Shot Charts|Game Finder)) / : /^(  (?:Wins Above Replacement|Shot Making|Career Leaders|Multi-Year Impact|Lineups|Shot Charts|Game Finder)) /;
            const marked = expected.allOn.map((l) => l.replace(sold, '$1 (Plus) '));
            expect(marked.filter((l) => l.includes('(Plus)'))).toHaveLength(college || league === 'nba' ? 7 : 6); // the multi-year board is the NBA's alone
            // each list keeps its free entries first: the marked ones close their heading's (utils/freeFirst.ts)
            const lists: string[][] = [[]];
            for (const line of marked) { if (!line.startsWith('  ') || line.startsWith('  # ')) lists.push([]); lists.at(-1)!.push(line); }
            expect(await render({ 'gop-plus': true })).toEqual(lists.flatMap((l) => freeFirst(l, (line) => line.includes('(Plus)'))));
        });
        test('outside the NBA Cup window (January) no Cup entry, every flag on', async () => {
            expect(await render({}, '2027-01-15T17:00:00Z')).toEqual(expected.allOn.filter((l) => !l.startsWith('  NBA Cup ')));
        });
    });
}
