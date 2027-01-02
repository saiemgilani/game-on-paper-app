// ACC-2026-0725: weekly tendencies. Every 2025 game log row of college football and the NFL, and the NFL's 2014 postseason with its Pro Bowl
// (test/fixtures/README.md, weekly-tendencies-2025.json.gz), held to the season's own table of play tendencies, which is counted from the plays.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { nflPostseasonWeeks } from '../src/utils/league';
import { moreIsBetter, sortTendencies, tendencyGrid, tendencyShade, tendencyTeams, tendencyText, tendencyValue, type TendencyGameRow } from '../src/utils/weeklyTendencies';
import { withoutRoot } from './helpers/astroRoot';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });
type Row = Record<string, any>;
const open = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))).toString());
const raw = open('weekly-tendencies-2025.json.gz');
const unpack = (p: { columns: string[]; rows: unknown[][] }): Row[] => p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])));
const CFB = unpack(raw.cfb) as TendencyGameRow[], TEAMS = unpack(raw.cfbTeams);
const named = (rows: Row[]) => rows.map(({ pos_team_id, pos_team, ...r }) => ({ ...r, team_id: pos_team_id, team: pos_team })) as TendencyGameRow[];
const NFL = named(unpack(raw.nfl)), NFL_2014 = named(unpack(raw.nfl2014));
const FBS = new Map(TEAMS.map((t) => [t.team_id as number, { name: t.pos_team as string, conference: t.conference as string | null }]));
const ROUNDS = nflPostseasonWeeks(2025), SEAHAWKS = 26, INDIANA = 84;
const of = (league: 'cfb' | 'nfl', side: 'offense' | 'defense' = 'offense') => (league === 'cfb' ? tendencyTeams(CFB, side, FBS) : tendencyTeams(NFL, side, null, ROUNDS));

const feed = { fail: false, empty: false };
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_: unknown, table: string) => {
        if (feed.fail) throw new Error('down');
        if (feed.empty) return [];
        return { adv_team_gamelog: CFB, adv_team: unpack(raw.nfl), team_summaries: TEAMS }[table];
    },
    sdvIngestStamp: async () => '2026-12-23T22:21:00Z',
}));
const { prepareTendencies } = await import('../src/routes/weeklyTendencies');
const { default: Page } = await import('../src/components/teamtools/WeeklyTendencies.astro');
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { Object.assign(feed, { fail: false, empty: false }); });
const request = (path: string) => ({ url: new URL(`https://gameonpaper.com${path}`), locals: {}, cache: { set: () => {} }, response: { headers: new Headers(), status: 200 } }) as any;
async function show(league: 'cfb' | 'nfl', query: string) {
    const astro = request(`${league === 'nfl' ? '/nfl' : ''}/tendencies${query}`), props = await prepareTendencies(astro, league);
    return { astro, props, html: withoutRoot(await container.renderToString(Page, { props: props as any, request: new Request(astro.url), locals: { league } as any })) };
}
const text = (h: string) => h.replaceAll('&#39;', "'").replaceAll('&amp;', '&').replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const rowsOf = (h: string, id: string) => (new RegExp(`id="${id}"[\\s\\S]*?</table>`).exec(h)![0].match(/<tr[\s\S]*?<\/tr>/g) ?? []).map((r) => (r.match(/<t[dh][\s\S]*?<\/t[dh]>/g) ?? []).map(text));

describe('the counts', () => {
    // observed: the NFL's counts are equal, and no college team is more than 2 plays and 0.12 points of pass rate apart, on either side of the ball
    test.each([['cfb', 136, 2, 0.0012], ['nfl', 32, 0, 0.000001]] as const)('a season adds up to the play tendencies table: %s', (league, teams, plays, rate) => {
        const table = unpack(raw[`${league}Season`]), off = of(league).teams, def = of(league, 'defense').teams;
        expect([off.length, table.length]).toEqual([teams, teams]);
        for (const want of table) {
            const own = off.find((t) => t.id === want.pos_team_id)!, faced = def.find((t) => t.id === want.pos_team_id)!;
            expect(own.games.length, own.name).toBe(want.games);
            for (const [games, n, pass] of [[own.games, want.plays, want.pass_rate], [faced.games, want.def_plays, want.def_pass_rate]] as const) {
                expect(Math.abs(tendencyValue(games, 'plays')! * games.length - n), own.name).toBeLessThanOrEqual(plays + 1e-6);
                expect(Math.abs(tendencyValue(games, 'pass')! - pass), own.name).toBeLessThanOrEqual(rate);
            }
        }
    });
    test("a defense's week is its opponent's offense in that game", () => {
        const off = of('nfl').teams, def = of('nfl', 'defense').teams;
        for (const d of def) for (const g of d.games) expect(g.counts).toBe(off.find((t) => t.id === g.opponent)!.games.find((o) => o.id === g.id)!.counts);
    });
    test('a week with two games is both of them, per play', () => {
        const { teams } = of('cfb'), finalist = teams.find((t) => t.id === INDIANA)!, post = finalist.games.filter((g) => g.week === 'post');
        expect(post).toHaveLength(3);
        const sum = (k: 'passes' | 'scrimmage_plays') => post.reduce((a, g) => a + g.counts[k], 0);
        expect(tendencyValue(post, 'pass')).toBeCloseTo(sum('passes') / sum('scrimmage_plays'), 12);
        expect(tendencyValue(post, 'plays')).toBeCloseTo(sum('scrimmage_plays') / 3, 12);
    });
    test('NFL rounds are columns of their own, and no all-star team is listed', () => {
        expect(of('nfl').weeks.map((w) => w.label).slice(-5)).toEqual(['18', 'WC', 'DIV', 'CONF', 'SB']);
        expect(NFL_2014.map((r) => r.team)).toContain('Team Irvin');
        const post = tendencyTeams(NFL_2014, 'offense', null, nflPostseasonWeeks(2014));
        expect(post.weeks.map((w) => w.label)).toEqual(['WC', 'DIV', 'CONF', 'SB']);
        expect(post.teams).toHaveLength(12);
        expect(of('cfb').weeks.at(-1)).toMatchObject({ key: 'post', label: 'Post' });
    });
    test('the last three games are the last three, and the change is against the season', () => {
        const { teams, weeks } = of('nfl'), rows = tendencyGrid(teams, weeks, 'pass'), r = rows.find((x) => x.team.id === SEAHAWKS)!;
        expect(r.team.games.slice(-3).map((g) => g.week)).toEqual(['Divisional', 'Conference Championship', 'Super Bowl']);
        expect(r.recent).toBe(tendencyValue(r.team.games.slice(-3), 'pass'));
        expect(r.change).toBeCloseTo(r.recent! - r.season!, 12);
        expect(r.weeks.filter((v) => v === null).length).toBe(weeks.length - r.team.games.length);
    });
});

