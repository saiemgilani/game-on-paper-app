import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { existsSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, test } from 'vitest';
import { flaggedTeamCategories } from '../src/routes/leaderboards';
import benchmarks from '../src/static/glossary-benchmarks.json';
import { METRIC_YEAR } from '../src/utils/constants';
import { TERM_FILES, TERM_ROUTES, termBenchmarks } from '../src/utils/glossaryLongText';
import { glossaryTerm, relatedTerms } from '../src/utils/glossaryTerms';
import { teamCategoriesFor } from '../src/utils/league';
import { withoutRoot } from './helpers/astroRoot';
import { renderLocals } from './helpers/renderLocals';
import { loadGzJson } from './helpers/tables';

// The long text of a glossary term's page (ACC-2026-0120, behind 'glossary-term-pages'): static/glossary-terms/<slug>.md
const PHASE_1 = ['adjusted-epa-play', 'epa-per-play-epa-play', 'expected-points-added-epa', 'explosive-play-explosiveness', 'fourth-down-recommendations',
    'garbage-time', 'havoc-rate', 'net-epa-per-play', 'successful-play-success-rate', 'win-probability-wp'];
const files = [...TERM_FILES];
const linksIn = (text: string) => [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);

test('the ten phase 1 terms have a file', () => { expect([...TERM_FILES.keys()].sort()).toEqual(PHASE_1); });

describe.each(files)('%s.md', (name, file) => {
    const { slug, related, usedIn, exampleGameId } = file.frontmatter;
    const text = file.rawContent();

    test('its front matter names real terms, pages and a committed game', () => {
        expect(slug).toBe(name);
        expect(glossaryTerm(slug), 'a listed term').toBeDefined();
        expect(related.length).toBeGreaterThan(0);
        expect(new Set(related).size).toBe(related.length);
        expect(related).not.toContain(slug);
        expect(related.filter((s) => !glossaryTerm(s))).toEqual([]);
        expect(usedIn.filter((r) => !Object.hasOwn(TERM_ROUTES, r))).toEqual([]);
        expect(exampleGameId).toMatch(/^\d+$/);
        expect(existsSync(new URL(`./fixtures/game-${exampleGameId}.json.gz`, import.meta.url))).toBe(true);
    });

    test('every link goes to a listed term or to the example game, which it names', () => {
        const links = linksIn(text);
        expect(links).toContain(`/game/${exampleGameId}`);
        for (const l of links) expect(l === `/game/${exampleGameId}` || (l !== `/glossary/${slug}` && !!glossaryTerm(l.replace('/glossary/', ''))), l).toBe(true);
    });

    test('is 400 to 700 words with no h1, no HTML and no dashes for punctuation', () => {
        const words = text.replace(/\]\([^)]+\)/g, ']').split(/\s+/).filter((w) => /[a-z0-9]/i.test(w));
        expect(words.length).toBeGreaterThanOrEqual(400);
        expect(words.length).toBeLessThanOrEqual(700);
        expect(text).not.toMatch(/^# |<[a-z]|[\u2013\u2014]|\w--|\S --? \S/m);
        // the benchmark table has this heading
        expect(text).not.toContain('## How to Read It');
    });
});

test('the pages a term may name exist on both leagues\' sites', () => {
    for (const route of Object.keys(TERM_ROUTES)) {
        const category = route.match(/\/teams\/(.+)$/)?.[1];
        const page = category ? '/year/[year]/teams/[category]' : route;
        for (const [lg, dir] of [['cfb', ''], ['nfl', '/nfl']] as const) {
            expect(existsSync(new URL(`../src/pages${dir}${page}.astro`, import.meta.url)), dir + page).toBe(true);
            if (category) expect([...teamCategoriesFor(lg), ...flaggedTeamCategories(lg, renderLocals({}))], `${lg} ${category}`).toContain(category);
        }
    }
});

