import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { ASK_MAX, askSeasonFinder } from '../src/features/seasonFinder/ask';
import { parseSeasonFinder, seasonFinderSearch, type FinderKind, type FinderLeague } from '../src/features/seasonFinder/filters';
import { signedReadLink } from '../src/features/seasonFinder/readLink';
import { finderSetup } from '../src/features/seasonFinder/route';
import { keyedRequest } from '../src/utils/cacheKey';
import { withoutRoot } from './helpers/astroRoot';
import { api, requests } from './helpers/seasonFinderAnswers';

// The season finders' question box ('season-finder-ask', ACC-2026-0457): the rules on hand-answered questions
// (fixtures/season-ask-questions.tsv), the pages on a real recorded answer.
const h = vi.hoisted(() => ({ asked: [] as any[], as: null as any, key: 'k' as string | undefined, secret: 's' as string | undefined }));
vi.mock('astro:env/server', async (orig) => ({ ...(await orig<object>()), getSecret: (n: string) => (n === 'ANTHROPIC_API_KEY' ? h.key : n === 'PRO_COOKIE_SECRET' ? h.secret : undefined) }));
vi.mock('../src/resources/sdv', async (orig) => {
    const { answer } = await import('./helpers/seasonFinderAnswers');
    // `h.as`: a search with no recording of its own is logged, then answered with the recorded one's rows
    return { ...(await orig<object>()), requestSDVGraphQL: (document: string, variables: any, options: any) => { h.asked.push(structuredClone(variables)); return answer(document, h.as ? { ...variables, ...h.as } : variables, options); } };
});
beforeEach(() => { requests.length = 0; h.asked = []; h.as = null; h.key = 'k'; h.secret = 's'; api.down = false; });

type Page = [FinderKind, FinderLeague];
const options = (page: Page) => finderSetup(...page).options;
const canonical = (page: Page, query: string) => seasonFinderSearch(parseSeasonFinder(new URLSearchParams(query), options(page)), options(page));
const ask = (question: string, page: Page = ['player', 'cfb']) => {
    const r = askSeasonFinder(question, { kind: page[0], league: page[1] }, finderSetup);
    return { ...r, link: r.understood ? `${r.kind}/${r.league} ${seasonFinderSearch(r.filter, options([r.kind, r.league]))}` : 'none' };
};

const questions = readFileSync(new URL('./fixtures/season-ask-questions.tsv', import.meta.url)).toString().split(/\r?\n/).filter((l) => l && !l.startsWith('#')).map((l) => {
    const [set, rules, asked, question, page, query = '', unused = ''] = l.split('\t');
    return { set, rules, page: asked.split('/') as Page, question, want: page === 'none' ? 'none' : `${page} ${canonical(page.split('/') as Page, query)}`, unused };
});
const right = ({ page, question, want, unused }: (typeof questions)[number]) => {
    const { link, ignored } = ask(question, page);
    const shown = ignored.join(' … ');
    return link === want && (unused === '*' ? shown !== '' : unused ? shown.includes(unused) : shown === '');
};

