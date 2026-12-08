/**
 * G19 ('decision-near-ties', on): the Fourth Down Decisions panel leaves out a decision when the bot's pick was
 * less than NEAR_TIE_WP_POINTS of win probability ahead of the next-best option, and counts it under "Within 1%".
 *
 * Expected rows were read off the fixtures' play rows by hand (pick WP minus the best other option's, in points):
 *   401729745 (ACU at NDSU, CFB 2024; fixtures/game-401729745.json.gz):
 *     ACU   7 decisions / 4 agreed / 5.0%  ->  5 / 3 / 5.0%, within 1%: 2 (a punt at 0.58, a late pass at 0.00)
 *     NDSU  8 / 4 / 4.3%                   ->  4 / 2 / 3.8%, within 1%: 4 (field goals at 0.72, 0.00 and 0.49, a
 *           punt at 0.92); the two punts where the bot said go (1.45, 2.33) still count
 *   401873094 (CAR at TB, NFL 2026; fixtures/game-401873094-nfl.json.gz):
 *     CAR   6 / 4 / 1.2%  ->  3 / 2 / 1.2%, within 1%: 3 (a punt at 0.05 where the bot said go, punts at 0.22, 0.24)
 *     TB    7 / 4 / 1.0%  ->  2 / 2 / 0.0%, within 1%: 5 (every disagreement was within a point)
 *     (each counts one penalized kick that stood and matched the bot: CAR's field goal with Unnecessary Roughness for
 *     a first down at 3.92, TB's punt with a return foul at 2.01)
 */
import { gunzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { parseTable } from './helpers/tables';
import { NEAR_TIE_WP_POINTS, fourthDownGap, fourthDownSummary } from '../src/utils/fourthDown';

const CFB_ID = 401729745, NFL_ID = 401873094;
const payload = (f: string) => gunzipSync(readFileSync(new URL(`./fixtures/${f}`, import.meta.url))).toString();
const PAYLOADS: Record<string, string> = {
    [`/cfb/${CFB_ID}/process`]: payload('game-401729745.json.gz'),
    [`/nfl/${NFL_ID}/process`]: payload('game-401873094-nfl.json.gz'),
};
// 'game-story' (on) reads sdv-db's tables for a final: none for these games, never a read
vi.mock('../src/resources/gameStory', () => ({ retrieveGameStory: async () => null }));
vi.mock('../src/utils/telemetry', async (orig) => ({
    ...(await orig<typeof import('../src/utils/telemetry')>()),
    wrappedFetch: async (url: string) => {
        const key = Object.keys(PAYLOADS).find((k) => String(url).includes(k));
        if (!key) throw new Error(`unexpected fetch in test: ${url}`);
        return new Response(PAYLOADS[key], { status: 200, headers: { 'content-type': 'application/json' } });
    },
}));
vi.mock('../src/resources/sdv', async (orig) => ({
    ...(await orig<typeof import('../src/resources/sdv')>()),
    retrievePercentiles: async () => [],
    retrieveTeamSummaries: async () => [],
    retrieveTeamSeasonInformation: async () => null,
    retrieveMatchupHistory: async () => [],
}));

const ACU = '2000', NDSU = '2449', CAR = '29', TB = '27';
const byId = (game: any, id: string) => game.plays.find((p: any) => String(p.id) === id);
let container: AstroContainer;
let cfb: any, nfl: any;

const render = async (league: 'cfb' | 'nfl', game: any, nearTies: boolean) => {
    const { default: GamePage } = await import('../src/components/game/GamePage.astro');
    const id = league === 'cfb' ? CFB_ID : NFL_ID;
    return container.renderToString(GamePage, {
        props: { id, game: structuredClone(game), league },
        locals: { league, preview: false, flagOverrides: { 'decision-near-ties': nearTies } } as any,
        request: new Request(`https://gameonpaper.com${league === 'nfl' ? '/nfl' : ''}/game/${id}`),
    });
};
const panelOf = (html: string) => {
    const at = html.indexOf('id="decision-summary-panel"');
    return at < 0 ? null : html.slice(at);
};

beforeAll(async () => {
    container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) });
    const { retrieveProcessedGame } = await import('../src/resources/python');
    cfb = await retrieveProcessedGame(CFB_ID, 30);
    nfl = await retrieveProcessedGame(NFL_ID, 30, 'nfl');
}, 60_000);

