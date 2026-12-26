// ACC-2026-0580, 'cfb-poll-ratings': the columns the GoP vs Polls view of /rankings adds beside a poll, and the teams both ratings
// place apart from it. The polls and GoP ratings are the rows of fixtures/rankings-analytics.json.gz; the FPI snapshots, what each
// had seen, the closing lines and the expected numbers are fixtures/cfb-poll-ratings.json.gz, worked out in Python (see fixtures/README.md).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { MarketLine } from '../src/utils/marketRating';
import type { FpiRank } from '../src/utils/pollRatings';
import type { CfbRating, PollRow } from '../src/utils/rankings';
import { withoutRoot } from './helpers/astroRoot';
import { checkMoreBoard } from './helpers/columnPicker';

const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const POLL_ROWS = gz('rankings-analytics').cfb;
const FX: {
    fpi_weekly: Record<string, { columns: string[]; rows: unknown[][] }>;
    snapshots: Record<string, { week: number; last_updated: string | null; oos: boolean; seen: number[] }[]>;
    oracle: Record<string, { rows: Record<string, [number | null, number | null, number | null, 'in' | 'out' | null]>; higher: string[]; lower: string[] }>;
    matchup_line: Record<string, { columns: string[]; rows: unknown[][] }>;
    market: Record<string, Record<string, Record<string, number>>>;
} = gz('cfb-poll-ratings');
const named = <T,>(rows: any[]): T[] => rows.map((r) => ({ ...r, team_id: String(r.team_id) }));
const rowsOf = (t?: { columns: string[]; rows: unknown[][] }) => (t?.rows ?? []).map((r) => Object.fromEntries(t!.columns.map((c, i) => [c, r[i]])));
const fpiOf = (y: number | string) => named<FpiRank>(rowsOf(FX.fpi_weekly[y]));
// as the API sends them, team ids as numbers
const linesOf = (y: number | string) => rowsOf(FX.matchup_line[y]) as unknown as MarketLine[];

const feed = vi.hoisted(() => ({ reads: [] as string[], fail: new Set<string>(), empty: new Set<string>() }));
vi.mock('../src/utils/telemetry', async (orig) => ({ ...(await orig<typeof import('../src/utils/telemetry')>()), wrappedFetch: async () => new Response('{"data":[]}', { status: 200 }) }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_: unknown, table: string, q: Record<string, string>) => {
        feed.reads.push(table === 'matchup_line' ? `${table} ${q.season}` : table);
        if (feed.fail.has(table)) throw new Error('down');
        if (feed.empty.has(`${table} ${q.season}`)) return [];
        return table === 'fpi_weekly' ? fpiOf(q.season) : table === 'matchup_line' ? linesOf(q.season) : POLL_ROWS[table]?.[q.season] ?? [];
    },
}));

const { comparePoll, compareWeeks, isSelection } = await import('../src/utils/rankings');
const { MARKET_FIRST_SEASON, marketRanks, marketRatings } = await import('../src/utils/marketRating');
const { fpiThrough, pollRatings, DISAGREEMENT_ROWS } = await import('../src/utils/pollRatings');
const { prepareRankings, RANKINGS_CACHE } = await import('../src/routes/rankings');

const SEASONS = [2004, 2014, 2020, 2025];
const polls = Object.fromEntries(SEASONS.map((y) => [y, named<PollRow>(POLL_ROWS.poll_analytics[y])]));
const gop = Object.fromEntries(SEASONS.map((y) => [y, named<CfbRating>(POLL_ROWS.ratings_weekly[y])]));
const work = (y: number, at: ReturnType<typeof compareWeeks>[number]) => pollRatings(polls[y], fpiOf(y), y, at, comparePoll(polls[y], gop[y], at));

test("what each FPI snapshot has seen agrees with the wins and losses in it, 2005 to 2026", () => {
    const skipped: string[] = [], wrong: string[] = [];
    for (const [y, weeks] of Object.entries(FX.snapshots)) for (const s of weeks) {
        const seen = fpiThrough(Number(y), { week: s.week, last_updated: s.last_updated, snapshot_out_of_sequence: s.oos });
        if (seen === null) { if (!s.oos) skipped.push(`${y} ${s.week}`); }
        else if (!s.seen.includes(seen)) wrong.push(`${y} ${s.week}`);
    }
    // a preseason snapshot in 2005, a midweek one in 2020 and 2023; Dec 12 and 13 of 2024 and 2025, whose Week 15 snapshot is the same ratings
    expect(skipped).toEqual(['2005 16', '2020 16', '2023 3', '2024 16', '2025 16']);
    // a season's first snapshot, where some teams' records are empty: 93 to 97% match, or it is a preseason one no poll week reads
    expect(wrong).toEqual(['2007 1', '2008 1', '2009 1', '2010 1', '2026 1']);
    // the label alone would be a week off in one era or the other
    expect(FX.snapshots[2026].slice(1).every((s) => !s.seen.includes(s.week) || s.week === 15)).toBe(true);
    expect(FX.snapshots[2025].find((s) => s.week === 9)!.seen).toEqual([9]);
});

