// Metric help on tap (N6, flag 'metric-help'): a leaderboard column's glossary definition, shown in a
// native popover (<button popovertarget> + <div popover>), so it opens on a tap where <abbr title> never
// shows, with no script. The copy is the glossary's own entry and the link is its /glossary/ anchor, so
// nothing here is new public text.
import { generateGlossaryItems } from '../resources/glossary';
import { METRIC_GLOSSARY_TERMS } from './constants';
import { termSlugs } from './seo';

/** `href` is null for an entry the glossary page does not carry yet (a preview flag holds it back). */
export interface MetricHelp { slug: string; term: string; definition: string; href: string | null }

// resolved over the whole glossary exactly as pages/glossary.astro resolves its ids, so the anchor lands
const TERMS = [...generateGlossaryItems().values()].flat();
const SLUGS = termSlugs(TERMS);
// the entries a preview flag keeps off that page: their help still shows, since a flagged column (and so its
// help) renders only where its flag is on, but with no link until the page carries the entry
const FLAGGED = [...generateGlossaryItems(true).values()].flat().filter((t) => !TERMS.some((p) => p.term === t.term));
const FLAGGED_SLUGS = termSlugs([...TERMS, ...FLAGGED]);

export function metricHelp(key: string): MetricHelp | null {
    const name = METRIC_GLOSSARY_TERMS.find(([re]) => re.test(key))?.[1];
    if (!name) return null;
    const entry = TERMS.find((t) => t.term === name);
    const slug = entry && SLUGS.get(entry);
    if (entry && slug) return { slug, term: entry.term, definition: entry.definition, href: `/glossary/#${slug}` };
    const held = FLAGGED.find((t) => t.term === name);
    const heldSlug = held && FLAGGED_SLUGS.get(held);
    return held && heldSlug ? { slug: heldSlug, term: held.term, definition: held.definition, href: null } : null;
}

const attr = (s: string) => s.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

/**
 * The " ?" (leading space included) beside a column title; '' when the metric has no glossary entry.
 * `above` (flag 'metric-help-above'): no leading space, for the second child of a HELP_ABOVE wrapper.
 */
export function metricHelpButton(key: string, above = false): string {
    const h = metricHelp(key);
    if (!h) return '';
    return `${above ? '' : ' '}<button type="button" class="btn btn-link p-0${above ? '' : ' align-baseline'} metric-help-btn" popovertarget="help-${h.slug}" aria-label="${attr(`What is ${h.term}?`)}"><i class="bi bi-question-circle" aria-hidden="true"></i></button>`;
}

/**
 * Flag 'metric-help-above': wraps [title, "?"] so the "?" is drawn on its own centred line ABOVE the title
 * (column-reverse) while the title stays first in the DOM, so a header cell's name still starts with the
 * metric. Bootstrap bottom-aligns header cells, so every title in the row then shares one baseline.
 */
export const HELP_ABOVE = 'metric-help-above d-inline-flex flex-column-reverse align-items-center';

// the glossary copy links to its own sections as href='#glossary-section-X'; off the glossary page they need the path
const offPage = (html: string) => html.replace(/href=(['"])#/g, 'href=$1/glossary/#');

/** One popover per distinct glossary term among `keys` (three SR% columns share one). */
export function metricHelpPopovers(keys: string[]): string {
    const seen = new Map<string, MetricHelp>();
    for (const k of keys) {
        const h = metricHelp(k);
        if (h && !seen.has(h.slug)) seen.set(h.slug, h);
    }
    return [...seen.values()].map((h) =>
        `<div id="help-${h.slug}" popover class="metric-help border rounded p-2 small bg-body text-body">${h.href ? `<a href="${h.href}"><strong>${h.term}</strong></a>` : `<strong>${h.term}</strong>`}<div>${offPage(h.definition)}</div></div>`,
    ).join('');
}