describe('fourthDownGap', () => {
    test('the threshold is one point of WP', () => {
        expect(NEAR_TIE_WP_POINTS).toBe(1);
    });

    test("the bot's pick minus the best other option, in WP points", () => {
        // NDSU's field goal at 66.75% vs 66.75%: a coin flip
        const fg = cfb.plays.find((p: any) => p.start?.down == 4 && p.fg_attempt && p.go_wp > 0.667 && p.go_wp < 0.668);
        expect(fourthDownGap(fg)).toBeCloseTo(0.0036, 4);
        // ACU's run where the bot said punt: 39.19% vs 35.46% for going, the next best
        const run = cfb.plays.find((p: any) => p.start?.down == 4 && p.fourth_down_recommendation === 'punt' && p.rush);
        expect(fourthDownGap(run)).toBeCloseTo(3.738, 3);
    });

    test('a kick the bot picked is measured against the other kick when that is closer than going', () => {
        // LV at DEN 2025: FG 88.53%, punt 88.19%, go 88.02%. The card's diff (go_boost) is 0.51 against going;
        // the gap to the next-best option is 0.34
        const nfl944 = JSON.parse(payload('game-401772944-nfl.json.gz'));
        const p = byId(nfl944, '4017729441353');
        expect(p.fourth_down_recommendation).toBe('field_goal');
        expect(Math.abs(p.go_boost)).toBeCloseTo(0.512, 3);
        expect(fourthDownGap(p)).toBeCloseTo(0.340, 3);
    });

    test('null when the play does not carry the pick and another option', () => {
        const p = cfb.plays.find((x: any) => x.start?.down == 4 && x.fourth_down_recommendation);
        expect(fourthDownGap({ ...p, go_wp: null, fg_wp: null, punt_wp: null })).toBeNull();
        const only = { ...p, fourth_down_recommendation: 'go', go_wp: 0.5, fg_wp: undefined, punt_wp: undefined };
        expect(fourthDownGap(only)).toBeNull();
    });
});