test('every row of every poll week matches the second calculation', () => {
    let weeks = 0;
    for (const y of SEASONS) for (const poll of ['ap', 'coaches', 'cfp'] as const) for (const at of compareWeeks(polls[y], gop[y], poll)) {
        if (isSelection(at)) continue;
        const key = `${y} ${poll} ${at.week}`, want = FX.oracle[key], got = work(y, at);
        expect(want, key).toBeDefined();
        expect(Object.fromEntries(Object.entries(got.rows).map(([id, r]) => [id, [r.fpi, r.preseason, r.move, r.turn]])), key).toEqual(want.rows);
        expect([got.higher.map((d) => d.team_id), got.lower.map((d) => d.team_id)], key).toEqual([want.higher, want.lower]);
        weeks++;
    }
    expect(weeks).toBeGreaterThan(100);
});

test('a season before ESPN\'s ratings has no FPI and no disagreements; the committee borrows the AP\'s preseason', () => {
    const old = work(2004, compareWeeks(polls[2004], gop[2004], 'ap').at(-1)!);
    expect([old.fpi, old.preseason, old.higher, old.lower]).toEqual([false, 'ap', [], []]);
    expect(work(2014, compareWeeks(polls[2014], gop[2014], 'cfp')[0]).preseason).toBe('ap');
    expect(work(2025, compareWeeks(polls[2025], gop[2025], 'ap')[3]).preseason).toBeNull();
});

describe("the market's rating", () => {
    const lines = (y: number) => linesOf(y).map((r) => ({ ...r, home_team_id: String(r.home_team_id), away_team_id: String(r.away_team_id) }));
    test('every team of every week of 2020 and 2025 matches a least-squares fit made in Python', () => {
        for (const y of [2020, 2025]) {
            const now = lines(y), before = lines(y - 1);
            for (const [week, want] of Object.entries(FX.market[y])) {
                const got = marketRatings(now, before, Number(week));
                expect([...got.keys()].toSorted(), `${y} ${week}`).toEqual(Object.keys(want).toSorted());
                for (const [id, v] of got) expect(Math.abs(v - want[id]), `${y} ${week} ${id}`).toBeLessThan(2e-6);
                const order = Object.entries(want).sort(([, a], [, b]) => b - a).map(([id]) => id);
                expect([...marketRanks(now, before, Number(week)).keys()], `${y} ${week}`).toEqual(order);
            }
        }
    });

    test('a team whose first line comes after the week is rated on last season alone, and moves no other rating', () => {
        const now = lines(2025), before = lines(2024), plays = (g: { home_team_id: string; away_team_id: string }, id: string) => g.home_team_id === id || g.away_team_id === id;
        const early = new Set(now.filter((g) => g.week <= 1 && g.spread !== null).flatMap((g) => [g.home_team_id, g.away_team_id]));
        const all = marketRatings(now, before, 1), late = [...all.keys()].filter((id) => !early.has(id));
        expect(late.length).toBeGreaterThan(0);
        const id = late[0], without = marketRatings(now.filter((g) => !plays(g, id)), before, 1);
        expect(without.has(id)).toBe(false);
        expect(without.size).toBeLessThan(all.size);
        for (const [team, v] of without) expect(v, team).toBeCloseTo(all.get(team)!, 9);
    });

    test('a later week, a bowl or a game without a line changes nothing; no last season or no line yet gives nothing', () => {
        const now = lines(2025), before = lines(2024), want = marketRatings(now, before, 9);
        expect(now.some((g) => g.season_type === 'postseason') && before.some((g) => g.spread === null)).toBe(true);
        expect(marketRatings(now, before.filter((g) => g.spread !== null), 9)).toEqual(want);
        const played = now.map((g) => (g.week > 9 || g.season_type !== 'regular' ? { ...g, spread: 99 } : g));
        for (const [id, v] of marketRatings(played, before, 9)) expect(v, id).toBeCloseTo(want.get(id)!, 9);
        expect(marketRatings(now, [], 9).size).toBe(0);
        expect(marketRatings(now, before, 0).size).toBe(0);
        expect(marketRatings([], before, 9).size).toBe(0);
    });
});

