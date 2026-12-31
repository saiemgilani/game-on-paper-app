// astro/test/bballMetricHelp.test.ts
// The basketball leaderboards' column help maps each column key to a basketball glossary entry, never a football one
// of the same name, and leaves only the counting columns without one (a new column has to choose).
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { generateGlossaryItems } from '../src/resources/glossary';
import { BASKETBALL_METRIC_GLOSSARY_TERMS, basketballHelpKey, metricHelp, metricHelpPopovers } from '../src/utils/metricHelp';
import { definedTermSetJsonLd } from '../src/utils/seo';

const basketball = [...generateGlossaryItems(true).values()].flat().filter((t) => t.sports?.includes('basketball'));
// every column the boards define (utils/leaderboards.ts C(...) and pctCol(...))
const KEYS = [...new Set([...readFileSync(new URL('../src/utils/leaderboards.ts', import.meta.url), 'utf8').matchAll(/\b(?:C|pctCol)\('([a-z0-9_]+)'/g)].map((m) => m[1]))];

// the intended entry for every column, written out so a pattern that points a column at the wrong term fails;
// null: a count, which the glossary has nothing to say about
const EXPECTED: Record<string, string | null> = {};
const expect_ = (term: string | null, keys: string) => keys.split(' ').forEach((k) => (EXPECTED[k] = term));
expect_(null, 'attempts games gp min minutes pts wins');
expect_('Adjusted net rating (Adj. net, Adj. EM)', 'adj_net adj_off adj_def');
expect_('Strength of schedule (SOS) and strength of victory (SOV)', 'sos sov');
expect_('Season impact and current impact', 'current current_o current_d season season_o season_d');
expect_('Impact ratings (RAPM, SPM, BPM, BOBAN)', 'adj_rapm rapm o_rapm d_rapm spm ospm dspm boban');
expect_('Box plus-minus (BPM)', 'bpm obpm dbpm');
expect_('Wins above replacement (WAR)', 'war war_rapm war_bpm war_boban war_lo war_hi vorp rating');
expect_('Points over expected (POE)', 'poe poe_per_100 poe_z poe_se xpts xpps fg_pct_oe');
expect_('Offensive rating (ORtg)', 'off');
expect_('Defensive rating (DRtg)', 'def');
expect_('Net rating (Net)', 'net');
expect_('Pace', 'pace');
expect_('Effective field goal percentage (eFG%)', 'efg_pct opp_efg_pct');
expect_('Four factors', 'tov_pct orb_pct ft_rate opp_tov_pct opp_orb_pct opp_ft_rate');
expect_('Game flow', 'lead_pct avg_margin avg_wp runs opp_runs drought');
expect_('Stops and kills', 'stop_pct kills double_kills');
expect_('Possessions (Poss)', 'poss off_poss def_poss');

describe('the basketball column map', () => {
    test('every term it names is a basketball glossary entry', () => {
        for (const [, name] of BASKETBALL_METRIC_GLOSSARY_TERMS) expect(basketball.some((t) => t.term === name), name).toBe(true);
    });
    test('every board column maps to its intended entry, and the table covers every column', () => {
        expect(KEYS.length).toBeGreaterThan(40);
        expect(KEYS.toSorted()).toEqual(Object.keys(EXPECTED).toSorted());
        for (const k of KEYS) expect(metricHelp(k, 'basketball')?.term ?? null, k).toBe(EXPECTED[k]);
    });
    test('a basketball key resolves to the basketball entry, with a link only to an anchor the page carries', () => {
        const h = metricHelp('poe', 'basketball');
        expect(h?.term).toBe('Points over expected (POE)');
        expect(metricHelp('poe')).toBeNull();
        // Retired display column, still accepted in old per-shot links.
        expect(metricHelp('poe_per_shot', 'basketball')?.term).toBe(h?.term);
        // null while the leagues are in preview (the page does not carry the term); its anchor once it does
        expect([null, `/glossary/#${h?.slug}`]).toContain(h?.href);
        expect(metricHelp('EPAplay')?.href).toMatch(/^\/glossary\/#/);
    });
    test("Garbage time: each sport's own entry, and football's anchor is unchanged", () => {
        const both = [...generateGlossaryItems(true).values()].flat().filter((t) => t.term === 'Garbage time');
        expect(both.map((t) => t.sports?.join()).toSorted()).toEqual(['basketball', 'football']);
        const ld = JSON.stringify(definedTermSetJsonLd(both, 'https://gameonpaper.com/glossary/'));
        expect(ld).toContain('#garbage-time"');
        expect(ld).toContain('#garbage-time-basketball"');
    });
});

describe('basketballHelpKey: where the column key alone names the wrong entry', () => {
    test.each(['off', 'def', 'net'])('%s: help per 100, none on the other bases', (k) => {
        expect(basketballHelpKey(k, 'per100', 'teams')).toBe(k);
        for (const b of ['pergame', 'per75', 'totals']) expect(basketballHelpKey(k, b, 'teams')).toBe('');
    });
    test("the Impact board's WAR is the Impact panel's estimate; the Value board keeps WAR", () => {
        expect(metricHelp(basketballHelpKey('war', 'per100', 'impact'), 'basketball')?.term).toBe('Impact ratings (RAPM, SPM, BPM, BOBAN)');
        expect(metricHelp(basketballHelpKey('war', 'per100', 'value'), 'basketball')?.term).toBe('Wins above replacement (WAR)');
    });
    test("a lineup's ORtg and DRtg get none (team, box-score entries); its Net keeps the entry", () => {
        for (const k of ['off', 'def']) expect(basketballHelpKey(k, 'per100', 'lineups')).toBe('');
        expect(basketballHelpKey('net', 'per100', 'lineups')).toBe('net');
    });
    test("a lineup's possessions keep the entry", () => {
        expect(basketballHelpKey('poss', 'per100', 'lineups')).toBe('poss');
    });
    test('every other column keeps its help on every basis and board', () => {
        for (const b of ['pergame', 'per75', 'per100', 'totals']) for (const bd of ['impact', 'teams', 'lineups', 'value', 'poe']) expect(basketballHelpKey('pace', b, bd)).toBe('pace');
    });
});

describe('a held entry (not on the page yet) has no links in its popover', () => {
    test('its cross-links keep their text, not the link', () => {
        const h = metricHelp('poss', 'basketball')!;
        expect(h.definition).toContain("<a href='#glossary-section-O'>offensive rating</a>");
        const pop = metricHelpPopovers(['poss'], 'basketball');
        if (h.href) expect(pop).toContain("href='/glossary/#glossary-section-O'");
        else expect(pop).not.toContain('<a ');
        expect(pop).toContain('offensive rating');
    });
});

describe('JSON-LD text decodes the entities the basketball definitions use', () => {
    test('&times; &minus; &plusmn; &divide; become their characters', () => {
        const ld = JSON.stringify(definedTermSetJsonLd([{ term: 'X', definition: 'a &times; b &minus; c &plusmn; d &divide; e' }], 'https://gameonpaper.com/glossary/'));
        expect(ld).toContain('a × b − c ± d ÷ e');
        expect(ld).not.toMatch(/&(times|minus|plusmn|divide);/);
    });
});