describe('the rules', () => {
    test('the questions they are known to read, exactly; the rest are still marked short', () => {
        expect(questions.length).toBe(811);
        expect(questions.filter((q) => right(q) !== (q.rules === 'yes')).map((q) => `${q.question} -> ${ask(q.question, q.page).link}`)).toEqual([]);
        expect(questions.filter((q) => q.rules === 'yes').length).toBe(773);
    });

    test('a question they fall short on says which words were not used', () => {
        // the page prints the search it ran, which is all that shows these three: one of two "top 10" conditions kept, "by year" read as a
        // plain season list, and the right list sorted by EPA rather than its rank. Found by sets 8 and 10, whose rules are left as they were measured
        const printed = ['rushing yards leaders by year', 'top 10 offenses that also had a top 10 defense', 'teams with a top three defense by EPA'];
        for (const q of questions.filter((x) => x.rules === 'no' && !printed.includes(x.question))) expect(ask(q.question, q.page).ignored, q.question).not.toEqual([]);
    });

    test('a stat the finder does not have is never the nearest one it does', () => {
        for (const q of ['QBs over 9 yards per attempt', 'backs with 3 yards after contact', 'touchdown rate over 8', 'rushing yards per game over 100', 'interception rate under 1', '7 yards a carry']) {
            expect(ask(q).filter.conditions, q).toEqual([]);
            expect(ask(q).ignored, q).not.toEqual([]);
        }
        // college rosters of targets do not exist: the NFL's stat is not offered on a college page
        expect(ask('college receivers with 150 targets')).toMatchObject({ understood: false });
    });

    test('asking for everyone but a team, or for its opponents, is not asking for that team', () => {
        for (const q of ['QBs with 4,000 yards against Alabama', 'QBs with 4,000 yards not from Alabama', 'QBs with 4,000 yards vs. Alabama']) {
            const r = ask(q);
            expect([r.filter.team, r.filter.conditions.length], q).toEqual([null, 1]);
            expect(r.ignored.join(), q).toContain('Alabama');
        }
    });

    test('odd input: nothing thrown, nothing slow, nothing outside the page\'s own search', () => {
        const start = performance.now();
        for (const q of ['', '   ', '???', '%%%%', '/', '0', '-', 'NaN yards', '__proto__ constructor', '<script>alert(1)</script>', '1e999 passing yards', '9'.repeat(5000), 'and '.repeat(2000), 'at least '.repeat(500), '🏈 QBs 🏈', 'between and', 'since', 'top', '2015 2016 2017', 'no', 'yards '.repeat(400)]) {
            const r = ask(q);
            for (const c of r.filter.conditions) expect(Number.isFinite(c.value), q).toBe(true);
            expect(canonical([r.kind, r.league], seasonFinderSearch(r.filter, options([r.kind, r.league]))), q).toBe(seasonFinderSearch(r.filter, options([r.kind, r.league])));
        }
        expect(performance.now() - start).toBeLessThan(3000);
        const long = ask(`${'x '.repeat(ASK_MAX)} quarterbacks with 4,000 yards`);
        expect(long.understood).toBe(false);
    });

    test('a page that sends a question on is not sent it back', () => {
        for (const q of questions) {
            const r = ask(q.question, q.page);
            if (!r.understood) continue;
            const again = ask(q.question, [r.kind, r.league]);
            expect([again.kind, again.league, again.link], q.question).toEqual([r.kind, r.league, r.link]);
        }
    });
});

