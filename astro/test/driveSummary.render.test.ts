import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { loadGzJson } from './helpers/tables';
import returnGames from './fixtures/drive-summary-returns.json';
import { driveEnd, driveSummaryLines, scoringPlayEnd, touchdownDriveEnd } from '../src/utils/driveSummary';

// G2, 'game-drive-summary': the Drives panel's condensed Drive Summary from the /process payload's driveSummary, on
// real offline payloads (fixtures/README.md): CMU (2117) at OKST (197) 2016 and CLE (5) at JAX (30) 2026. The expected
// numbers were read from the same files apart from this code (2026-12-13).
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
const FIXTURES = { cfb: 'usage-cfb-400869270.json.gz', nfl: 'usage-nfl-401872922.json.gz' } as const;
// the page renders the payload as the route reads it (retrieveProcessedGame), served from the fixture
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const m = String(url).match(/\/(cfb|nfl)\/(\d+)\/process/);
        if (!m) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(JSON.stringify(loadGzJson(FIXTURES[m[1] as keyof typeof FIXTURES])), { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));
const game = (league: keyof typeof FIXTURES) => structuredClone(loadGzJson(FIXTURES[league]));
const ids = (g: any) => [g.teamInfo.away.id, g.teamInfo.home.id];
const line = (g: any, teams = ids(g)) => driveSummaryLines(g.driveSummary, teams)!.map((l) => [l.teamId, l.drives, l.td, l.fg, l.punt, l.turnovers, l.start]);

describe('driveEnd: ESPN\'s drive results, which vary by season', () => {
    test.each([
        ['TD', 'td'], ['RUSHING TD', 'td'], ['PASSING TD', 'td'], ['Touchdown', 'td'], ['PASSING TD TD', 'td'], ['RUSHING TD TD', 'td'],
        ['FUMBLE, SF', null], ['SF', null],
        ['FG', 'fg'], ['MADE FG', 'fg'], ['FG GOOD', 'fg'],
        ['PUNT', 'punt'], ['PUNT TD', 'punt'], ['PUNT RETURN TD', 'punt'], ['BLOCKED PUNT', 'punt'], ['BLOCKED PUNT TD', 'punt'],
        ['INT', 'turnover'], ['INT TD', 'turnover'], ['INT RETURN TOUCH', 'turnover'], ['INTERCEPTED PASS', 'turnover'],
        ['FUMBLE', 'turnover'], ['FUMBLE TD', 'turnover'], ['FUMBLE RETURN TD', 'turnover'],
        ['DOWNS', null], ['MISSED FG', null], ['FG MISSED', null], ['END OF HALF', null], ['END OF HALF TD', null],
        ['END OF GAME', null], ['SAFETY', null], ['2 POINT CONVERSION', null], ['', null], [null, null],
    ] as [string | null, string | null][])('%s -> %s', (code, end) => expect(driveEnd(code)).toBe(end));
    // a score whose code reads null, read from its finishing play (real plays from the sdv-py fixtures)
    test.each([
        ['Zabien Brown 99 Yd Interception Return (Max Gilbert Kick)', 'turnover'],
        ['Blake Shapen run for 1 yd for a TD', 'td'],
        ['Jake Moretti 42 Yd Field Goal', 'fg'],
        ['E.James return 77 yards on a punt for a TOUCHDOWN', 'punt'],
        // NFL and CFB wording of the same plays (sdv-py fixtures 401772839, 302540025)
        ['J.Karty 44 yard field goal is BLOCKED (J.Davis) ... RECOVERED by PHI-J.Davis ... TOUCHDOWN.', null],
        ['pass complete to Ryan Deehan, fumbled, recovered by Cal Darian Hagan ... for a TOUCHDOWN.', 'turnover'],
        ['C.Waitman punts 50 yards ... returned for a TOUCHDOWN', 'punt'],
        ['Team Safety', null], ['Missed Field Goal return 100 yards for a TD', null], ['Blocked Field Goal returned for a TD', null], ['', null],
    ] as [string, string | null][])('%s -> %s', (play, end) => expect(scoringPlayEnd(play)).toBe(end));
});