// Every number the ten pages quote from Wisconsin at Alabama, recounted from the committed game.
describe('the example game', () => {
    const game = loadGzJson('game-401752696.json.gz');
    const play = (n: number) => game.plays.find((p: any) => p.game_play_number === n);
    const said = (slug: string) => TERM_FILES.get(slug)!.rawContent().replace(/\*\*/g, '');
    const has = (slug: string, ...parts: string[]) => { for (const s of parts) expect(said(slug), `${slug}: ${s}`).toContain(s); };
    const f = (v: number, d = 2) => v.toFixed(d);
    const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
    const ALA = 333, WIS = 275;
    const LIMIT: Record<number, number> = { 1: 43, 2: 37, 3: 27 };
    const snaps = game.plays.filter((p: any) => p.scrimmage_play && (p.pass || p.rush));
    const garbage = (p: any) => Math.abs(p.pos_score_diff_start) > (LIMIT[p.period] ?? 21);
    const of = (team: number, when: (p: any) => boolean = () => true) => {
        const plays = snaps.filter((p: any) => p.pos_team === team && when(p));
        const count = (key: string) => plays.filter((p: any) => p[key]).length;
        const epa = plays.reduce((s: number, p: any) => s + p.EPA, 0);
        return { n: plays.length, epa, per: epa / plays.length, good: count('EPA_success'), big: count('EPA_explosive'), havoc: count('havoc') };
    };
    const ala = of(ALA), wis = of(WIS);

    test('EPA: the values before and after three plays', () => {
        const [first, pick, bomb] = [2, 14, 64].map(play);
        has('expected-points-added-epa', `worth ${f(first.EP_start)} expected points`, `worth ${f(first.EP_end)}.`, `added ${f(first.EPA)} EPA`,
            `worth ${f(pick.EP_start)}.`, `worth ${f(-pick.EP_end)} to Alabama`, `about ${f(-pick.EPA, 1)} EPA`, `from ${f(bomb.EP_start)} expected points to ${bomb.EP_end}`, `${f(bomb.EPA)} EPA`);
    });

    test('EPA per play and net EPA per play: each offense, and the split', () => {
        const pass = of(ALA, (p) => p.pass), rush = of(ALA, (p) => p.rush);
        has('epa-per-play-epa-play', `${ala.n} plays, ${f(ala.epa)} EPA, ${f(ala.per)} per play`, `${wis.n} plays, ${f(wis.epa)} EPA, ${f(wis.per)} per play`,
            `Its ${pass.n} pass plays averaged ${f(pass.per)}. Its ${rush.n} runs averaged ${f(rush.per)}`, `worth ${f(play(66).EPA)} EPA`);
        has('net-epa-per-play', `averaged ${f(ala.per)} EPA per play`, `allowed ${f(wis.per)}`, `is ${f(ala.per - wis.per)}. That`);
    });

    test('success rate: the counts and the three plays', () => {
        const pass = of(ALA, (p) => p.pass), rush = of(ALA, (p) => p.rush);
        has('successful-play-success-rate', `${ala.good} of Alabama's ${ala.n} plays were successful, or ${pct(ala.good / ala.n)}`, `${pass.good} of ${pass.n} pass plays (${pct(pass.good / pass.n)})`,
            `${rush.good} of ${rush.n} runs (${pct(rush.good / rush.n)})`, `${wis.good} of ${wis.n} plays, or ${pct(wis.good / wis.n)}`,
            `3rd & 9. The play was worth ${f(play(12).EPA)} EPA`, `got the first down. The play was worth ${f(play(3).EPA)} EPA`, `4th & 1. The play was worth ${f(play(106).EPA)} EPA`);
    });

    test('explosive plays: the counts, the five plays and what the rest added up to', () => {
        const worth = [64, 25, 82, 55].map(play);
        for (const p of worth) has('explosive-play-explosiveness', `was worth ${f(p.EPA)} EPA. ${p.EPA_explosive ? 'Explosive' : 'Not explosive'}.`);
        expect(play(42).EPA_explosive).toBe(false);
        const rest = of(ALA, (p) => !p.EPA_explosive);
        has('explosive-play-explosiveness', `worth ${f(play(42).EPA)} EPA`, `Alabama had ${ala.big} explosive plays in ${ala.n} snaps, a rate of ${pct(ala.big / ala.n)}`,
            `Wisconsin had ${wis.big} in ${wis.n}, or ${pct(wis.big / wis.n)}`, `other ${rest.n} plays added up to ${f(rest.epa)} EPA`, `worth ${f(ala.epa)}`);
    });

    test('havoc: the counts and what the plays cost', () => {
        const [hit, rest] = [of(WIS, (p) => p.havoc), of(WIS, (p) => !p.havoc)];
        const sacks = snaps.filter((p: any) => p.pos_team === WIS && p.havoc && !p.int).map((p: any) => -p.EPA);
        expect(sacks).toHaveLength(4);
        has('havoc-rate', `on ${hit.n} of Wisconsin's ${wis.n} plays, a rate of ${pct(hit.n / wis.n)}`, `between ${f(Math.min(...sacks))} and ${f(Math.max(...sacks))} EPA`.replace(' EPA', ' [EPA]'),
            `They cost ${f(-play(14).EPA)} and ${f(-play(87).EPA)}`, `cost Wisconsin ${f(-hit.epa)} EPA. Its other ${rest.n} plays added ${f(rest.epa)}`, `on ${ala.havoc} of Alabama's ${ala.n} plays, or ${pct(ala.havoc / ala.n)}`);
    });

    test('win probability: the start, two interceptions and the return', () => {
        const wp = (n: number, side: 'before' | 'after') => pct(play(n).winProbability[side]);
        has('win-probability-wp', `gave Alabama ${pct(1 - play(1).winProbability.before)}`, `cost ${f(-play(14).EPA)} EPA`, `from ${wp(14, 'before')} to ${wp(14, 'after')}`, `more EPA, ${f(-play(87).EPA)}`,
            `from ${wp(87, 'before')} to ${wp(87, 'after')}`, `worth ${f(play(66).EPA)}`, `from ${wp(66, 'before')} to ${wp(66, 'after')}`, `favored by ${play(14).start.posTeamSpread * -1} points`);
        const biggest = [...game.plays].sort((a: any, b: any) => Math.abs(b.EPA) - Math.abs(a.EPA))[0];
        expect(biggest.game_play_number).toBe(66);
    });

    test('garbage time and adjusted EPA: each offense without it', () => {
        const [a, w] = [of(ALA, (p) => !garbage(p)), of(WIS, (p) => !garbage(p))];
        has('garbage-time', `${ala.n} plays at ${f(ala.per)} EPA per play. Without garbage time, ${a.n} plays at ${f(a.per)}`, `${wis.n} plays at ${f(wis.per)} EPA per play. Without garbage time, ${w.n} plays at ${f(w.per)}`,
            `only ${w.good} of its ${w.n} plays`);
        has('adjusted-epa-play', `ran ${ala.n} plays and averaged ${f(ala.per)} EPA`, `${a.n} of those plays are left, and they averaged ${f(a.per)}`);
        // it starts at 35-7 and lasts to the end
        const first = snaps.findIndex(garbage);
        expect(snaps.slice(first).every(garbage)).toBe(true);
        expect([snaps[first].period, snaps[first].pos_score_diff_start]).toEqual([3, -28]);
    });

    test('fourth downs: both of Alabama\'s choices', () => {
        const [two, one] = [play(13), play(25)];
        for (const p of [two, one]) { expect(p.fourth_down_recommendation).toBe('go'); expect(p.go_boost).toBeLessThan(1); }
        has('fourth-down-recommendations', `Go: ${pct(two.go_wp)}`, `Punt: ${pct(two.punt_wp)}`, `Field goal: ${pct(two.fg_wp)}`, `convert was ${pct(two.first_down_prob)}`,
            `Alabama at ${pct(two.wp_succeed)}, and a failure at ${pct(two.wp_fail)}`, `Go: ${pct(one.go_wp)}`, `Field goal: ${pct(one.fg_wp)}`, `at ${pct(one.fg_make_prob)}`, `convert was ${pct(one.first_down_prob)}`);
    });
});

