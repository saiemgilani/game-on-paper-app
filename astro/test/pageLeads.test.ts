import { describe, expect, it } from 'vitest';
import { PAGE_LEADS, pageLead, withLead } from '../src/utils/pageLeads';
import { siteMenu, type MenuViewer } from '../src/utils/siteMenu';
import { LEAGUES, type League } from '../src/utils/league';

const viewer = (league: League) => ({ league, flags: {}, preview: false }) as unknown as App.Locals;
const lead = (league: League, path: string) => { const [p, q] = path.split('?'); return pageLead(league, p, new URLSearchParams(q), viewer(league)); };

describe('pageLead', () => {
    it('reads the page, its season path, its trailing slash and the boards of one page', () => {
        expect(lead('cfb', '/year/2026/teams/differential')).toMatch(/^Every team's offense set against/);
        expect(lead('cfb', '/tv/')).toBe("This week's college football games by day, network and kickoff time.");
        expect(lead('nfl', '/tv')).toContain("This week's NFL games");
        expect(lead('nfl', '/year/2026/ngs/rushing')).toContain('Next Gen Stats');
        expect(lead('mbb', '/all-time/players/pts')).toBe("The men's college basketball career leaders, by the stat you pick.");
        expect(lead('nba', '/leaderboards?board=teams')).toBe(lead('nba', '/leaderboards?board=teams&group=ratings'));
        expect(lead('nba', '/leaderboards?board=lineups')).toMatch(/groups of players/);
        expect(lead('nba', '/leaderboards')).not.toBeNull();
        // the board that shows: an unknown group is Ratings, and a board the viewer has no page for is the first one
        expect(lead('nba', '/leaderboards?board=teams&group=unknown')).toBe(lead('nba', '/leaderboards?board=teams'));
        const war = (on: boolean) => pageLead('nba', '/leaderboards', new URLSearchParams('board=value'), { league: 'nba', flagOverrides: { 'bball-war-boards': on } } as unknown as App.Locals);
        expect(war(false)).toBe(lead('nba', '/leaderboards?board=impact'));
        expect(war(true)).not.toBe(war(false));
        expect(lead('cfb', '/')).toBeNull();
        expect(lead('nba', '/team/13')).toBeNull();
    });

    it('is one short plain sentence, with no season, no source named and no token left', () => {
        for (const league of Object.keys(PAGE_LEADS) as League[]) for (const path of Object.keys(PAGE_LEADS[league])) {
            const text = lead(league, path.replace('/*', '/x'))!;
            expect(text, path).toMatch(/^[A-Z].*\.$/);
            expect(text.length, `${league} ${path}`).toBeLessThanOrEqual(130);
            expect(text, path).not.toMatch(/[{}]|\b20\d\d\b|247|—|\b(he|his|him|she|her)\b/i);
        }
    });
});

/** menu pages that write their own (components with Lead.astro), or need none: the scoreboards and the page lists */
const OWN: Partial<Record<League, string>> = {
    cfb: '/ /pages /pages#seasons /tendencies /styles /rivalries /battles /head-coaches /head-coaches/recent /head-coaches/hot-seat /conferences/paths /players/positions/qb /movers /rooms /honors /milestones /rankings/build /bowl-eligibility /playoff/formats /schedule-strength /schedule-swap /availability /lines /against-the-spread /win-totals /yards /transfers /hometowns /high-schools /recruiting /rosters /talent /draft /stadiums /territory /ballot /all-time-roster',
    nfl: '/ /pages /pages#seasons /tendencies /coordinators',
};

describe('every page in the menu', () => {
    it.each(Object.keys(LEAGUES) as League[])('opens with a sentence: %s', (league) => {
        const all = siteMenu(league, { listed: () => true, cupWindow: true } as unknown as MenuViewer).flatMap((s) => s.hubs.flatMap((h) => h.tabs.map((t) => t.path)));
        const without = all.filter((path) => !lead(league, path.replace('{year}', '2026').replace(/#.*/, '')));
        expect(new Set(without)).toEqual(new Set((OWN[league] ?? '/scoreboard /pages').split(' ')));
    });
});

describe('withLead', () => {
    const p = /<p class="([^"]*)" data-lead>/;
    it('goes under the first heading, on a line of its own in a wrapping row', () => {
        expect(withLead('<div class="d-flex"><h1 class="h3">A</h1><button></button></div>', 'B & C.'))
            .toBe('<div class="d-flex"><h1 class="h3">A</h1><p class="w-100 order-last m-0 mb-1" data-lead>B &amp; C.</p><button></button></div>');
    });
    it('comes first where the heading is hidden or missing, and leaves a page with its own alone', () => {
        for (const html of ['<h1 class="visually-hidden">A</h1><table></table>', '<table></table>']) {
            expect(withLead(html, 'B.')).toBe(`<div class="container"><p class="m-0 mb-2" data-lead>B.</p></div>${html}`);
        }
        const own = '<h1>A</h1><p class="m-0" data-lead>Mine.</p>';
        expect(withLead(own, 'B.')).toBe(own);
        expect(withLead('<h1>A</h1>', 'B.')).toMatch(p);
    });
});