// NM-0458: finishing plays of drives ESPN coded TD, each in the wording of the season that wrote it (espn_cfb_pbp and
// espn_nfl_pbp). Over 61,176 such drives in 18 season files the reading matches ESPN's own play type on 61,164.
describe('touchdownDriveEnd: a TD code is a touchdown unless the score was a return', () => {
    test.each([
        ['Ty Simpson pass complete to Josh Cuevas for 2 yds for a TD (Conor Talty KICK)', 'td'],
        ['(09:08) Shotgun #4 L.Martin rush middle for 4 yards gain to the UCF00 TOUCHDOWN, clock 08:54 #44 W.Ferrin kickoff 65 yards', 'td'],
        ['Jalen McCleskey 26 Yd pass from Mason Rudolph (Two-point pass intercepted)', 'td'],
        ['Vinny Anthony II 95 Yd Kickoff Return (Nathanial Vakos Kick)', null],
        ['Austin Alexander returns blocked FG 88 yds for a TD (M. Connington KICK)', null],
        ['Tate Hallock 32 Yd Interception Return (Two-Point Pass Conversion Failed)', 'turnover'],
        ['Anthony Colandrea pass intercepted Corban Hondru return for 47 yds for a TD (Dom Dzioban KICK)', 'turnover'],
        ['Caleb Wooden 16 Yd Return of Blocked Punt (Scott Starzyk Kick)', 'punt'],
        ['Sa. Evans punt for 42 yds, N. Acevedo returns for 63 yds for a TD (G. Plascencia KICK)', 'punt'],
        // the offense's own recovery; ESPN words an opponent's the same way, so neither reads as a return
        ['K.J. Costello run for 1 yd K.J. Costello fumbled, recovered by Stanf Cameron Scarlett for a TD, (Jet Toner KICK)', 'td'],
        ['', 'td'], [null, 'td'],
    ] as [string | null, string | null][])('%s -> %s', (play, end) => expect(touchdownDriveEnd(play)).toBe(end));
});