const FILES = {
    'player/cfb': ['/search/seasons', '../src/pages/search/seasons.astro'], 'player/nfl': ['/nfl/search/seasons', '../src/pages/nfl/search/seasons.astro'],
    'team/cfb': ['/search/team-seasons', '../src/pages/search/team-seasons.astro'], 'team/nfl': ['/nfl/search/team-seasons', '../src/pages/nfl/search/team-seasons.astro'],
} as const;
let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
async function page(which: keyof typeof FILES, query: string, locals: object = {}) {
    const [path, file] = FILES[which];
    const { default: Page } = await import(/* @vite-ignore */ file);
    const res = await container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com${path}?${query}`), locals: { preview: true, ...locals } as any });
    return { status: res.status, headers: res.headers, html: await res.text() };
}
const q = (text: string) => `ask=${encodeURIComponent(text)}`;
const ZAPPE = 'stat1=pass_yards&val1=5400';

describe('the pages', () => {
    test('a question is the search its form would run, with the form filled in', async () => {
        const asked = await page('player/cfb', q('5,400 passing yards'));
        const typed = await page('player/cfb', ZAPPE);
        expect(h.asked[0]).toEqual(h.asked[1]);
        const rows = (html: string) => html.slice(html.indexOf('<tbody'), html.indexOf('</tbody>'));
        expect(rows(asked.html)).toContain('Bailey Zappe');
        expect(rows(asked.html)).toBe(rows(typed.html));
        expect(asked.html).toMatch(/name="ask"[^>]*value="5,400 passing yards"/);
        expect(asked.html).toMatch(/<option value="pass_yards" selected/);
        expect(asked.html).toMatch(/name="val1"[^>]*value="5400"/);
        expect(asked.html).not.toContain('season-finder-ask-ignored');
        expect(asked.html).toMatch(/<link rel="canonical" href="[^"]*\/search\/seasons\?stat1=pass_yards(&|&#38;|&amp;)val1=5400"/);
        expect(withoutRoot(asked.html)).not.toMatch(/undefined|NaN|\[object/);
    }, 60_000);

    test('unused words are shown, escaped', async () => {
        const { html } = await page('player/cfb', q('lefty <b>QBs</b> with 5,400 passing yards'));
        const note = html.slice(html.indexOf('id="season-finder-ask-ignored"')).split('</p>')[0];
        expect(note).toContain('Not used in this search:');
        expect(note).toContain('lefty');
        // the input's own value keeps the question as typed, inside its quotes
        expect(html.replace(/ value="[^"]*"/g, '')).not.toContain('<b>');
        const quote = await page('player/cfb', q('"><img src=x> 5,400 passing yards'));
        expect(quote.html).not.toContain('"><img src=x>');
    }, 60_000);

    test('a question about another finder\'s seasons opens that finder, on the same surface', async () => {
        const to = await page('player/cfb', q('NFL teams with a 48% success rate'));
        expect(to.status).toBe(302);
        expect(to.headers.get('cache-control')).toBe('no-store');
        expect(to.headers.get('location')).toBe('/nfl/search/team-seasons?ask=NFL+teams+with+a+48%25+success+rate');
        expect((await page('team/nfl', q('college quarterbacks with 5,400 yards'))).headers.get('location')).toMatch(/^\/search\/seasons\?ask=/);
        expect((await page('player/cfb', `${q('teams with a 50% success rate')}&admin_view=preview`, { adminAuthed: true })).headers.get('location')).toContain('admin_view=preview');
        expect((await page('player/cfb', `${q('teams with a 50% success rate')}&admin_view=preview`)).headers.get('location')).not.toContain('admin_view');
        expect(h.asked).toHaveLength(0);
        // the finder that would answer is off: say so here, never send the reader to a 404
        const off = await page('player/cfb', q('teams with a 50% success rate'), { flagOverrides: { 'team-season-finder': false } });
        expect(off.status).toBe(200);
        expect(off.html).toContain('id="season-finder-ask-none"');
    }, 60_000);

    test('no question it can answer: the form, a way in, and no read', async () => {
        const { html, status } = await page('player/cfb', q('who won the Heisman'));
        expect(status).toBe(200);
        expect(html).toContain('id="season-finder-ask-none"');
        expect(html).not.toContain('id="season-finder-table"');
        expect(h.asked).toHaveLength(0);
        for (const which of Object.keys(FILES) as (keyof typeof FILES)[]) {
            const bare = (await page(which, '')).html;
            const example = /id="season-finder-question"[^>]*placeholder="([^"]+)"/.exec(bare)![1];
            const r = ask(example, which.split('/') as Page);
            expect([`${r.kind}/${r.league}`, r.understood, r.ignored], example).toEqual([which, true, []]);
        }
    }, 60_000);

    test('"most ... in a season" searches every season, and so do that table\'s own links', async () => {
        h.as = { filter: { season: { gte: 2004, lte: finderSetup('player', 'cfb').current }, passYards: { gte: 5400 } }, orderBy: 'PASS_YARDS_DESC' };
        const { html } = await page('player/cfb', q('most passing yards in a season'), { plus: { email: 'a@example.com' } });
        expect(h.asked[0]).toMatchObject({ filter: { season: { gte: 2004 } }, orderBy: 'PASS_YARDS_DESC' });
        expect(html).toContain('Bailey Zappe');
        const heads = [...html.slice(html.indexOf('<thead'), html.indexOf('</thead>')).matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
        expect(heads.length).toBeGreaterThan(5);
        for (const href of heads) expect(href).toMatch(/[?&;]all=1$/);
        // the download asks for a stat or a season range, so it is not offered here
        expect(html).not.toContain('season-finder-csv');
        // the form sent again stays an every-season search, and none of these are for a search engine
        expect(html).toMatch(/<input type="hidden" name="all" value="1"/);
        h.asked = [];
        const again = await page('player/cfb', 'sort=pass_yards&all=1');
        expect(again.html).toContain('Bailey Zappe');
        expect([again.headers.get('x-robots-tag'), (await page('player/cfb', 'all=1')).headers.get('x-robots-tag')]).toEqual(['noindex', 'noindex']);
        h.asked.length = 1;
        expect(h.asked).toHaveLength(1);
        // with the box off neither is read
        const off = { flagOverrides: { 'season-finder-ask': false } };
        for (const query of ['sort=pass_yards&all=1', q('most passing yards in a season')]) expect((await page('player/cfb', query, off)).html).toContain('id="season-finder-start"');
        expect(h.asked).toHaveLength(1);
    }, 60_000);

    test('a question gets a sentence over its table; a typed search does not', async () => {
        const { html } = await page('player/cfb', q('5,400 passing yards'));
        expect(html).toMatch(/<p class="mb-1" id="season-finder-answer"[^>]*><a href="\/[^"]*players\/\d+[^"]*">Bailey Zappe<\/a> had the most: 5,967 passing yards for WKU in 2021\./);
        expect((await page('player/cfb', ZAPPE)).html).not.toContain('season-finder-answer');
        expect((await page('player/cfb', q('5,400 passing yards'), { flagOverrides: { 'season-finder-answers': false } })).html).not.toContain('season-finder-answer');
    }, 60_000);

    test('the AI button is an admin\'s, and only where the rules fell short', async () => {
        const offered = async (text: string, locals: object = { adminAuthed: true }) => (await page('player/cfb', q(text), locals)).html.includes('id="season-finder-ai"');
        expect(await offered('lefty QBs with 5,400 passing yards')).toBe(true);
        expect(await offered('who won the Heisman')).toBe(true);
        expect(await offered('5,400 passing yards')).toBe(false);
        expect(await offered('who won the Heisman', {})).toBe(false);
        expect(await offered('who won the Heisman', { plus: { email: 'a@example.com' } })).toBe(false);
        expect(await offered('who won the Heisman', { adminAuthed: true, flagOverrides: { 'season-finder-ai-read': false } })).toBe(false);
        h.key = undefined;
        expect(await offered('who won the Heisman')).toBe(false);
    }, 60_000);

    test('a signed link by=ai is its own search, with the question and what was left out beside it', async () => {
        const asked = 'lefty guys near 5,400 through the air';
        const to = await signedReadLink('s', options(['player', 'cfb']), parseSeasonFinder(new URLSearchParams(ZAPPE), options(['player', 'cfb'])), asked, ['lefty guys', 'part of the question']);
        const { html } = await page('player/cfb', to, { adminAuthed: true });
        expect(html).toContain('Bailey Zappe');
        expect(html).toContain('id="season-finder-ask-ai"');
        expect(html.slice(html.indexOf('id="season-finder-ask-ignored"')).split('</p>')[0].replace(/<[^>]*>/g, '')).toContain('Not used in this search: lefty guys, part of the question.');
        expect(html).not.toContain('id="season-finder-ai"');
        expect(html).not.toContain('id="season-finder-answer"');
        expect(html).toMatch(/name="ask"[^>]*value="lefty guys near 5,400 through the air"/);
        // a parameter the page doesn't read, or the same ones in another order, changes nothing it covers
        const reordered = new URLSearchParams([...new URLSearchParams(to)].reverse());
        reordered.set('utm_source', 'x');
        expect((await page('player/cfb', reordered.toString(), { adminAuthed: true })).html).toContain('id="season-finder-ask-ai"');
        // anyone else, or the flag off, gets what the rules make of the question
        expect((await page('player/cfb', to)).html).not.toContain('season-finder-ask-ai');
        expect((await page('player/cfb', to, { adminAuthed: true, flagOverrides: { 'season-finder-ai-read': false } })).html).not.toContain('season-finder-ask-ai');
    }, 60_000);

    test('a link by=ai this site did not sign, or that was changed, is read by the rules', async () => {
        const made = await signedReadLink('s', options(['player', 'cfb']), parseSeasonFinder(new URLSearchParams(ZAPPE), options(['player', 'cfb'])), 'who won the Heisman', ['won']);
        const changed = (name: string, value: string | null) => { const p = new URLSearchParams(made); if (value === null) p.delete(name); else p.set(name, value); return p.toString(); };
        const ruled = async (query: string, which: keyof typeof FILES = 'player/cfb') => {
            const { html } = await page(which, query, { adminAuthed: true });
            expect(html, query).not.toContain('season-finder-ask-ai');
            expect(html, query).toContain('id="season-finder-ask-none"');
            expect(html, query).not.toContain('evil.example');
        };
        await ruled(`${ZAPPE}&${q('who won the Heisman')}&by=ai`);
        for (const [name, value] of [['val1', '4000'], ['from', '2020'], ['unused', 'visit evil.example'], ['unused', null], ['sig', null], ['sig', ''], ['sig', '0'.repeat(64)], ['ask', 'who won the Heisman twice']] as const) await ruled(changed(name, value));
        // signed for the college players' page
        await ruled(made, 'player/nfl');
        // signed with a secret since replaced, or none set
        h.secret = 'other';
        await ruled(made);
        h.secret = undefined;
        await ruled(made);
        h.secret = 's';
        expect((await page('player/cfb', made, { adminAuthed: true })).html).toContain('id="season-finder-ask-ai"');
    }, 60_000);

    test('the empty box says which keys fill in the example; one with a question does not', async () => {
        const bare = (await page('player/cfb', '')).html, asked = (await page('player/cfb', q('5,400 passing yards'))).html;
        expect(bare).toContain('(Tab or Space fills in the example)');
        expect(bare).toMatch(/id="season-finder-question"[^>]*onkeydown="[^"]*Tab[^"]*this\.placeholder/);
        expect(asked).not.toContain('fills in the example');
    }, 60_000);

    test('flag off: no box; the parameters are in the cache key', async () => {
        expect((await page('team/cfb', '', { flagOverrides: { 'season-finder-ask': false } })).html).not.toContain('season-finder-ask');
        expect((await page('team/cfb', '')).html).toContain('data-flag="season-finder-ask"');
        for (const [path] of Object.values(FILES)) for (const p of ['ask', 'all', 'by', 'unused', 'sig']) expect(new URL(keyedRequest(new Request(`https://gameonpaper.com${path}?${p}=1`)).url).search).toBe(`?${p}=1`);
    }, 60_000);
});
