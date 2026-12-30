/**
 * One page per glossary term ('glossary-term-pages', ACC-2026-0120): /glossary/<slug>, and each league's copy
 * (utils/sitePages.ts). The slug is the entry's own field in static/glossary*.json, and the id of its anchor on
 * /glossary/: a lasting address, so never change one. A term has a page while the public glossary lists it. The glossary
 * stays the home of every definition; a page adds the terms next to it and the leaderboards that show it.
 */
import { CFB_FLAGGED_TEAM_CATEGORIES, METRIC_GLOSSARY_TERMS, METRIC_YEAR, NFL_FLAGGED_TEAM_CATEGORIES, SDV_TEAM_METRIC_CATEGORIES } from './constants';
import { carryAdminParams } from './adminView';
import { isFeatureEnabled } from './features';
import { leaguePath } from './league';
import { METRIC_GROUPS, METRIC_PAGES, metricPagePath } from './metricPages';
import { PLUS_NFL_TEAM_BOARD_NAMES } from './plus';
import { keepPreviewSurface } from './preview';
import { definitionText } from './seo';
import { sitePagePath } from './sitePages';
import type { FootballLeague } from './teamLeaders';
import { generateGlossaryItems, type GlossaryEntry } from '../resources/glossary';

export const TERM_PAGES_FLAG = 'glossary-term-pages';
/** a shorter definition says no more than its line on /glossary/, so its page stays out of search results */
const TERM_INDEX_MIN_CHARS = 200;

/** Terms read together, by slug. A new entry in static/glossary*.json joins one (test/glossaryTerms.test.ts). */
export const TERM_FAMILIES: readonly (readonly string[])[] = [
    // football
    ['expected-points-added-epa', 'epa-per-play-epa-play', 'net-epa-per-play', 'adjusted-epa-play', 'adjusted-epa-drive', 'strength-faced'],
    ['successful-play-success-rate', 'explosive-play-explosiveness', 'epa-per-play-epa-play', 'havoc-rate'],
    ['points-per-drive', 'adjusted-epa-drive', 'available-yards', 'stop-rate', 'scoring-opportunity', 'scripted-drives', 'net-punt-average'],
    ['early-down', 'late-down', 'standard-down', 'passing-down', 'third-downs-over-expected'],
    ['ol-line-yards', 'highlight-yards', 'rush-opportunity', 'power-run', 'stuffed-run', 'stopped-run'],
    ['target-share', 'target-concentration-hhi', 'first-down-share', 'first-down-touchdown-rate', 'scoring-opportunity-touches', 'tackle-share', 'defense-vs-position'],
    ['win-probability-wp', 'fourth-down-recommendations', 'two-point-try-recommendations', 'fourth-down-agreement-rate', 'win-probability-left-on-the-field'],
    ['expected-turnovers', 'turnover-luck', 'havoc-rate'],
    ['deserved-wins', 'luck-wins-over-deserved', 'impact-deserved-win', 'turnover-luck'],
    ['game-to-game-spread', 'floor-epa-play', 'ceiling-epa-play', 'boom-rate', 'bust-rate'],
    ['seconds-per-play', 'situation-neutral-pass-rate', 'garbage-time', 'middle-8', 'scripted-drives'],
    ['expected-qbr-xqbr', 'detmer', 'expected-points-added-epa'],
    // basketball
    ['offensive-rating-ortg', 'defensive-rating-drtg', 'net-rating-net', 'pace', 'possessions-poss', 'per-75-possessions'],
    ['adjusted-net-rating-adj-net-adj-em', 'strength-of-schedule-sos-and-strength-of-victory-sov', 'schedule-effect', 'net-rating-net'],
    ['four-factors', 'factor-points', 'effective-field-goal-percentage-efg', 'true-shooting-percentage-ts', 'usage-rate-usg'],
    ['fg-vs-league-shot-charts', 'square-bins-shot-charts', 'shooting-signature', 'shot-zones-shot-profile', 'points-over-expected-poe', 'inside-the-game-shot-quality-gravity-leverage'],
    ['impact-ratings-rapm-spm-bpm-boban', 'box-plus-minus-bpm', 'wins-above-replacement-war', 'season-impact-and-current-impact', 'season-impact-and-current-impact-wnba', 'depth-ladder', 'pie-player-impact-estimate'],
    ['on-off', 'plus-minus', 'lineup-rates-to-or-dr-3pa-rate-rim-rate', 'net-rating-net'],
    ['game-flow', 'stops-and-kills', 'garbage-time-basketball', 'situations', 'possession-breakdown', 'two-for-one-2-for-1'],
    ['expected-possession-value-epv-and-epv-added', 'win-probability-added-wpa', 'points-over-expected-poe'],
    ['play-style', 'play-style-wnba', 'play-types'],
    ['playoff-series', 'playoff-shift', 'tournament-run'],
];

const TERMS: readonly GlossaryEntry[] = [...generateGlossaryItems().values()].flat();