describe('fourthDownSummary with the near-tie threshold', () => {
    test('CFB 401729745: near-ties leave Decisions, Agreed and WP Lost and are counted apart', () => {
        const [acu, ndsu] = fourthDownSummary(cfb.plays, [ACU, NDSU], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([acu.decisions, acu.agreed, acu.nearTies]).toEqual([5, 3, 2]);
        expect([ndsu.decisions, ndsu.agreed, ndsu.nearTies]).toEqual([4, 2, 4]);
        expect(acu.wpLost).toBeCloseTo(0.0501, 3);
        expect(ndsu.wpLost).toBeCloseTo(0.0378, 3);
    });

    test('NFL 401873094: the game the request came from', () => {
        const [car, tb] = fourthDownSummary(nfl.plays, [CAR, TB], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([car.decisions, car.agreed, car.nearTies]).toEqual([3, 2, 3]);
        expect([tb.decisions, tb.agreed, tb.nearTies]).toEqual([2, 2, 5]);
        expect(car.wpLost).toBeCloseTo(0.0118, 3);
        expect(tb.wpLost).toBe(0);
    });

    test('without the option every decision counts, as before', () => {
        const [car, tb] = fourthDownSummary(nfl.plays, [CAR, TB]);
        expect([car.decisions, car.agreed, car.nearTies]).toEqual([6, 4, 0]);
        expect([tb.decisions, tb.agreed, tb.nearTies]).toEqual([7, 4, 0]);
        expect(car.wpLost).toBeCloseTo(0.0122, 3);
        expect(tb.wpLost).toBeCloseTo(0.0103, 3);
    });

    test('a gap of exactly one point counts, though the float subtraction lands a hair under it', () => {
        // NDSU's punt where the bot said go (45.13% vs 43.68%), with the punt moved to 44.13%
        const real = cfb.plays.find((p: any) => p.start?.down == 4 && p.punt && p.fourth_down_recommendation === 'go' && p.go_wp > 0.45 && p.go_wp < 0.452);
        expect([real.fourth_down_recommendation, real.punt_wp]).toEqual(['go', expect.closeTo(0.4368, 4)]);
        const at = { ...real, go_wp: 0.4513, punt_wp: 0.4413, fg_wp: 0.38 };
        expect((at.go_wp - at.punt_wp) * 100).toBeLessThan(1); // 0.99999...
        const [row] = fourthDownSummary([at], [NDSU], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([row.decisions, row.agreed, row.nearTies]).toEqual([1, 0, 0]);
        expect(row.wpLost).toBeCloseTo(0.01, 9);
        const under = { ...at, punt_wp: 0.4414 };
        const [u] = fourthDownSummary([under], [NDSU], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([u.decisions, u.agreed, u.nearTies, u.wpLost]).toEqual([0, 0, 1, 0]);
    });

    test('a decision whose gap cannot be read still counts', () => {
        const real = cfb.plays.find((p: any) => p.start?.down == 4 && p.punt && p.fourth_down_recommendation === 'go' && p.go_wp > 0.45 && p.go_wp < 0.452);
        const [row] = fourthDownSummary([{ ...real, go_wp: null }], [NDSU], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([row.decisions, row.agreed, row.nearTies, row.wpLost]).toEqual([1, 0, 0, 0]);
    });

    test('a play the summary already skips (a kneel, a wiped-out snap) is no near-tie either', () => {
        const kneel = { ...byId(nfl, '4018730943619'), kneel_down: true };
        const [row] = fourthDownSummary([kneel], [TB], { nearTieWpPoints: NEAR_TIE_WP_POINTS });
        expect([row.decisions, row.nearTies]).toEqual([0, 0]);
    });
});

describe('the game page panel', () => {
    test('flag off (admin override; the flag is public): the panel as it was', async () => {
        const panel = panelOf(await render('cfb', cfb, false))!;
        const t = parseTable(panel);
        expect(t.headers).toEqual(['Team', 'Decisions', 'Agreed', 'WP Lost']);
        expect(panel.slice(panel.indexOf('<caption'), panel.indexOf('</caption>'))).not.toContain('Within');
        expect(t.rows.slice(1)).toEqual([['ACU', '7', '4', '5.0%'], ['NDSU', '8', '4', '4.3%']]);
    });

    test('flag on, CFB: near-ties in a muted column, and the caption states the rule', async () => {
        const panel = panelOf(await render('cfb', cfb, true))!;
        const t = parseTable(panel);
        expect(t.headers).toEqual(['Team', 'Decisions', 'Agreed', 'WP Lost', 'Within 1%']);
        expect(t.rows.slice(1)).toEqual([['ACU', '5', '3', '5.0%', '2'], ['NDSU', '4', '2', '3.8%', '4']]);
        expect(t.rowHtml[1]).toMatch(/<td class="[^"]*text-muted[^"]*">2<\/td>/);
        const caption = panel.slice(panel.indexOf('<caption'), panel.indexOf('</caption>'));
        expect(caption).toContain("Decisions where the bot&#39;s pick was less than 1% WP ahead of the next-best option are left out and counted under Within 1%.");
    });

    test('flag on, NFL: the same panel, CAR 3 / 2 / 1.2% and TB 2 / 2 / 0.0%', async () => {
        const t = parseTable(panelOf(await render('nfl', nfl, true))!);
        expect(t.headers).toEqual(['Team', 'Decisions', 'Agreed', 'WP Lost', 'Within 1%']);
        expect(t.rows.slice(1)).toEqual([['CAR', '3', '2', '1.2%', '3'], ['TB', '2', '2', '0.0%', '5']]);
        const off = parseTable(panelOf(await render('nfl', nfl, false))!);
        expect(off.rows.slice(1)).toEqual([['CAR', '6', '4', '1.2%'], ['TB', '7', '4', '1.0%']]);
    });

    test('a game where every decision was a near-tie still shows the panel, so nothing is hidden', async () => {
        const nearOnly = structuredClone(cfb);
        nearOnly.plays = nearOnly.plays.filter((p: any) => {
            if (!(p.start?.down == 4 && p.fourth_down_recommendation)) return true;
            const gap = fourthDownGap(p);
            return gap != null && gap < NEAR_TIE_WP_POINTS;
        });
        const html = await render('cfb', nearOnly, true);
        const t = parseTable(panelOf(html)!);
        // no decision on either side: a dash, not a 0 that reads as "agreed with nothing", and the sentence says why
        expect(t.rows.slice(1)).toEqual([['ACU', '0', '—', '—', '2'], ['NDSU', '0', '—', '—', '4']]);
        expect(panelOf(html)).toContain('id="decision-summary-all-near-ties"');
        expect(html).toContain('href="#decision-summary-panel"');
    });

    test('a game with no graded fourth down has no panel either way', async () => {
        const none = structuredClone(cfb);
        none.plays = none.plays.filter((p: any) => !(p.start?.down == 4 && p.fourth_down_recommendation));
        for (const flag of [true, false]) {
            const html = await render('cfb', none, flag);
            expect(panelOf(html)).toBeNull();
            expect(html).not.toContain('href="#decision-summary-panel"');
        }
    });
});
