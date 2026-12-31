// Staying in college against entering the NFL draft (/stay-or-go, 'cfb-stay-or-go', ACC-2026-0572). The deals and careers here are invented:
// the real contracts are Over The Cap's, so they are read live and never committed. The same functions were run against the real 2026
// class and the 2012 to 2021 drafts on 2026-12-25 and compared with a separate calculation in Python (see the pull request).
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { PLUS_OPEN, checkFreeColumns } from './helpers/plusLock';
import { withoutRoot } from './helpers/astroRoot';

type Row = Record<string, any>;
const feed = { fail: false, short: false, calls: [] as [string, Row, boolean][] };
vi.mock('../src/utils/constants', async (orig) => ({ ...(await orig<typeof import('../src/utils/constants')>()), METRIC_YEAR: 2026 }));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrieveRowsFrom: async (_s: unknown, name: string, query: Row, _ttl: number, strict: boolean) => {
        feed.calls.push([name, query, strict]);
        if (feed.fail) throw new Error('down');
        if (name === 'players') return DRAFTED;
        return query.years ? (feed.short ? CLASS.slice(0, 40) : CLASS) : DEALS;
    },
}));
const { FLAGS } = await import('../src/utils/features');
const { START, compare, decodeChoice, encodeChoice, minimums, money, outcomeAt, outcomes, parseOffer, payAt, payScale, pickPay } = await import('../src/utils/stayOrGo');
const { prepareStayOrGo } = await import('../src/routes/stayOrGo');
const { default: Page } = await import('../src/components/teamtools/StayOrGoPage.astro');

/** A deal built season by season from its signing bonus, the way the labor agreement sets it out. */
function deal(pick: number, bonus: number, draft = 2026) {
    const round = pick <= 100 ? Math.ceil(pick / 33.4) : 4 + Math.floor((pick - 101) / 40);
    const m = minimums(draft), step = (bonus / 4 + m[0]) / 4;
    const salaries = round <= 3 ? [0, 1, 2, 3].map((i) => m[0] + i * step) : m;
    return { pick, bonus, salaries, row: { draft_round: round, draft_overall: pick, value: bonus + salaries.reduce((a, b) => a + b, 0), guaranteed: round === 1 ? bonus + 3 : round <= 3 ? null : bonus } };
}
const BONUS = (pick: number) => 40 / Math.sqrt(pick) - 2.3; // falls from 37.7 to 0.17
const BUILT = Array.from({ length: 257 }, (_, i) => deal(i + 1, BONUS(i + 1)));
const CLASS = BUILT.map((d) => d.row);
/** Pick n of each draft from 2012 to 2021: pick 1 always lasts and gets paid, pick 2 leaves after three seasons, pick 200 after four. */
const YEARS = Array.from({ length: 10 }, (_, i) => 2012 + i);
const DRAFTED = YEARS.flatMap((y) => [{ draft_year: y, draft_pick: 1, last_season: y + 9 }, { draft_year: y, draft_pick: 2, last_season: y + 2 }, { draft_year: y, draft_pick: 200, last_season: y + 3 }]);
const DEALS = YEARS.flatMap((y) => [
    { draft_year: y, draft_overall: 1, year_signed: y + 4, apy_cap_pct: 0.1 }, { draft_year: y, draft_overall: 1, year_signed: y + 8, apy_cap_pct: 0.04 },
    { draft_year: y, draft_overall: 2, year_signed: y, apy_cap_pct: 0.05 }, // a rookie deal is not a later one
    ...(y < 2015 ? [{ draft_year: y, draft_overall: 200, year_signed: y + 4, apy_cap_pct: 0.033 }] : []),
]);
const scale = () => payScale(CLASS, 2026)!;

describe('what a pick is paid', () => {
    test('the first and fourth seasons come back out of the total, in every round', () => {
        for (const d of BUILT) {
            const p = pickPay(d.row, 2026)!;
            expect(p.first, `pick ${d.pick} first`).toBeCloseTo(d.bonus + d.salaries[0], 9);
            expect(p.fourth, `pick ${d.pick} fourth`).toBeCloseTo(d.salaries[3], 9);
            expect(p.guaranteed).toBeCloseTo(d.row.draft_round === 1 ? d.bonus + 3 : d.bonus, 9);
        }
    });
    test('each class\'s minimums are $45,000 above the last one\'s', () => {
        expect(minimums(2026)).toEqual([0.885, 1.05, 1.165, 1.28]);
        expect(minimums(2027)[0]).toBeCloseTo(0.93, 9);
        expect(minimums(2022)[0]).toBeCloseTo(0.705, 9);
    });
    test('a late pick recorded without a guarantee still has the bonus its total implies', () => {
        const d = deal(150, 0.5);
        expect(pickPay({ ...d.row, guaranteed: 0 }, 2026)!.first).toBeCloseTo(0.5 + 0.885, 9);
        expect(pickPay({ ...d.row, value: null }, 2026)).toBeNull();
    });
    test('one deal a pick, the larger; numbers as text are read; too few deals is no scale', () => {
        const twice = payScale([...CLASS, { draft_round: '1', draft_overall: '1', value: '1', guaranteed: '1' }], 2026)!;
        expect(twice).toEqual(scale());
        expect(payScale(CLASS.slice(0, 199), 2026)).toBeNull();
        expect(payAt(scale(), 262).pick).toBe(257);
    });
});