export const glossaryTerms = (): readonly GlossaryEntry[] => TERMS;
export const glossaryTerm = (slug: string | undefined): GlossaryEntry | undefined => TERMS.find((t) => t.slug === slug);
export const termPath = (entry: GlossaryEntry): string => `/glossary/${entry.slug}`;
export const termIndexed = (entry: GlossaryEntry): boolean => definitionText(entry.definition).length >= TERM_INDEX_MIN_CHARS;

/** A term page's link for this viewer, from its slug: under the reader's league header, keeping an admin's view and the
 * preview surface. Undefined while the flag is off for them: the caller links the term's anchor on the glossary instead. */
export function termPageHref(page: { locals: App.Locals; url: URL; originPathname?: string }): ((slug: string) => string) | undefined {
    if (!isFeatureEnabled(TERM_PAGES_FLAG, page.locals)) return undefined;
    return (slug) => keepPreviewSurface(carryAdminParams(sitePagePath(page.locals.league, `/glossary/${slug}`, page.locals), page.url.search), page.originPathname ?? page.url.pathname);
}

/** The listed terms of its families, in their order. */
export function relatedTerms(entry: GlossaryEntry, terms: readonly GlossaryEntry[] = TERMS): GlossaryEntry[] {
    const slugs = new Set(TERM_FAMILIES.filter((f) => f.includes(entry.slug)).flat());
    return [...slugs].filter((s) => s !== entry.slug).flatMap((s) => terms.find((t) => t.slug === s) ?? []);
}

export interface TermLink { title: string; path: string }

// the season leaderboards' columns the term explains, by the match that puts the "?" beside a column (METRIC_GLOSSARY_TERMS)
const explains = (entry: GlossaryEntry, column: string) => !!entry.sports?.includes('football')
    && METRIC_GLOSSARY_TERMS.find(([re]) => re.test(column))?.[1] === entry.term;
const metricsOf = (entry: GlossaryEntry) => METRIC_PAGES.filter((p) => explains(entry, p.metric));
// the player boards' consistency columns ('leaderboard-consistency' and its NFL twin), which have no metric page
const CONSISTENCY_COLUMNS = ['EPAplay_sd', 'EPAplay_p10', 'EPAplay_p90', 'boom_rate', 'bust_rate'];

/** The latest season's leaderboards with a column the term explains; a flagged board or column only for a viewer who has it. */
export function termBoards(entry: GlossaryEntry, league: FootballLeague, locals?: Parameters<typeof isFeatureEnabled>[1]): TermLink[] {
    const metrics = metricsOf(entry);
    const link = (title: string, path: string): TermLink => ({ title: `${METRIC_YEAR} ${title}`, path: leaguePath(league, `/year/${METRIC_YEAR}/${path}`) });
    const consistency = CONSISTENCY_COLUMNS.some((c) => explains(entry, c)) && isFeatureEnabled(league === 'nfl' ? 'nfl-leaderboard-consistency' : 'leaderboard-consistency', locals);
    const seasonBoards = METRIC_GROUPS.flatMap((g) => {
        const p = metrics.find((m) => m.group === g.id) ?? (consistency ? METRIC_PAGES.find((m) => m.group === g.id && m.kind === 'player') : undefined);
        return p ? [link(g.title, `${p.kind}s/${p.category}`)] : [];
    });
    const flagged = (league === 'nfl' ? NFL_FLAGGED_TEAM_CATEGORIES : CFB_FLAGGED_TEAM_CATEGORIES).flatMap(([category, flag]) => {
        const name = (PLUS_NFL_TEAM_BOARD_NAMES as Record<string, string>)[category];
        return name && isFeatureEnabled(flag, locals) && Object.keys(SDV_TEAM_METRIC_CATEGORIES[category] ?? {}).some((c) => explains(entry, c))
            ? [link(`Teams: ${name}`, `teams/${category}`)] : [];
    });
    return [...seasonBoards, ...flagged];
}
/** The metric pages ('metric-pages') of those columns. */
export const termMetricLinks = (entry: GlossaryEntry, league: FootballLeague): TermLink[] =>
    metricsOf(entry).map((p) => ({ title: p.name, path: metricPagePath(league, p.slug) }));

/** A definition's links into the glossary page ("#glossary-section-E"), from a page that is not it. */
export const fromGlossary = (html: string, glossary: string): string => html.replace(/href=(['"])#/g, `href=$1${glossary}#`);

/** The definition as a search result's 155 characters, without a leading "(From ...)": whole sentences when they fit. */
export function termDescription(entry: GlossaryEntry): string {
    const body = definitionText(entry.definition).replace(/^\([^)]*\)\s*/, '');
    const text = body.charAt(0).toUpperCase() + body.slice(1);
    if (text.length <= 155) return text;
    const cut = text.slice(0, 152);
    const stop = cut.lastIndexOf('. ');
    return stop >= 60 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:(]+$/, '')}...`;
}