describe('driveSummaryLines on real payloads (away, home)', () => {
    // hand counts from the drive lists: team, TD, FG, punt, TO
    test.each([
        // ALA's punt FSU muffed and ALA fell on (coded FUMBLE, ALA drives again): not a turnover (NM-0459)
        ['401752665', '333', ['2', '1', '2', '0']], ['401752665', '52', ['4', '1', '3', '0']],
        // MSU's pick-six, coded TD: MSU's turnover
        ['401752802', '127', ['3', '0', '6', '1']], ['401752802', '2711', ['0', '0', '5', '1']],
        // the UCF punt BYU returned for a score, coded TD: a punt; UCF's fumble BYU took over still counts
        ['401756963', '2116', ['3', '0', '3', '2']], ['401756963', '252', ['4', '2', '1', '0']],
        // ARST's fumble KENN recovered; ESPN lists no KENN drive after it, so ARST drives next, 4:18 later: a turnover
        ['401757261', '2032', ['3', '0', '8', '1']],
    ] as [keyof typeof returnGames, string, string[]][])('%s, team %s', (id, team, want) => {
        const [l] = driveSummaryLines(returnGames[id] as any, [team])!;
        expect([l.td, l.fg, l.punt, l.turnovers]).toEqual(want);
    });
    test('a kickoff return filed on the kicking team\'s drive counts nowhere (401752696, a whole payload)', () => {
        const g = loadGzJson('game-401752696.json.gz');
        const team = g.driveSummary.scores.find((s: any) => /Kickoff Return/.test(s.finishing_play)).team_id;
        const coded = g.driveSummary.chart.filter((c: any) => String(c.team_id) === String(team) && driveEnd(c.result) === 'td').length;
        expect(driveSummaryLines(g.driveSummary, [team])![0].td).toBe(String(coded - 1));
    });
    test('a fumble returned for a score stays a turnover though the same team drives next', () => {
        const g = structuredClone(returnGames['401752665']) as any;
        const f = g.chart.find((c: any) => c.result === 'FUMBLE');
        g.scores.push({ team_id: f.team_id, period: f.period, result: 'FUMBLE', finishing_play: 'x fumbled, returned for a TD' });
        expect(driveSummaryLines(g, ['333'])![0].turnovers).toBe('1');
    });
    test('a fumble with no clock on either side of it is not called kept', () => {
        const g = structuredClone(returnGames['401752665']) as any;
        g.chart.find((c: any) => c.result === 'FUMBLE').end_clock = null;
        expect(driveSummaryLines(g, ['333'])![0].turnovers).toBe('1');
    });
    test('college: the whole game, each side\'s drives add up', () => {
        // team, drives, TD, FG, punt, TO (interceptions + fumbles), average start
        expect(line(game('cfb'))).toEqual([['2117', '13', '4', '1', '6', '2', 'OWN 21'], ['197', '13', '3', '2', '5', '1', 'OWN 37']]);
    });
    test('NFL: a team with no turnovers', () => {
        expect(line(game('nfl'))).toEqual([['5', '9', '1', '1', '3', '2', 'OWN 33'], ['30', '9', '4', '2', '2', '0', 'OWN 32']]);
    });
    test('return touchdowns count where the offense lost the ball', () => {
        const g = game('cfb');
        const away = String(ids(g)[0]);
        const mine = g.driveSummary.chart.filter((c: any) => String(c.team_id) === away);
        mine.find((c: any) => c.result === 'INT').result = 'INT TD';
        mine.find((c: any) => c.result === 'FUMBLE').result = 'FUMBLE RETURN TD';
        mine.find((c: any) => c.result === 'PUNT').result = 'BLOCKED PUNT TD';
        expect(line(g)[0]).toEqual(['2117', '13', '4', '1', '6', '2', 'OWN 21']);
    });
    test('a score coded only by the clock counts from its finishing play, once', () => {
        const g = game('cfb');
        const away = String(ids(g)[0]);
        // the away team's interception becomes an END OF HALF TD pick-six; its scores row names the play
        const drive = g.driveSummary.chart.find((c: any) => String(c.team_id) === away && c.result === 'INT');
        drive.result = 'END OF HALF TD';
        g.driveSummary.scores.push({ team_id: away, period: drive.period, result: 'END OF HALF TD', finishing_play: 'Zabien Brown 99 Yd Interception Return' });
        expect(line(g)[0]).toEqual(['2117', '13', '4', '1', '6', '2', 'OWN 21']);
        // a scores row whose code already counted adds nothing
        g.driveSummary.scores.push({ team_id: away, period: 1, result: 'TD', finishing_play: 'x 5 Yd pass from y' });
        expect(line(g)[0][2]).toBe('4');
    });
    test('no summary, or none for these teams: no table, never invented numbers', () => {
        expect(driveSummaryLines(null, [1, 2])).toBeNull();
        expect(driveSummaryLines({ teams: {} }, [1, 2])).toBeNull();
        expect(driveSummaryLines(game('cfb').driveSummary, [1, 2])).toBeNull();
    });
    test('a team the summary leaves out reads as dashes; no chart dashes the result counts', () => {
        const g = game('cfb');
        const [away, home] = ids(g).map(String);
        delete g.driveSummary.teams[away];
        expect(line(g)).toEqual([[away, '—', '—', '—', '—', '—', '—'], ['197', '13', '3', '2', '5', '1', 'OWN 37']]);
        const bare = driveSummaryLines({ teams: { [home]: g.driveSummary.teams[home] } }, ids(g))!;
        expect(bare[1]).toEqual({ teamId: home, drives: '13', td: '—', fg: '—', punt: '—', turnovers: '—', start: 'OWN 37' });
    });
});