describe('reading it', () => {
    test('better is greener and first, turned around for a defense and for stuffed runs, and style takes no color', () => {
        expect([moreIsBetter('epa', 'offense'), moreIsBetter('epa', 'defense'), moreIsBetter('stuffed', 'offense'), moreIsBetter('stuffed', 'defense'), moreIsBetter('pass', 'offense')]).toEqual([true, false, false, true, null]);
        const up = tendencyShade([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], true), down = tendencyShade([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], false);
        expect([up(10), up(1), down(1), down(10), up(null), tendencyShade([1, 2], null)(1)]).toEqual(['hulk-bg-level-9', 'hulk-bg-level-0', 'hulk-bg-level-9', 'hulk-bg-level-0', null, null]);
        const { teams, weeks } = of('nfl', 'defense'), sorted = sortTendencies(tendencyGrid(teams, weeks, 'epa'), 'season', moreIsBetter('epa', 'defense')).map((r) => r.season!);
        expect(sorted).toEqual([...sorted].sort((a, b) => a - b));
    });
    test('numbers', () => {
        expect([tendencyText('pass', 0.553), tendencyText('epa', -0.123), tendencyText('epa', -0.001), tendencyText('epa', 0.05, true), tendencyText('plays', 61.4), tendencyText('epa', null)]).toEqual(['55%', '-0.12', '0.00', '+0.05', '61', '']);
    });
});

describe('the page', () => {
    test.each([['cfb', 136], ['nfl', 32]] as const)('every team down, every week across: %s', async (league, teams) => {
        const { html, props } = await show(league, '?season=2025&stat=pass'), rows = rowsOf(html, 'tendencies-table');
        expect(rows).toHaveLength(teams + 2);
        expect(rows.every((r) => r.length === rows[0].length)).toBe(true);
        expect(rows[0].slice(1, 4).map((h) => h.replace(/ ▼/, ''))).toEqual(['Season', 'Last 3', 'Change']);
        expect(props.board!.average.season).toBeGreaterThan(0.4);
        expect(text(html)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);
        expect(/id="tendencies-table"[\s\S]*?<\/table>/.exec(html)![0]).not.toContain('hulk-bg');
    });
    test('a conference keeps its teams and its shading', async () => {
        const all = await show('cfb', '?season=2025'), sec = await show('cfb', '?season=2025&conference=sec');
        expect(sec.props.conference?.name).toBe('SEC');
        expect(rowsOf(sec.html, 'tendencies-table')).toHaveLength(18);
        const row = (h: string) => /<tr data-team="61"[\s\S]*?<\/tr>/.exec(h)![0].match(/hulk-bg-level-\d/g);
        expect(row(sec.html)).toEqual(row(all.html));
    });
    test("one team's games, each with its opponent and every stat", async () => {
        const { html } = await show('nfl', `?season=2025&team=${SEAHAWKS}&view=defense`), rows = rowsOf(html, 'tendencies-games');
        expect(rows).toHaveLength(1 + 20 + 2);
        expect(rows[20].slice(0, 2)).toEqual([expect.stringContaining('New England Patriots'), 'SB']);
        expect(html).toContain('/nfl/game/401772988');
        expect(html).not.toContain('tendencies-stat');
        expect(text(html)).not.toMatch(/NaN|undefined|Infinity|\bnull\b|\[object/);
    });
    test('a failed read is a 503, and a season without games says so', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = true;
        const down = await show('nfl', '');
        expect([down.astro.response.status, down.html.includes('tendencies-unavailable')]).toEqual([503, true]);
        Object.assign(feed, { fail: false, empty: true });
        const none = await show('cfb', '');
        expect([none.astro.response.status, none.html.includes('tendencies-empty')]).toEqual([200, true]);
    });
});