describe('the comparison', () => {
    test('four rookie seasons against one in college and three of the later deal; at the even point they tie', () => {
        const c = compare(scale(), { now: 100, later: 60 });
        const [a, b] = [BUILT[99], BUILT[59]];
        expect(c.goPay).toBeCloseTo(a.row.value, 9);
        expect(c.stayPay).toBeCloseTo(b.bonus + b.salaries[0] + b.salaries[1] + b.salaries[2], 9);
        expect(c.stayPay + c.even).toBeCloseTo(c.goPay, 9);
    });
    test('the same pick a year later costs the fourth season\'s pay; a much better one pays for the wait', () => {
        expect(compare(scale(), { now: 50, later: 50 }).even).toBeCloseTo(BUILT[49].salaries[3], 9);
        expect(compare(scale(), { now: 200, later: 5 }).even).toBeLessThan(0);
    });
    test('links and amounts', () => {
        expect(decodeChoice(encodeChoice({ now: 12, later: 3 }))).toEqual({ now: 12, later: 3 });
        for (const bad of [null, '', '0-5', '5-263', '5', 'a-b', '5-6-7']) expect(decodeChoice(bad)).toEqual(START);
        expect(['$1,500,000', '1.5M', '750k', ' 2 million ', '$0'].map(parseOffer)).toEqual([1.5, 1.5, 0.75, 2, 0]);
        for (const bad of ['', 'lots', '-5', '1.5.2', '9999999m']) expect(parseOffer(bad), bad).toBeNull();
        expect([38.996, 9.996, 1.0055, 0.885, -2.48, 0].map(money)).toEqual(['$39.0 million', '$10.0 million', '$1.01 million', '$885,000', '$2.48 million', '$0']);
    });
});

test('the odds: seasons lasted, and the best contract after the rookie one', () => {
    const rows = outcomes(DRAFTED, DEALS);
    expect(rows.map((o) => [o.from, o.to, o.players])).toEqual([[1, 10, 20], [181, 262, 10]]);
    expect(rows[0]).toMatchObject({ fourthYear: 0.5, fifthYear: 0.5, goodDeal: 0.5, bigDeal: 0.5 });
    expect(rows[1]).toMatchObject({ fourthYear: 1, fifthYear: 0, goodDeal: 0.3, bigDeal: 0 });
    expect(outcomeAt(rows, 262)).toBe(rows[1]);
    expect(outcomeAt(rows, 50)).toBeNull();
});

describe('the page', () => {
    let container: AstroContainer;
    beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
    beforeEach(() => { feed.fail = false; feed.short = false; feed.calls = []; });
    afterEach(() => vi.restoreAllMocks());
    async function load(locals: Record<string, unknown> = {}) {
        const cache: any[] = [];
        const astro = { params: {}, url: new URL('https://gameonpaper.com/stay-or-go'), locals: { ...locals }, cache: { set: (v: unknown) => cache.push(v) }, response: { headers: new Headers(), status: 200 } } as any;
        const props = await prepareStayOrGo(astro);
        const html = withoutRoot(await container.renderToString(Page as any, { props: props as any, request: new Request('https://gameonpaper.com/stay-or-go'), locals: { league: 'cfb' } as any }));
        return { astro, props, html, held: cache.some((v) => v && v.maxAge > 0), text: html.replaceAll('&#39;', "'").replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ') };
    }
    test('once Plus opened, a reader without it: what the first ten picks pay, and nothing of the calculator or the careers', async () => {
        const free = await load(PLUS_OPEN), whole = await load();
        checkFreeColumns(free.html, whole.html, 'stay-plus', 'stay-pay', 10, ['Pick', 'First season', 'Four years']);
        expect(whole.html).toMatch(/<astro-island[^>]*StayOrGo/);
        expect(free.html).not.toMatch(/<astro-island[^>]*StayOrGo|id="stay-odds"|goodDeal|fifthYear/);
        expect(free.held).toBe(true);
    });
    test('the flag is preview', () => expect(FLAGS['cfb-stay-or-go']).toBe('preview'));
    test('strict reads of the class and of ten finished drafts, held for the day', async () => {
        const r = await load();
        expect(feed.calls.every((c) => c[2])).toBe(true);
        expect(feed.calls.map(([t, q]) => [t, q.draft_year ?? `${q.draft_year__gte}-${q.draft_year__lte}`])).toEqual([['contracts', '2026'], ['players', '2012-2021'], ['contracts', '2012-2021']]);
        expect(r.held).toBe(true);
    });
    test('the starting picks, the tables and the notes', async () => {
        const { html, text } = await load();
        const c = compare(scale(), START);
        expect(html).toContain('data-flag="cfb-stay-or-go"');
        expect(text).toContain(`college would have to pay him ${money(c.even)} .`);
        expect(text).toContain(`Four seasons' pay ${money(c.goPay)} ${money(c.stayPay)} + offer`);
        expect(text).toContain('1 to 10 20 50% 50% 50% 50%');
        expect(text).toContain('Everyone drafted from 2012 to 2021.');
        expect(text).not.toMatch(/\bNaN\b|\bundefined\b|\bnull\b|Infinity/);
    });
    test('a failed read: 503 and never held; a class that has not signed: a line, never held', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        feed.fail = true;
        const down = await load();
        expect([down.astro.response.status, down.held]).toEqual([503, false]);
        expect(down.html).toContain('id="stay-failed"');
        feed.fail = false; feed.short = true;
        const early = await load();
        expect([early.astro.response.status, early.held]).toEqual([200, false]);
        expect(early.html).toContain('id="stay-empty"');
    });
});
