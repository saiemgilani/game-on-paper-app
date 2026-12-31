// Metric help on tap (N6, flag 'metric-help'): a leaderboard column's glossary definition, shown in a
// native popover (<button popovertarget> + <div popover>), so it opens on a tap where <abbr title> never
// shows, with no script. The copy is the glossary's own entry and the link is its /glossary/ anchor, or the term's own page
// where the viewer has 'glossary-term-pages'; the NFL
// boards have copy of their own and no link (utils/nflMetricHelp.ts). Football columns map through METRIC_GLOSSARY_TERMS; the basketball boards'
// through BASKETBALL_METRIC_GLOSSARY_TERMS below (flag 'bball-metric-help'), each to its own sport's entry, since a
// name can be in both sports with its own definition ("Garbage time").
import { generateGlossaryItems, type GlossaryEntry, type GlossarySport } from '../resources/glossary';
import { METRIC_GLOSSARY_TERMS } from './constants';
import { NFL_METRIC_HELP } from './nflMetricHelp';
import { termSlugs } from './seo';

/** `href` is null for an entry the glossary page does not carry (a preview flag holds it back, or it is the NFL's own). */
export interface MetricHelp { slug: string; term: string; definition: string; href: string | null }

/**
 * The basketball leaderboards' column keys (utils/leaderboards.ts) -> their glossary entry. Counting columns (games,
 * minutes, points, attempts) have none. First match wins, so the specific patterns lead.
 */
export const BASKETBALL_METRIC_GLOSSARY_TERMS: [RegExp, string][] = [
    [/^adj_(net|off|def)$/, 'Adjusted net rating (Adj. net, Adj. EM)'],
    [/^so[sv]$/, 'Strength of schedule (SOS) and strength of victory (SOV)'],
    [/^(current|season)(_[od])?$/, 'Season impact and current impact'],
    [/^(adj_rapm|[od]_rapm|rapm|[od]?spm|boban|impact_war)$/, 'Impact ratings (RAPM, SPM, BPM, BOBAN)'],
    // on its own: BPM is the free number, and the entry above is about the rest of the panel
    [/^[od]?bpm$/, 'Box plus-minus (BPM)'],
    [/^(war(_[a-z]+)?|vorp|rating)$/, 'Wins above replacement (WAR)'],
    [/^(poe(_per_shot|_per_100|_se|_z)?|xpts|xpps|fg_pct_oe)$/, 'Points over expected (POE)'],
    [/^off$/, 'Offensive rating (ORtg)'],
    [/^def$/, 'Defensive rating (DRtg)'],
    [/^net$/, 'Net rating (Net)'],
    [/^pace$/, 'Pace'],
    [/^(opp_)?efg_pct$/, 'Effective field goal percentage (eFG%)'],
    [/^(opp_)?(tov_pct|orb_pct|ft_rate)$/, 'Four factors'],
    [/^(lead_pct|avg_margin|avg_wp|(opp_)?runs|drought)$/, 'Game flow'],
    [/^(stop_pct|kills|double_kills)$/, 'Stops and kills'],
    [/^(off_|def_)?poss$/, 'Possessions (Poss)'],
    [/^two_for_one$/, 'Two-for-one (2-for-1)'],
    [/^schedule_effect$/, 'Schedule effect'],
];
/**
 * The key to look up for a column of a basketball `board` at `basis`, where the column's key alone names the wrong
 * entry; '' for no help:
 * - off, def and net are ORtg, DRtg and Net only per 100 possessions; on the other bases they are points, points
 *   allowed and the margin, which those entries do not define;
 * - the Impact board's WAR is the Impact panel's estimate (the Impact ratings entry), not the Value block's WAR;
 * - ORtg and DRtg are a team's, from box-score possessions; a lineup's are over its play-by-play possessions (Net's
 *   entry covers lineups).
 */
export function basketballHelpKey(key: string, basis: string, board: string): string {
    if (basis !== 'per100' && /^(off|def|net)$/.test(key)) return '';
    if (board === 'lineups' && /^(off|def)$/.test(key)) return '';
    if (board === 'impact' && key === 'war') return 'impact_war';
    return key;
}
const PATTERNS: Record<GlossarySport, [RegExp, string][]> = { football: METRIC_GLOSSARY_TERMS, basketball: BASKETBALL_METRIC_GLOSSARY_TERMS };

// resolved over the whole glossary exactly as pages/glossary.astro resolves its ids, so the anchor lands
const TERMS = [...generateGlossaryItems().values()].flat();
const SLUGS = termSlugs(TERMS);
// one entry, by name and sport: the same name can be in both sports
const same = (a: GlossaryEntry, b: GlossaryEntry) => a.term === b.term && (a.sports ?? []).join() === (b.sports ?? []).join();
const inSport = (t: GlossaryEntry, sport: GlossarySport, league?: string) =>
    (t.sports ?? ['football']).includes(sport) && (!league || !t.leagues || (t.leagues as string[]).includes(league));