const ON = { preview: true, flagOverrides: { 'gop-plus': false } };
const OFF = { preview: true, flagOverrides: { 'gop-plus': false, 'cfb-poll-ratings': false } };
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { feed.reads.length = 0; feed.fail.clear(); });

describe('the page', { timeout: 60_000 }, () => {
    const render = async (path: string, locals: object = ON) => {
        const { default: Page } = await import('../src/pages/rankings.astro');
        return withoutRoot(await (await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}`), locals: { ...locals } as any })).text());
    };
    const prepare = async (path: string, locals: object = ON) => {
        const held: unknown[] = [];
        const astro = { params: {}, url: new URL(`https://gameonpaper.com${path}`), locals: { ...locals }, cache: { set: (v: unknown) => held.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
        return { props: await prepareRankings(astro), held, status: astro.response.status };
    };
    const text = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
    const table = (html: string, id: string) => html.split(`id="${id}"`)[1].split('</table>')[0];
    const head = (html: string, id: string) => text(table(html, id).split('<thead>')[1].split('</thead>')[0]);
    const row = (html: string, id: string, team: string) => text(`<${table(html, id).split(`data-team="${team}"`)[1].split('</tr>')[0].replace(/^/, 'tr')}`);
    const NINE = '/rankings?view=gop&poll=ap&season=2014&week=9', LATE = '/rankings?view=gop&poll=ap&season=2025&week=9';
    // the first header is the poll's own name and Move comes before the team here, so the page says which column the name is
    test("'hide-columns-more' (ACC-2026-0454): every column but the rank and the team hides, Move too", async () => {
        await checkMoreBoard((flags) => render(NINE, { preview: true, flagOverrides: { ...ON.flagOverrides, ...flags } }), `https://gameonpaper.com${NINE}`,
            { names: ['Move', 'GoP', 'Diff', 'Coaches', 'FPI', 'Pre'] });
        await checkMoreBoard((flags) => render(LATE, { preview: true, flagOverrides: { ...ON.flagOverrides, ...flags } }), `https://gameonpaper.com${LATE}`,
            { names: ['Move', 'GoP', 'Diff', 'Coaches', 'FPI', 'Market'] });
    });

    test('the columns and the disagreements', async () => {
        const html = await render(NINE);
        expect(head(html, 'rankings-gop')).toBe('AP Move Team GoP Diff Coaches FPI Pre');
        const want = FX.oracle['2014 ap 9'];
        for (const side of ['higher', 'lower'] as const) {
            expect([...table(html, `rankings-${side}`).matchAll(/data-team="(\d+)"/g)].map((m) => m[1])).toEqual(want[side]);
            expect(want[side].length).toBeLessThanOrEqual(DISAGREEMENT_ROWS);
        }
        const [id, [fpi, pre]] = Object.entries(want.rows).find(([, r]) => r[0] !== null && r[1] !== null && r[2] !== null)!;
        expect(row(html, 'rankings-gop', id).endsWith(` ${fpi} ${pre}`)).toBe(true);
        expect(text(html.replace(/<(script|style)[\s\S]*?<\/\1>/g, ''))).not.toMatch(/\b(NaN|undefined|null)\b/);
    });

    test('no preseason poll, no FPI: the column goes and the page says so', async () => {
        const now = await render(LATE);
        expect(head(now, 'rankings-gop')).toBe('AP Move Team GoP Diff Coaches FPI Market');
        expect(now).toContain('id="rankings-no-preseason"');
        const old = await render('/rankings?view=gop&poll=ap&season=2004&week=9');
        expect(head(old, 'rankings-gop')).toBe('AP Move Team GoP Diff Coaches Pre');
        expect(old).toContain('id="rankings-no-fpi"');
        expect(old).not.toContain('id="rankings-disagreements"');
        expect(old).toContain('data-flag="cfb-poll-ratings"');
    });

    test("the market's column: its rank beside each team, and none before there are lines to read", async () => {
        const html = await render(LATE), at = compareWeeks(polls[2025], gop[2025], 'ap').find((w) => w.week === 9)!;
        expect(feed.reads.filter((r) => r.startsWith('matchup_line')).toSorted()).toEqual(['matchup_line 2024', 'matchup_line 2025']);
        const order = Object.entries(FX.market[2025][at.through]).sort(([, a], [, b]) => b - a).map(([id]) => id);
        const teams = [...table(html, 'rankings-gop').matchAll(/data-team="(\d+)"/g)].map((m) => m[1]);
        expect(teams.length).toBeGreaterThan(20);
        for (const id of teams) expect(row(html, 'rankings-gop', id).endsWith(` ${order.indexOf(id) + 1}`), id).toBe(true);
        expect(html).toContain('id="rankings-market"');
        expect(html).not.toContain('id="rankings-no-market"');
        feed.reads.length = 0;
        const old = await render(NINE);
        expect(MARKET_FIRST_SEASON).toBe(2016);
        expect(feed.reads.some((r) => r.startsWith('matchup_line'))).toBe(false);
        // seasons before the column say why; a season it covers says its spreads are missing (below)
        expect(old).toMatch(/id="rankings-no-market">The Market column starts in 2016, /);
        expect(old).not.toContain('id="rankings-market"');
    });

    test('flag off: the same page and the same reads as before', async () => {
        const html = await render(NINE, OFF);
        expect(feed.reads.toSorted()).toEqual(['poll_analytics', 'ratings_weekly']);
        expect(head(html, 'rankings-gop')).toBe('AP Team GoP Diff Coaches');
        expect(html).toContain('<div class="col-lg-8 col-12">');
        expect(html).not.toContain('data-flag="cfb-poll-ratings"');
        for (const s of ['rankings-disagreements', 'rankings-no-', 'rankings-preseason', '>FPI<', '>Move<', '>Market<', 'rankings-market']) expect(html).not.toContain(s);
        feed.reads.length = 0;
        await render(LATE, OFF);
        expect(feed.reads.toSorted()).toEqual(['poll_analytics', 'ratings_weekly']);
        for (const view of ['movement', 'volatility', 'poll']) { feed.reads.length = 0; await render(`/rankings?view=${view}&season=2014`); expect(feed.reads, view).not.toContain('fpi_weekly'); }
    });

    test("a failed FPI or line read costs that column, not the page, and is not held", async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => {});
        const fine = await prepare(NINE);
        expect(fine.held).toEqual([RANKINGS_CACHE]);
        feed.fail.add('fpi_weekly');
        const down = await prepare(NINE);
        expect(down.status).toBe(200);
        expect(down.held).not.toContain(RANKINGS_CACHE);
        expect(head(await render(NINE), 'rankings-gop')).toBe('AP Move Team GoP Diff Coaches Pre');
        feed.fail.clear();
        expect((await prepare(LATE)).held).toEqual([RANKINGS_CACHE]);
        feed.fail.add('matchup_line');
        const lineless = await prepare(LATE);
        expect(lineless.status).toBe(200);
        expect(lineless.held).not.toContain(RANKINGS_CACHE);
        const html = await render(LATE);
        expect(head(html, 'rankings-gop')).toBe('AP Move Team GoP Diff Coaches FPI');
        expect(html).toMatch(/id="rankings-no-market">Closing point spreads are not available for the Week \d+ ratings/);
        feed.fail.clear();
        // nor is an empty answer, a table being loaded
        for (const y of [2024, 2025]) {
            feed.empty.add(`matchup_line ${y}`);
            expect((await prepare(LATE)).held, `${y}`).not.toContain(RANKINGS_CACHE);
            feed.empty.clear();
        }
        error.mockRestore();
    });

    test('a reader without Plus gets the first rows and no disagreements', async () => {
        const html = await render(NINE, { preview: true, plusTeaser: true, flagOverrides: { 'gop-plus': true, 'plus-teasers': true } });
        const shown = [...table(html, 'rankings-gop').matchAll(/data-team="(\d+)"/g)].map((m) => m[1]);
        expect(shown.length).toBeGreaterThan(0);
        expect(shown.length).toBeLessThanOrEqual(12);
        expect(html).toContain('data-flag="cfb-poll-ratings"');
        expect(table(html, 'rankings-gop')).toContain('>Move<');
        for (const s of ['rankings-disagreements', 'rankings-higher', 'rankings-lower']) expect(html).not.toContain(s);
        const beyond = Object.keys(FX.oracle['2014 ap 9'].rows).filter((id) => !shown.includes(id));
        for (const id of beyond) expect(html, id).not.toContain(`/team/${id}"`);
    });
});