test('the benchmark file is a bottom, middle and top line per number, bad to good', () => {
    expect(benchmarks.percentiles).toEqual([10, 50, 90]);
    expect(benchmarks.season).toBeLessThanOrEqual(METRIC_YEAR);
    expect([benchmarks.leagues.cfb.teams >= 130, benchmarks.leagues.nfl.teams]).toEqual([true, 32]);
    expect(Object.keys(benchmarks.leagues.nfl.metrics)).toEqual(Object.keys(benchmarks.leagues.cfb.metrics));
    // lower is better for what a defense allows, and for the havoc an offense allows
    const low = /^(?!havoc).*_def|^havoc_off$/;
    for (const lg of Object.values(benchmarks.leagues)) {
        expect(lg.source.file).toMatch(/team_summaries_\d{4}\.parquet$/);
        for (const [metric, cuts] of Object.entries(lg.metrics)) {
            const up = low.test(metric) ? [...cuts].reverse() : cuts;
            expect(up, metric).toEqual([...up].sort((a, b) => a - b));
            expect(new Set(cuts).size, metric).toBe(3);
        }
    }
});

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function page(lg: 'cfb' | 'nfl', slug: string, search = '') {
    const { default: Page } = lg === 'cfb' ? await import('../src/pages/glossary/[slug].astro') : await import('../src/pages/nfl/glossary/[slug].astro');
    const html = await container.renderToString(Page, {
        params: { slug }, request: new Request(`https://gameonpaper.com${lg === 'cfb' ? '' : '/nfl'}/glossary/${slug}${search}`), locals: renderLocals({ preview: true }),
    });
    return new JSDOM(html).window.document;
}
const titles = (doc: Document) => [...doc.querySelectorAll('[data-flag=glossary-term-pages] h2')].map((h) => h.textContent);