// the entries a preview flag (or leagues still in preview) keep off that page: their help still shows, since a flagged
// column (and so its help) renders only where its flag is on, but with no link until the page carries the entry
const FLAGGED = [...generateGlossaryItems(true).values()].flat().filter((t) => !TERMS.some((p) => same(p, t)));
const FLAGGED_SLUGS = termSlugs([...TERMS, ...FLAGGED]);

export function metricHelp(key: string, sport: GlossarySport = 'football', league?: string): MetricHelp | null {
    const name = PATTERNS[sport].find(([re]) => re.test(key))?.[1];
    if (!name) return null;
    // the NFL boards' own copy or nothing: the glossary's is the college one
    if (sport === 'football' && league === 'nfl') {
        const slug = FLAGGED_SLUGS.get([...TERMS, ...FLAGGED].find((t) => t.term === name && inSport(t, sport))!);
        return slug && Object.hasOwn(NFL_METRIC_HELP, name) ? { slug, term: name, definition: NFL_METRIC_HELP[name], href: null } : null;
    }
    const entry = TERMS.find((t) => t.term === name && inSport(t, sport, league));
    const slug = entry && SLUGS.get(entry);
    if (entry && slug) return { slug, term: entry.term, definition: entry.definition, href: `/glossary/#${slug}` };
    const held = FLAGGED.find((t) => t.term === name && inSport(t, sport, league));
    const heldSlug = held && FLAGGED_SLUGS.get(held);
    return held && heldSlug ? { slug: heldSlug, term: held.term, definition: held.definition, href: null } : null;
}

const attr = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/**
 * The " ?" (leading space included) beside a column title; '' when the metric has no glossary entry.
 * `above` (flag 'metric-help-above'): no leading space, for the second child of a HELP_ABOVE wrapper.
 */
export function metricHelpButton(key: string, above = false, sport: GlossarySport = 'football', league?: string): string {
    const h = metricHelp(key, sport, league);
    if (!h) return '';
    return `${above ? '' : ' '}<button type="button" class="btn btn-link p-0${above ? '' : ' align-baseline'} metric-help-btn"${sport === 'football' && league === 'nfl' ? ' data-flag="nfl-metric-help"' : ''} popovertarget="help-${h.slug}" aria-label="${attr(`What is ${h.term}?`)}"><i class="bi bi-question-circle" aria-hidden="true"></i></button>`;
}

/**
 * Flag 'metric-help-above': wraps [title, "?"] so the "?" is drawn on its own centred line ABOVE the title
 * (column-reverse) while the title stays first in the DOM, so a header cell's name still starts with the
 * metric. Bootstrap bottom-aligns header cells, so every title in the row then shares one baseline.
 */
export const HELP_ABOVE = 'metric-help-above d-inline-flex flex-column-reverse align-items-center';

// the glossary copy links to its own sections as href='#glossary-section-X'; off the glossary page they need the path
const offPage = (html: string) => html.replace(/href=(['"])#/g, 'href=$1/glossary/#');
// a held entry (not on the page yet): its cross-links would land beside terms the page does not carry, so keep the text only
const unlinked = (html: string) => html.replace(/<a\b[^>]*>(.*?)<\/a>/gs, '$1');

/**
 * One popover per distinct glossary term among `keys` (three SR% columns share one). `termPage` ('glossary-term-pages',
 * utils/glossaryTerms.ts termPageHref): the term's name links its own page instead of its anchor. Every linked entry is on
 * the glossary page, so it has one; an entry with no link (the NFL's own copy, a held one) still has none.
 */
export function metricHelpPopovers(keys: string[], sport: GlossarySport = 'football', league?: string, termPage?: (slug: string) => string): string {
    const seen = new Map<string, MetricHelp>();
    for (const k of keys) {
        const h = metricHelp(k, sport, league);
        if (h && !seen.has(h.slug)) seen.set(h.slug, h);
    }
    return [...seen.values()].map((h) =>
        `<div id="help-${h.slug}" popover class="metric-help border rounded p-2 small bg-body text-body">${h.href ? `<a href="${termPage ? attr(termPage(h.slug)) : h.href}"${termPage ? ' data-flag="glossary-term-pages"' : ''}><strong>${h.term}</strong></a>` : `<strong>${h.term}</strong>`}<div>${h.href ? offPage(h.definition) : unlinked(h.definition)}</div></div>`,
    ).join('');
}
