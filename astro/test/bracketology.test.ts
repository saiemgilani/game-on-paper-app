// BB-G22: /mbb/bracketology and /wbb/bracketology. The pure steps (the snapshot pick, the bubble, the bracket layout)
// on the 2025-26 men's final snapshot as the Data API served it, and the page's template on the same rows.
import './helpers/basketballPreview';
import { SELECT_NAV } from '../src/utils/adminView';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test } from 'vitest';
import BracketologyRoute from '../src/components/routes/BracketologyRoute.astro';
import Header from '../src/components/Header.astro';
import type { BracketologyParams } from '../src/routes/basketball/bracketology';
import type { CollegeSnapshot } from '../src/resources/bracketology';
import { bubbleGroups, collegeSeasonOf, openingName, pickSnapshot, projectedField, type Snapshot } from '../src/utils/bracketology';
import { BBALL_PLUS_FLAGS, FLAGS } from '../src/utils/features';
import { BBALL_PLUS_PARTS, bballPlusParts, PLUS_TEASER_ROWS } from '../src/utils/plus';
import { pct } from '../src/utils/playoff';
import { withoutRoot } from './helpers/astroRoot';

const fixture = (season = 2026): CollegeSnapshot & { snapshot: Snapshot } =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/bracketology-mbb-${season}.json.gz`, import.meta.url))).toString());

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });

describe('collegeSeasonOf', () => {
    test('August on is next season (END year)', () => {
        expect(collegeSeasonOf(new Date('2026-07-31T12:00:00Z'))).toBe(2026);
        expect(collegeSeasonOf(new Date('2026-08-01T00:00:00Z'))).toBe(2027);
        expect(collegeSeasonOf(new Date('2026-11-03T00:00:00Z'))).toBe(2027);
        expect(collegeSeasonOf(new Date('2027-04-06T00:00:00Z'))).toBe(2027);
    });
});

describe('pickSnapshot', () => {
    const days: Record<number, string> = { 2025: '2025-04-08', 2026: '2026-04-07' };
    const reader = (have: Record<number, string>) => {
        const calls: (number | undefined)[] = [];
        const latest = async (season?: number) => {
            calls.push(season);
            const s = season ?? Math.max(...Object.keys(have).map(Number));
            return have[s] ? { season: s, as_of_date: have[s] } : null;
        };
        return { calls, latest };
    };
    test("the current season's latest day when it has one", async () => {
        const r = reader({ ...days, 2027: '2026-11-03' });
        expect(await pickSnapshot(null, 2027, r.latest)).toEqual({ snapshot: { season: 2027, as_of_date: '2026-11-03' }, season: 2027, fallback: false });
        expect(r.calls).toEqual([2027]);
    });
    test('an empty current season falls back to the latest season with data, flagged', async () => {
        const r = reader(days);
        expect(await pickSnapshot(null, 2027, r.latest)).toEqual({ snapshot: { season: 2026, as_of_date: '2026-04-07' }, season: 2026, fallback: true });
        expect(r.calls).toEqual([2027, undefined]);
    });
    test('?season= for the current season behaves as the default', async () => {
        expect((await pickSnapshot(2027, 2027, reader(days).latest)).fallback).toBe(true);
    });
    test('an explicit past season reads that season and never falls back', async () => {
        expect(await pickSnapshot(2025, 2027, reader(days).latest)).toEqual({ snapshot: { season: 2025, as_of_date: '2025-04-08' }, season: 2025, fallback: false });
        expect(await pickSnapshot(2005, 2027, reader(days).latest)).toEqual({ snapshot: null, season: 2005, fallback: false });
    });
    test('no snapshot anywhere: the current season, empty', async () => {
        expect(await pickSnapshot(null, 2027, reader({}).latest)).toEqual({ snapshot: null, season: 2027, fallback: false });
    });
});

describe('bubbleGroups', () => {
    test("the producer's four labels in bubble order, best at-large rank first", () => {
        const groups = bubbleGroups(fixture().bracket);
        expect(groups.map((g) => g.key)).toEqual(['last_four_byes', 'last_four_in', 'first_four_out', 'next_four_out']);
        for (const g of groups) {
            expect(g.rows).toHaveLength(4);
            const ranks = g.rows.map((r) => r.at_large_rank!);
            expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
        }
        // in and out meet at the field's last at-large slot
        expect(groups[1].rows.every((r) => r.bid)).toBe(true);
        expect(groups[2].rows.some((r) => r.bid)).toBe(false);
    });
    test('an empty label is left out, and an unlabelled team is in no group', () => {
        const rows = [
            { bubble: 'first_four_out', at_large_rank: 70 }, { bubble: 'first_four_out', at_large_rank: 69 }, { bubble: null, at_large_rank: 1 },
        ];
        expect(bubbleGroups(rows)).toEqual([{ key: 'first_four_out', label: 'First four out', rows: [rows[1], rows[0]] }]);
        expect(bubbleGroups([])).toEqual([]);
    });
});

describe('projectedField', () => {
    const rows = fixture().bracket;
    const field = projectedField(rows)!;
    test('every bid team appears once: the First Four pairs and 4 regions x 8 games', () => {
        const ids = [
            ...field.opening.flat().map((r) => r.team_id),
            ...field.regions.flat(2).filter((u) => u.teams.length === 1).map((u) => u.teams[0].team_id),
        ];
        expect(ids).toHaveLength(68);
        expect(new Set(ids)).toEqual(new Set(rows.filter((r) => r.bid).map((r) => r.team_id)));
        expect(field.regions.flat(2).filter((u) => u.teams.length === 2)).toHaveLength(4);
    });
    test('the First Four: the last four in, then the four lowest auto-bids, each pair on one seed line', () => {
        const lastFourIn = rows.filter((r) => r.bubble === 'last_four_in').map((r) => r.team_id).sort();
        expect(field.opening.slice(0, 2).flat().map((r) => r.team_id).sort()).toEqual(lastFourIn);
        expect(field.opening.slice(2).flat().every((r) => r.auto_bid)).toBe(true);
        for (const [a, b] of field.opening) expect(a.projected_seed).toBe(b.projected_seed);
    });
    test('each region runs 1-16, 8-9, 5-12, 4-13, 6-11, 3-14, 7-10, 2-15, and the lines snake down the S-curve', () => {
        for (const games of field.regions) {
            expect(games.map(([a, b]) => [a.seed, b.seed])).toEqual([[1, 16], [8, 9], [5, 12], [4, 13], [6, 11], [3, 14], [7, 10], [2, 15]]);
        }
        const ones = field.regions.map((g) => g[0][0].teams[0].resume_score);
        const twos = field.regions.map((g) => g[7][0].teams[0].resume_score);
        expect(ones).toEqual([...ones].sort((a, b) => b - a)); // region 1 has the best 1-seed
        expect(twos).toEqual([...twos].sort((a, b) => a - b)); // and the worst 2-seed
    });
    test('76 teams (2027): twelve opening games, the lowest 12 at-large teams and the lowest 12 auto-bids, each against its neighbor', () => {
        const all = fixture(2027).bracket, bids = all.filter((r) => r.bid), wide = projectedField(all)!;
        expect(bids).toHaveLength(76);
        expect(wide.opening).toHaveLength(12);
        expect(openingName(12)).toBe('Opening Round');
        for (const [games, auto] of [[wide.opening.slice(0, 6), false], [wide.opening.slice(6), true]] as const) {
            const order = bids.filter((r) => r.auto_bid === auto).sort((a, b) => b.resume_score - a.resume_score).slice(-12);
            expect(games.flat()).toEqual(order);
            for (const [a, b] of games) expect(a.projected_seed).toBe(b.projected_seed);
        }
        const single = wide.regions.flat(2).filter((u) => u.teams.length === 1).map((u) => u.teams[0].team_id);
        const ids = [...wide.opening.flat().map((r) => r.team_id), ...single];
        expect([...ids].sort((a, b) => a - b)).toEqual(bids.map((r) => r.team_id).sort((a, b) => a - b));
        // four games fill the 16 line and two the 15 line
        const onLine = (s: number) => wide.regions.flat(2).filter((u) => u.seed === s && u.teams.length === 2).length;
        expect([onLine(16), onLine(15), onLine(14)]).toEqual([4, 2, 0]);
        // the last four byes skip the opening games; the last four in play in them
        const playing = new Set(wide.opening.flat().map((r) => r.bubble));
        expect([playing.has('last_four_byes'), playing.has('last_four_in')]).toEqual([false, true]);
    });
    test('null when the field does not fill sixteen lines of four', () => {
        expect(projectedField(rows.filter((r) => r.team_id !== rows.find((x) => x.bid)!.team_id))).toBeNull();
        expect(projectedField([])).toBeNull();
    });
});

const params = (over: Partial<BracketologyParams> = {}): BracketologyParams => {
    const f = fixture();
    return {
        league: 'mbb', seasons: [2025, 2026, 2027], current: 2027, view: 'bracket', conference: null,
        pick: { snapshot: f.snapshot, season: 2026, fallback: true },
        data: { sims: f.sims, bracket: f.bracket, resume: f.resume },
        ...over,
    };
};
const render = (p: BracketologyParams) =>
    container.renderToString(BracketologyRoute, { props: { data: p }, locals: { league: 'mbb', preview: true } as App.Locals });

describe('BracketologyRoute', () => {
    test("the bracket view: last season's labelled fallback, the field on the bracket component, the bubble, the seed table", async () => {
        const html = await render(params());
        // Nov 17 decisions (#394): the held snapshot is named for its season in the title, once
        expect(html).toContain("Men's College Basketball Bracketology, 2025-26 final projection");
        expect(html).toContain('Bracketology, 2025-26 final projection</h1>');
        expect(html).toMatch(/id="bracketology-fallback">The 2026-27 season has no projections yet\. This is the 2025-26 season's last snapshot, from April 7, 2026\./);
        // shown once on the page: the <h1> carries it, the notice does not repeat it
        expect(html.split('<body')[1].match(/final projection/g)).toHaveLength(1);
        // a held snapshot from before its season ended is "latest", not "final"
        const early = await render(params({ pick: { snapshot: { season: 2026, as_of_date: '2026-03-10' }, season: 2026, fallback: true } }));
        expect(early).toContain('Bracketology, 2025-26 latest projection</h1>');
        expect(early).not.toContain('final projection');
        const [graphic] = html.split('bracket-table');
        // The field's picture sources and the bracket's dark CSS must not request the same logo twice.
        const dark = [...html.matchAll(/srcset="([^"]+500-dark[^"]+)"/g)].map(m => m[1].replaceAll('&amp;', '&'));
        expect(dark.length).toBeGreaterThan(0);
        expect(dark.every(url => url.endsWith('&h=120&w=120'))).toBe(true);
        expect(dark.some(url => html.includes(`content: url('${url}')`))).toBe(true);
        const slots = graphic.match(/<img [^>]*class="team-logo-[^>]+>/g) ?? [];
        expect(slots.length).toBeGreaterThan(0);
        for (const img of slots) {
            expect(img).toContain('loading="lazy"');
            expect(img).toMatch(/src="(?:\/assets\/|https:\/\/a\.espncdn\.com\/combiner\/i\?img=.+?w=120&amp;h=120")/);
        }
        expect([...graphic.matchAll(/bracket-round-name[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['First Four', 'Region 1', 'Region 2', 'Region 3', 'Region 4']);
        expect(graphic.match(/table-bordered/g)).toHaveLength(4 + 32);
        expect(graphic).toContain('--bracket-rounds: 5');
        expect(graphic).not.toContain('Champion');
        for (const label of ['Last four byes', 'Last four in', 'First four out', 'Next four out', 'Seed distribution']) expect(html).toContain(label);
        expect(html).toContain('href="/mbb/team/');
        expect(html).not.toMatch(/hulk-bg-level-[0-3]/); // probabilities are green only
    });
    test('a 2027 day: the Opening Round column and its twelve games, and no First Four on the page', async () => {
        const f = fixture(2027);
        const html = await render(params({ pick: { snapshot: f.snapshot, season: 2027, fallback: false }, data: { sims: f.sims, bracket: f.bracket, resume: f.resume } }));
        const [graphic] = html.split('bracket-table');
        expect([...graphic.matchAll(/bracket-round-name[^>]*>([^<]+)</g)].map((m) => m[1])).toEqual(['Opening Round', 'Region 1', 'Region 2', 'Region 3', 'Region 4']);
        expect(graphic.match(/table-bordered/g)).toHaveLength(12 + 32);
        expect(withoutRoot(html)).not.toContain('First Four');
    });
    test('compressed blank cells preserve every team’s 16 seed positions', async () => {
        const data = fixture();
        const html = await render(params({ data }));
        const body = html.split('Seed distribution</h2>')[1].split('<tbody>')[1].split('</tbody>')[0];
        const rows = [...body.matchAll(/<tr>(.*?)<\/tr>/gs)];
        expect(rows).toHaveLength(data.sims.filter(r => (r.bid_prob ?? 0) > 0.05).length);
        expect(body).toContain('colspan=');
        for (const [, row] of rows) {
            const id = Number(row.match(/team-logo-(\d+)/)?.[1]);
            const sim = data.sims.find(r => r.team_id === id)!;
            const cells = [...row.matchAll(/<td([^>]*)>(.*?)<\/td>/gs)].slice(3);
            const actual = cells.flatMap(([, attrs, value]) => {
                const span = Number(attrs.match(/colspan="(\d+)"/)?.[1] ?? 1);
                if (span > 1) expect(value).toBe('');
                return Array(span).fill(value.replaceAll('&lt;', '<').replaceAll('&gt;', '>'));
            });
            expect(actual, String(id)).toEqual(Array.from({ length: 16 }, (_, i) => {
                const p = sim[`seed_${i + 1}_prob`] ?? 0;
                return p > 0 ? pct(p) : '';
            }));
        }
    });
    test('the standings view: one table per conference, the conference select, the projections', async () => {
        const html = await render(params({ view: 'standings', pick: { snapshot: fixture().snapshot, season: 2026, fallback: false } }));
        expect(html).toContain('As of April 7, 2026: games before that day count. 10,000 simulated seasons.');
        expect(html).toContain('All conferences');
        expect(html).toContain('Reg. Season Title');
        expect(html).toContain('<option value="/mbb/bracketology?season=2026&amp;view=standings&amp;conference=');
        expect(html).not.toContain('bracket-round-name');
        // every select stays on the /preview surface when the page is on it (Copilot on #394)
        const handlers = [...html.matchAll(/<select id="bracketology-[a-z]+"[^>]*onchange="([^"]+)"/g)].map((m) => m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
        expect(handlers).toHaveLength(3);
        for (const h of handlers) expect(h).toBe(SELECT_NAV);
    });
    test('the team sheets: NET order, percentile shading on the green-to-purple ramp, one number per cell', async () => {
        const html = await render(params({ view: 'resume' }));
        expect(html).toContain('Est. NET');
        expect(html).toMatch(/hulk-bg-level-9/);
        const firstRow = html.split('<tbody>')[1].split('</tr>')[0];
        const cells = [...firstRow.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
        expect(cells.slice(3, 7).every((c) => /^[+-]?\d+(\.\d)?$|^—$/.test(c))).toBe(true);
    });
    test("the current season's label links last season's final snapshot", async () => {
        const html = await render(params({ pick: { snapshot: { season: 2027, as_of_date: '2026-11-03' }, season: 2027, fallback: false } }));
        expect(html).toContain('As of November 3, 2026: games before that day count. 10,000 simulated seasons. Last season: <a href="/mbb/bracketology?season=2026">2025-26\'s final snapshot</a>.');
    });
    test("an old season's nulls (2004-05: 35 teams with no conference name and no title chance) render as dashes", async () => {
        // the shape of /v1/mbb/season_sims?season=2005: conference null, reg_season_title_prob null (a 500 before this)
        const f = fixture();
        const sims = f.sims.map((r, i) => (i < 3 ? { ...r, conference: null, reg_season_title_prob: null, proj_conf_win_pct_rank: null } : r));
        const html = await render(params({ view: 'standings', data: { ...f, sims } }));
        expect(html).toContain('>Other</option>');
        expect(withoutRoot(html)).not.toContain('NaN');
        expect(html).toMatch(/<td class="text-center numeral">—<\/td>/);
    });
    test('no snapshot: the empty state names the season, with no tables', async () => {
        const html = await render(params({ pick: { snapshot: null, season: 2005, fallback: false }, data: null }));
        expect(html).toContain('There are no projections for 2004-05.');
        expect(html).not.toContain('<table');
    });
});

describe("the 'bball-bracketology' flag", () => {
    test('ships as preview', () => {
        expect(FLAGS['bball-bracketology']).toBe('preview');
    });
    test('the college Header lists Bracketology under Tools, only with the flag (Nov 17 decisions, #394)', async () => {
        for (const league of ['mbb', 'wbb'] as const) {
            const on = await container.renderToString(Header, { locals: { league, preview: true } as App.Locals });
            const tools = on.split('Tools')[1];
            expect(tools).toContain(`<li><a href="/${league}/bracketology" class="dropdown-item">Bracketology</a></li>`);
            expect(on).not.toContain(`<a href="/${league}/bracketology" class="nav-link`);
            const off = await container.renderToString(Header, { locals: { league, preview: true, flagOverrides: { 'bball-bracketology': false } } as any });
            expect(off).not.toContain(`/${league}/bracketology"`);
        }
        const nba = await container.renderToString(Header, { locals: { league: 'nba', preview: true } as App.Locals });
        expect(nba).not.toContain(`bracketology"`);
    });
});