describe('the page', () => {
    test.each(files.map(([slug]) => slug))('%s: the table where the term has one, the text, then its links', async (slug) => {
        const doc = await page('cfb', slug);
        const box = doc.querySelector('[data-flag=glossary-term-pages]')!;
        expect(withoutRoot(box.outerHTML)).not.toMatch(/NaN|undefined|null|\[object/);
        const hasTable = !['win-probability-wp', 'garbage-time', 'fourth-down-recommendations'].includes(slug);
        expect(termBenchmarks(slug) !== null).toBe(hasTable);
        expect(!!box.querySelector('#term-benchmarks')).toBe(hasTable);
        const h2 = titles(doc);
        expect(h2[0]).toBe(hasTable ? 'How to Read It' : 'How We Calculate It');
        expect(h2).toEqual(expect.arrayContaining(['How We Calculate It', 'An Example', 'What It Leaves Out', 'Also Used In', 'Related Terms']));
        expect(new Set(h2).size).toBe(h2.length);
        expect([...box.querySelectorAll('#term-text h2')].every((h) => h.className === 'fs-5')).toBe(true);
        expect([...box.querySelectorAll('#term-related a')].map((a) => a.getAttribute('href'))).toEqual(TERM_FILES.get(slug)!.frontmatter.related.map((s) => `/glossary/${s}`));
        const seen = [...box.querySelectorAll('ul:not(#term-text ul):not(#term-definition ul) a')].map((a) => a.getAttribute('href'));
        expect(new Set(seen).size, 'no page listed twice').toBe(seen.length);
    });

    test('the table prints the file\'s numbers for both leagues', async () => {
        const doc = await page('nfl', 'successful-play-success-rate');
        const cells = (tr: Element) => [...tr.children].map((c) => c.textContent);
        const p = (v: number[]) => v.map((x) => `${(x * 100).toFixed(1)}%`);
        const { cfb, nfl } = benchmarks.leagues;
        expect([...doc.querySelectorAll('#term-benchmarks tr')].map(cells)).toEqual([
            ['Success Rate', 'Bottom 10%', 'Median', 'Top 10%'],
            ['College (FBS)'], ['Offense', ...p(cfb.metrics.success_off)], ['Defense', ...p(cfb.metrics.success_def)],
            ['NFL'], ['Offense', ...p(nfl.metrics.success_off)], ['Defense', ...p(nfl.metrics.success_def)],
        ]);
        expect(doc.querySelector('#term-benchmarks + p')!.textContent).toContain(`${benchmarks.season} team seasons: ${cfb.teams} FBS teams and ${nfl.teams} NFL teams`);
    });

    test('its links stay under the reader\'s league header and keep an admin\'s view', async () => {
        const nfl = await page('nfl', 'garbage-time');
        const hrefs = [...nfl.querySelectorAll('#term-text a')].map((a) => a.getAttribute('href'));
        expect(hrefs).toContain('/nfl/glossary/adjusted-epa-play');
        expect(hrefs).toContain('/game/401752696');
        expect(nfl.querySelector(`a[href="/nfl/year/${METRIC_YEAR}/teams/differential"]`)).not.toBeNull();
        const admin = await page('cfb', 'garbage-time', '?flags=glossary-term-pages:on');
        for (const a of admin.querySelectorAll('#term-text a, #term-related a')) expect(new URL(a.getAttribute('href')!, 'https://gameonpaper.com').searchParams.get('flags')).toBe('glossary-term-pages:on');
    });

    test('a term without a file is the short page: no table, no text, its families as related terms', async () => {
        const doc = await page('cfb', 'expected-turnovers');
        expect(TERM_FILES.has('expected-turnovers')).toBe(false);
        expect(doc.querySelector('#term-benchmarks, #term-text')).toBeNull();
        expect(titles(doc)).toEqual(['Related Terms']);
        expect(doc.querySelectorAll('#term-related a')).toHaveLength(relatedTerms(glossaryTerm('expected-turnovers')!).length);
    });
});