let container: AstroContainer;
beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
});
// on undefined: no override, so the flag's own state (a public viewer)
async function render(league: keyof typeof FIXTURES, on?: boolean) {
    const { retrieveProcessedGame } = await import('../src/resources/python');
    const g: any = await retrieveProcessedGame(league === "cfb" ? 400869270 : 401872922, 30, league);
    const { default: Page } = await import('../src/components/game/GamePage.astro');
    const id = league === 'cfb' ? '400869270' : '401872922';
    const path = league === 'nfl' ? `/nfl/game/${id}` : `/game/${id}`;
    return container.renderToString(Page, {
        props: { id, game: g, league },
        request: new Request(`https://gameonpaper.com${path}`),
        locals: { league, flagOverrides: on === undefined ? {} : { 'game-drive-summary': on } } as any,
    });
}
const teamStatsIsland = (html: string) => [...html.matchAll(/<astro-island\b[^>]*>/g)].map((m) => m[0]).find((t) => t.includes('/SituationalSection.svelte"'))!;

describe('the game page renders it at the top of the Drives panel, not in Team Stats', () => {
    for (const league of ['cfb', 'nfl'] as const) {
        test(`[${league}] on: one table, inside Drives before the drive list, and nothing new in the Team Stats island`, async () => {
            const html = await render(league, true);
            const at = html.indexOf('data-flag="game-drive-summary"');
            expect(at).toBeGreaterThan(html.indexOf('id="drives"'));
            // above the drive list (its shading guide caption)
            expect(at).toBeLessThan(html.indexOf('Drive shading guide', html.indexOf('id="drives"')));
            expect(html.indexOf('data-flag="game-drive-summary"', at + 1)).toBe(-1);
            const flat = html.replace(/>\s+</g, '><');
            const heads = [...flat.slice(at).matchAll(/<th class="numeral"[^>]*>([^<]+)<\/th>/g)].slice(0, 6).map((m) => m[1]);
            expect(heads).toEqual(['Drives', 'TD', 'FG', 'Punt', 'TO', 'Avg start']);
            // the away row's cells in column order: drives, TD, FG, punt, TO, average start
            const cells = (v: string[]) => v.map((x, i) => `<td class="numeral" style="text-align: center;${i === 5 ? ' white-space: nowrap;' : ''}">${x}</td>`).join('');
            expect(flat).toContain(league === 'cfb' ? cells(['13', '4', '1', '6', '2', 'OWN 21']) : cells(['9', '1', '1', '3', '2', 'OWN 33']));
            expect(html.slice(html.indexOf('id="team-stats"'), html.indexOf('id="drives"'))).not.toContain('game-drive-summary');
            expect(teamStatsIsland(html)).not.toContain('driveRows');
        });
        test(`[${league}] on, a payload without the summary (an older copy): no table`, async () => {
            const { retrieveProcessedGame } = await import('../src/resources/python');
            const g: any = await retrieveProcessedGame(league === 'cfb' ? 400869270 : 401872922, 30, league);
            delete g.driveSummary;
            const { default: Page } = await import('../src/components/game/GamePage.astro');
            const html = await container.renderToString(Page, { props: { id: String(g.gameId ?? ''), game: g, league },
                request: new Request('https://gameonpaper.com/'), locals: { league, flagOverrides: { 'game-drive-summary': true } } as any });
            expect(html).not.toContain('game-drive-summary');
        });
        test(`[${league}] public (owner 2026-12-22): an anonymous viewer gets the table, once, inside Drives`, async () => {
            const html = await render(league);
            const at = html.indexOf('data-flag="game-drive-summary"');
            expect(at).toBeGreaterThan(html.indexOf('id="drives"'));
            expect(html.indexOf('data-flag="game-drive-summary"', at + 1)).toBe(-1);
        });
        test(`[${league}] off: no table, and the Team Stats island carries nothing new`, async () => {
            const html = await render(league, false);
            expect(html).not.toContain('game-drive-summary');
            // (the play rows' own "Drive Summary:" line predates this)
            expect(html).not.toMatch(/box-heading">\s*Drive Summary\s*<\/th>/);
            expect(teamStatsIsland(html)).not.toContain('driveRows');
        });
    }
});