describe("the 'bball-bracketology-odds' flag", () => {
    // made-up round odds on the 2026 fixture (the producer's shape): a team's title chance falls with its seed, Sweet 16 = 4x title here
    const withOdds = () => {
        const f = fixture();
        const sims = f.sims.map((r) => {
            const t = r.seed_mean == null ? 0 : (r.bid_prob ?? 0) * 0.2 / r.seed_mean ** 2;
            return { ...r, reach_s16_prob: Math.min(1, 4 * t), reach_e8_prob: 2.5 * t, reach_f4_prob: 1.6 * t, reach_final_prob: 1.2 * t, champion_prob: t };
        });
        return { ...f, sims };
    };
    const odds = (html: string) => html.split('id="bracketology-odds"')[1]?.split('</section>')[0];
    test('ships as preview', () => {
        expect(FLAGS['bball-bracketology-odds']).toBe('preview');
    });
    test('the bracket view lists every team with a Sweet 16 chance, by title chance, Bid then five rounds', async () => {
        const data = withOdds();
        const section = odds(await render(params({ data })));
        expect(section).toBeDefined();
        const heads = [...section.matchAll(/<th(\s[^>]*)?>(.*?)<\/th>/g)];
        const label = (cls: string) => heads.map(([, , h]) => h.match(new RegExp(`<span class="${cls}"[^>]*>([^<]+)</span>`))?.[1] ?? h);
        // desktop keeps the full round names; phones (below md) get short ones, so the Title column fits 375px
        expect(label('d-none d-md-inline')).toEqual(['Team', 'Bid', 'Sweet 16', 'Elite 8', 'Final Four', 'Final', 'Title']);
        expect(label('d-md-none')).toEqual(['Team', 'Bid', 'S16', 'E8', 'F4', 'Final', 'Title']);
        // screen readers hear the full name at every width
        expect(heads.slice(2, 5).map(([, , h]) => h.match(/<span class="visually-hidden d-md-none">([^<]+)<\/span>/)?.[1])).toEqual(['Sweet 16', 'Elite 8', 'Final Four']);
        expect(heads.slice(2, 5).every(([, , h]) => /<span class="d-md-none" aria-hidden="true">/.test(h))).toBe(true);
        // and the desktop name stays in the accessibility tree (no aria-hidden on it)
        expect(heads.slice(2, 5).map(([, , h]) => h.match(/<span class="d-none d-md-inline"([^>]*)>/)?.[1])).toEqual(['', '', '']);
        // only rows that print as at least 1% at the Sweet 16
        const shown = data.sims.filter((r) => r.reach_s16_prob >= 0.005).sort((a, b) => b.champion_prob - a.champion_prob);
        expect(shown.length).toBeLessThan(data.sims.filter((r) => r.reach_s16_prob > 0).length);
        expect(section.match(/<img [^>]*loading="lazy"/g)).toHaveLength(shown.length);
        const ids = [...section.matchAll(/team-logo-(\d+)/g)].map((m) => Number(m[1]));
        expect(ids).toEqual(shown.map((r) => r.team_id));
        const first = [...section.split('<tbody>')[1].split('</tr>')[0].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
        expect(first.at(-1)).toBe(`${Math.round(shown[0].champion_prob * 100)}%`);
        // the other views do not carry it
        expect(odds(await render(params({ data, view: 'standings' })))).toBeUndefined();
    });
    test('a tie on the title chance falls to the Final, then the earlier rounds', async () => {
        const data = withOdds();
        const [x, y] = [...data.sims].sort((a, b) => b.champion_prob - a.champion_prob).slice(0, 2);
        const sims = data.sims.map((r) => (r === y ? { ...r, champion_prob: x.champion_prob, reach_final_prob: x.reach_final_prob + 0.01 } : r));
        const ids = [...odds(await render(params({ data: { ...data, sims } }))).matchAll(/team-logo-(\d+)/g)].map((m) => Number(m[1]));
        expect(ids.slice(0, 2)).toEqual([y.team_id, x.team_id]);
    });
    test('no section while the producer leaves the rounds null (before the columns, from the First Four on) or with the flag off', async () => {
        expect(odds(await render(params()))).toBeUndefined();
        const off = await container.renderToString(BracketologyRoute, {
            props: { data: params({ data: withOdds() }) },
            locals: { league: 'mbb', preview: true, flagOverrides: { 'bball-bracketology-odds': false } } as any,
        });
        expect(odds(off)).toBeUndefined();
        expect(off).toContain('Seed distribution');
    });
    // Plus (owner 2026-12-12, "Bracket free, odds Plus"): the odds are a BBALL_PLUS_FLAGS section
    describe('behind Plus', () => {
        const as = (locals: Record<string, unknown>, data = withOdds()) => container.renderToString(BracketologyRoute, {
            props: { data: params({ data }) }, locals: { league: 'mbb', preview: true, ...locals } as any,
        });
        const launched = { flagOverrides: { 'gop-plus': true } };
        const rows = (html: string) => [...odds(html).split('<tbody>')[1].matchAll(/team-logo-(\d+)/g)].map((m) => Number(m[1]));
        test('is a Plus flag, named on the Plus card', () => {
            expect(BBALL_PLUS_FLAGS.has('bball-bracketology-odds')).toBe(true);
            expect(BBALL_PLUS_PARTS['tournament odds']).toEqual(['bball-bracketology-odds']);
            // named only with the college bracketology page live
            const named = (on: string[]) => bballPlusParts((f) => on.includes(f)).includes('tournament odds');
            expect(named(['mbb', 'bball-bracketology', 'bball-bracketology-odds'])).toBe(true);
            expect(named(['wbb', 'bball-bracketology', 'bball-bracketology-odds'])).toBe(true);
            expect(named(['nba', 'bball-bracketology', 'bball-bracketology-odds'])).toBe(false);
            expect(named(['mbb', 'bball-bracketology-odds'])).toBe(false);
        });
        test('once Plus launched, a reader without Plus gets the first rows and the Plus card; the bracket and bids stay free', async () => {
            const full = await as({});
            const html = await as(launched);
            const every = rows(full);
            expect(every.length).toBeGreaterThan(PLUS_TEASER_ROWS);
            expect(rows(html)).toEqual(every.slice(0, PLUS_TEASER_ROWS));
            expect(odds(html)).toContain('id="plus-teaser"');
            expect(odds(full)).not.toContain('id="plus-teaser"');
            // the free page above the odds is unchanged: projected field, bid chances, seed distribution (the Header
            // changes with the launch, so the comparison starts at the projected field)
            const strip = (h: string) => h.split('id="bracketology-odds"')[0].split('Projected field')[1];
            expect(strip(full)).toContain('Seed distribution');
            expect(strip(html)).toBe(strip(full));
            expect(html).toContain('Seed distribution');
        });
        test('a Plus reader gets every row once Plus launched', async () => {
            const full = await as({});
            const html = await as({ ...launched, plus: { email: 'reader@example.test', tier: 'plus' } });
            expect(rows(html)).toEqual(rows(full));
            expect(odds(html)).not.toContain('id="plus-teaser"');
        });
        test('a list no longer than the teaser is shown whole, with no card', async () => {
            const data = withOdds();
            const top = [...data.sims].sort((a, b) => b.champion_prob - a.champion_prob).slice(0, PLUS_TEASER_ROWS).map((r) => r.team_id);
            const keep = new Set(top);
            const sims = data.sims.map((r) => (keep.has(r.team_id) ? r : { ...r, reach_s16_prob: 0 }));
            const html = await as(launched, { ...data, sims });
            expect(rows(html)).toEqual(top);
            expect(odds(html)).not.toContain('id="plus-teaser"');
        });
        test('the public never sees the odds before the launch: the flag stays at preview, and a reader without the preview cookie gets no section', async () => {
            // never 'on' before Plus is: the gate is open until the launch
            expect(FLAGS['bball-bracketology-odds'] !== 'on' || FLAGS['gop-plus'] === 'on').toBe(true);
            expect(FLAGS['bball-bracketology-odds']).toBe('preview');
            expect(odds(await as({ preview: false, flagOverrides: { 'bball-bracketology': true } }))).toBeUndefined();
        });
    });
});
