/**
 * Structured-data builders. Pure functions returning schema.org objects, so
 * every page emits JSON-LD from one place and the tests can assert the shape
 * without rendering a page.
 *
 * Why this exists: measured 2026-08-29, the site carried ZERO structured data,
 * and the leaderboard pages that should rank for "cfb epa per play" did not
 * contain the words "EPA", "expected points" or "per play" anywhere in their
 * visible text. Google cannot match a query to a page that never says it.
 */

import type { PageBreadcrumb } from "../layouts/GenericPage.astro";
import { LEAGUES, leaguePath, weekLabel, type League } from "./league";

export const ORIGIN = 'https://gameonpaper.com';

/** the sport noun the copy uses; cfb is the historical default so existing text is unchanged */
const sportNoun = (league?: League) => (league === 'nfl' ? 'NFL' : 'college football');

export function breadcrumbListJsonLd(crumbs: PageBreadcrumb[]) {
    const items = crumbs.filter((c) => c.url);
    if (items.length === 0) return null;
    return {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: items.map((c, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name: c.title,
            item: new URL(c.url as string, ORIGIN).href,
        })),
    };
}

export interface Term {
    term: string; definition: string; source?: string;
    /** a fixed deep-link id, for an entry whose name another entry shares (the football and the basketball
     *  "Garbage time"): it keeps its own anchor whatever order the list comes in, never a "-2" */
    slug?: string;
}

/**
 * Deep-link id for one glossary term: "Successful play / Success Rate" -> "successful-play-success-rate".
 * Diacritics fold to their base letter ("Élan" -> "elan"); anything else outside a-z0-9 joins with a
 * hyphen, so on its own this can collide ("C++" and "C#" are both "c") or come out empty. The page and
 * its structured data resolve a whole list with termSlugs(), which is what a deep link has to match.
 */
export function termSlug(term: string): string {
    return term.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * One unique, non-empty slug per entry of a list, in list order: a collision takes "-2", "-3", ...;
 * an empty slug becomes "term-<position>". Keyed by the entry itself, so two entries that share a
 * name still get their own slugs. The glossary page ids and the DefinedTermSet both read this map,
 * so every entry's deep link lands on its own definition.
 */
export function termSlugs(terms: Term[]): Map<Term, string> {
    const out = new Map<Term, string>();
    const used = new Set<string>();
    terms.forEach((t, i) => {
        const base = t.slug || termSlug(t.term) || `term-${i + 1}`;
        let slug = base;
        for (let k = 2; used.has(slug); k++) slug = `${base}-${k}`;
        used.add(slug);
        out.set(t, slug);
    });
    return out;
}

/** Link to one entry on the single glossary page (#226: the glossary is every definition's home; 'glossary-term-pages' adds a page per term, utils/glossaryTerms.ts), resolved against the list it sits in. */
export function glossaryHref(entry: Term, terms: Term[]): string {
    return `/glossary/#${termSlugs(terms).get(entry) ?? termSlug(entry.term)}`;
}

// A tag, with quoted attribute values allowed to contain ">" (`<a title="1 > 0">`).
const TAG_BODY = String.raw`(?:"[^"]*"|'[^']*'|[^'">])*`;
const BLOCK_TAG = new RegExp(String.raw`<\/?(?:br|p|div|li|ul|ol|tr|td|th|table|thead|tbody|h[1-6])\b${TAG_BODY}>`, 'gi');
const ANY_TAG = new RegExp(`<${TAG_BODY}>`, 'g');
const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', times: '×', minus: '−', plusmn: '±', divide: '÷' };

/**
 * A definition's authored HTML as text: a block boundary (a cell, a row, a break, a list item)
 * separates words, an inline tag does not, so "<b>D</b>ownfield" stays "Downfield". Entities
 * are decoded after the tags go, so an authored `&lt;0 yds` reads `<0 yds` and is not a tag.
 */
export function definitionText(html: string): string {
    return html
        .replace(BLOCK_TAG, ' ')
        .replace(ANY_TAG, '')
        .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (m, dec, hex, name) =>
            dec ? String.fromCodePoint(Number(dec))
                : hex ? String.fromCodePoint(parseInt(hex, 16))
                : NAMED_ENTITIES[name.toLowerCase()] ?? m)
        .replace(/\s+/g, ' ')
        .trim();
}

/** One term's own page: the same node as its entry in the glossary's set (`@id`), at the page's address. */
export function definedTermJsonLd(entry: Term & { slug: string }, path: string) {
    const set = `${ORIGIN}/glossary/`;
    return {
        '@context': 'https://schema.org',
        '@type': 'DefinedTerm',
        '@id': `${set}#${entry.slug}`,
        url: new URL(path, ORIGIN).href,
        name: entry.term,
        description: definitionText(entry.definition),
        inDefinedTermSet: set,
    };
}

/** The glossary as a DefinedTermSet -- the featured-snippet shape for "what is EPA". */
/** `name`: the glossary's name (its heading), which says the sports it covers */
export function definedTermSetJsonLd(terms: Term[], pageUrl: string, name = 'College Football Advanced Stats Glossary') {
    const url = new URL(pageUrl, ORIGIN).href;
    const slugs = termSlugs(terms);
    return {
        '@context': 'https://schema.org',
        '@type': 'DefinedTermSet',
        '@id': url,
        name,
        url,
        hasDefinedTerm: terms.map((t) => ({
            '@type': 'DefinedTerm',
            '@id': `${url}#${slugs.get(t)}`,
            url: `${url}#${slugs.get(t)}`,
            name: t.term,
            // definitions are authored HTML (links, a table); structured data wants text
            description: definitionText(t.definition),
            inDefinedTermSet: url,
        })),
    };
}

export interface DatasetSpec {
    name: string;
    description: string;
    url: string;
    /** one season, or an ISO interval ("2019/2024") for a table that pools seasons; omitted when unknown */
    season?: number | string;
    variables: string[];
    league?: League;
}

/** A season leaderboard as a Dataset so the table is discoverable as data, not just a page. */
export function datasetJsonLd(spec: DatasetSpec) {
    const url = new URL(spec.url, ORIGIN).href;
    return {
        '@context': 'https://schema.org',
        '@type': 'Dataset',
        name: spec.name,
        description: spec.description,
        url,
        ...(spec.season !== undefined ? { temporalCoverage: `${spec.season}` } : {}),
        keywords: [sportNoun(spec.league), 'EPA', 'expected points added', 'EPA per play', 'success rate', 'advanced stats'],
        creator: { '@type': 'Organization', name: 'Game on Paper', url: ORIGIN },
        isAccessibleForFree: true,
        variableMeasured: spec.variables.map((v) => ({ '@type': 'PropertyValue', name: v })),
    };
}

/** The CSS class of the block a Plus teaser stands in for the rest of a board (components/plus/PlusTeaser.astro). */
export const PLUS_GATED_CLASS = 'plus-gated';

/**
 * A page's JSON-LD as a Plus teaser serves it ('plus-teasers'): Google's paywalled-content markup, the page not free and
 * the Plus card's block named as the part held back, so the shorter page a crawler gets reads as a paywall, not cloaking.
 * Google reads that markup on CreativeWork and a short list of its subtypes, which leaves Dataset out, so the page is both
 * (developers.google.com/search/docs/appearance/structured-data/paywalled-content, read 2026-12-26).
 */
export function plusTeaserJsonLd<T extends { '@type': string }>(ld: T): Omit<T, '@type'> & { '@type': string[]; isAccessibleForFree: false; hasPart: object } {
    return {
        ...ld,
        '@type': [ld['@type'], 'CreativeWork'],
        isAccessibleForFree: false,
        hasPart: { '@type': 'WebPageElement', isAccessibleForFree: false, cssSelector: `.${PLUS_GATED_CLASS}` },
    };
}

export interface GameSpec {
    id: string | number;
    /** which league's URL space and copy; cfb when absent */
    league?: League;
    /** rendered (lowercased) names, as the site shows them */
    away: string;
    home: string;
    /** schema.org names -- the real display names, never the lowercased slug */
    awayName?: string;
    homeName?: string;
    awayId?: string | number;
    homeId?: string | number;
    awayScore?: string | number;
    homeScore?: string | number;
    /** ISO kickoff */
    date: string;
    season: number;
    week?: number;
    /** ESPN gameNote, e.g. "Peach Bowl" -- replaces "Week N" when present */
    note?: string;
    neutralSite?: boolean;
    /** final or in progress: scores are meaningful */
    hasScore: boolean;
    /** ESPN status description ("Final", "Postponed", "Canceled") */
    statusDescription?: string;
    /** real venue, when known -- emitted as the schema.org Place */
    venueName?: string;
    venueCity?: string;
    venueRegion?: string;
    venueCountry?: string;
}

/**
 * schema.org EventStatusType has no "completed" or "in progress" value -- a played
 * game is still EventScheduled. Only cancellations and postponements differ.
 */
export function eventStatus(statusDescription?: string): string {
    const s = (statusDescription ?? '').toLowerCase();
    if (s.includes('cancel')) return 'https://schema.org/EventCancelled';
    if (s.includes('postpone')) return 'https://schema.org/EventPostponed';
    return 'https://schema.org/EventScheduled';
}

/** "Week 3 2025" or "Peach Bowl 2025" -- what the page is about beyond the two teams. */
export function gameContext(g: Pick<GameSpec, 'season' | 'week' | 'note'>): string {
    const label = g.note?.trim() || (g.week ? `Week ${g.week}` : '');
    if (!label) return `${g.season}`;
    // an ESPN note can already carry the year ("2025 CFP Semifinal"); don't say it twice
    return label.includes(`${g.season}`) ? label : `${label} ${g.season}`;
}

export function gameTitle(g: GameSpec): string {
    const matchup = g.hasScore ? `${g.away} ${g.awayScore}, ${g.home} ${g.homeScore}` : `${g.away} vs ${g.home}`;
    const what = g.hasScore ? 'EPA & advanced box score' : 'preview: win probability & EPA matchup';
    return `${matchup} | ${gameContext(g)} ${what} | Game on Paper`;
}

export function gameDescription(g: GameSpec): string {
    const when = new Date(g.date);
    const day = isNaN(when.getTime()) ? '' : ` on ${when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}`;
    const sport = sportNoun(g.league);
    if (g.hasScore) {
        return `${g.away} ${g.awayScore}, ${g.home} ${g.homeScore}${day}: ${sport} advanced box score with EPA per play, success rate, explosiveness, win probability chart, drives and every play.`;
    }
    return `${g.away} vs ${g.home}${day}: ${sport} matchup preview with win probability, EPA per play, success rate and explosiveness for both teams, plus series history.`;
}

/** A game as a SportsEvent -- the only schema.org type Google shows sports rich results for. */
export function sportsEventJsonLd(g: GameSpec) {
    const team = (name: string | undefined, fallback: string, id: string | number | undefined) => ({
        '@type': 'SportsTeam',
        name: name || fallback,
        sport: 'American football',
        ...(id != null ? { url: new URL(leaguePath(g.league, `/team/${id}`), ORIGIN).href } : {}),
    });
    const url = new URL(leaguePath(g.league, `/game/${g.id}`), ORIGIN).href;
    const home = team(g.homeName, g.home, g.homeId);
    const away = team(g.awayName, g.away, g.awayId);
    return {
        '@context': 'https://schema.org',
        '@type': 'SportsEvent',
        '@id': url,
        url,
        name: `${away.name} at ${home.name}`,
        description: gameDescription(g),
        sport: 'American football',
        startDate: g.date,
        eventStatus: eventStatus(g.statusDescription),
        eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
        ...(g.venueName
        ? { location: { '@type': 'Place', name: g.venueName, ...(g.venueCity || g.venueRegion || g.venueCountry ? { address: { '@type': 'PostalAddress', ...(g.venueCity ? { addressLocality: g.venueCity } : {}), ...(g.venueRegion ? { addressRegion: g.venueRegion } : {}), ...(g.venueCountry ? { addressCountry: g.venueCountry } : {}) } } : {}) } }
        : g.neutralSite ? {} : { location: { '@type': 'Place', name: `${home.name} home field` } }),
        homeTeam: home,
        awayTeam: away,
        competitor: [away, home],
        organizer: { '@type': 'SportsOrganization', name: g.league === 'nfl' ? 'NFL' : 'NCAA' },
        ...(g.hasScore ? { subjectOf: { '@type': 'Dataset', name: `${away.name} ${g.awayScore}, ${home.name} ${g.homeScore} advanced box score`, url, keywords: [sportNoun(g.league), 'EPA per play', 'success rate', 'win probability'] } } : {}),
    };
}

export function websiteJsonLd(league: League = 'cfb') {
    return {
        '@context': 'https://schema.org',
        '@type': 'WebSite',
        name: 'Game on Paper',
        alternateName: 'GameOnPaper.com',
        url: ORIGIN,
        description: league === 'nfl'
            ? 'NFL advanced analytics: EPA per play, success rate, win probability and advanced box scores for every game.'
            : 'College football advanced analytics: EPA per play, success rate, win probability and advanced box scores for every FBS game.',
        publisher: { '@type': 'Organization', name: 'Game on Paper', url: ORIGIN, sameAs: ['https://bsky.app/profile/gameonpaper.com', 'https://x.com/gameonpaper'] },
    };
}

/**
 * Serialise for a <script type="application/ld+json"> body. Escapes `</` so
 * a definition containing "</script>" cannot break out of the tag -- the
 * glossary text is authored data, but the rule is the same as any inline JSON.
 */
export function jsonLdScript(objs: (object | null)[]): string {
    const live = objs.filter((o): o is object => !!o);
    if (live.length === 0) return '';
    const body = live.length === 1 ? live[0] : live;
    // every "<" escaped, not just "</": a "<!--" in a name would otherwise put the script element in its escaped
    // state, and its real </script> would no longer close it (the rest of the page swallowed)
    return JSON.stringify(body).replace(/</g, '\\u003c');
}

/** "College Football" / "NFL" and "FBS" / "NFL" -- the copy below is written once for both leagues. */
const sportTitle = (l?: League) => (l === 'nfl' ? 'NFL' : 'College Football');
const poolNoun = (l?: League) => (l === 'nfl' ? 'NFL' : 'FBS');

type LeaderboardCopy = { h1: (s: number, l?: League) => string; title: (s: number, l?: League) => string; description: (s: number, l?: League) => string; intro: string };

/** Copy for the team-leaderboard categories. The words here are the words people search. */
export const LEADERBOARD_COPY: Record<string, LeaderboardCopy> = {
    offensive: {
        h1: (s, l) => `${s} ${sportTitle(l)} Offensive EPA per Play Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Offensive Rankings: EPA per Play, Success Rate | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} offense in ${s} ranked by adjusted EPA per play, with success rate, explosiveness and havoc allowed. Sortable, updated after every game.`,
        intro: 'Offensive EPA per play is the average number of expected points an offense adds on each snap, given down, distance, and field position. Adjusted EPA/play corrects for opponent strength, so it is the fairest single number for how good an offense really is.',
    },
    defensive: {
        h1: (s, l) => `${s} ${sportTitle(l)} Defensive EPA per Play Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Defensive Rankings: EPA/Play Allowed, Success Rate | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} defense in ${s} ranked by adjusted EPA per play allowed, with success rate, explosiveness and havoc rate. Sortable, updated after every game.`,
        intro: 'Defensive EPA per play is the average number of expected points a defense allows on each snap -- lower (more negative) is better. Adjusted EPA/play corrects for opponent strength.',
    },
    differential: {
        h1: (s, l) => `${s} ${sportTitle(l)} Team Rankings by Net EPA per Play`,
        title: (s, l) => `${s} ${sportTitle(l)} Advanced Stats: Net EPA per Play Team Rankings | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} ranked by net adjusted EPA per play (offense minus defense), with success rate margin and explosiveness. The advanced-stats power ranking, updated after every game.`,
        intro: 'Net EPA per play is a team\'s offensive EPA per play minus the EPA per play its defense allows -- the single best play-by-play measure of how much better a team is than its opponents. The adjusted version corrects for opponent strength.',
    },
    // the rbsdm.com parity categories: public for the NFL; the college Fourth Downs and Luck boards are behind their own flags
    tendencies: {
        h1: (s, l) => `${s} ${sportTitle(l)} Pass Rate Over Expected`,
        title: (s, l) => `${s} ${sportTitle(l)} Pass Rate Over Expected and Neutral-Situation Pass Rate | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} offense in ${s} by pass rate, expected pass rate and pass rate over expected, overall and in neutral situations (early downs, competitive score, outside two minutes), plus series conversion rate for the offense and the defense.`,
        intro: 'Pass rate over expected compares how often an offense throws with how often a model says an average team would throw from the same down, distance, field position, score and clock. Positive means pass-heavy for the situation. Series conversion rate is the share of sets of downs that end in a first down or touchdown.',
    },
    'fourth-downs': {
        h1: (s, l) => `${s} ${sportTitle(l)} Fourth Down Decisions`,
        title: (s, l) => `${s} ${sportTitle(l)} Fourth Down Aggressiveness: Go Rate vs the Model | Game on Paper`,
        // the college board ('cfb-fourth-downs') reads other columns: no gap column and no boost, but agreement, conversions and WP left
        description: (s, l) => l === 'nfl'
            ? `Every ${poolNoun(l)} team in ${s} by fourth-down go rate, the go rate the win-probability model recommends, the gap between them, and the average boost of going when the model says go.`
            : `Every ${poolNoun(l)} team in ${s} by fourth-down go rate, the go rate the win-probability model recommends, agreement with the model, conversion rate, and win probability left on the field.`,
        intro: 'On every fourth down the model compares the win probability of going for it, kicking and punting. Go rate over expected is how often a team goes minus how often the model would; boost is the average win-probability edge of going on the plays where going was recommended.',
    },
    luck: {
        h1: (s, l) => `${s} ${sportTitle(l)} Luck: Fumble Recoveries and Opponent Field Goals`,
        title: (s, l) => `${s} ${sportTitle(l)} Luck Rankings: Fumble Recovery Rate, Opponent FG% | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} by the share of its own fumbles it recovered, the share of opponent fumbles it recovered, and its opponents' field-goal percentage.`,
        intro: 'Who recovers a loose ball and whether the other kicker misses are close to coin flips over a season. Teams far from the middle here have been lucky or unlucky in ways that tend not to persist.',
    },
    // both leagues, behind 'nfl-turnover-luck' and 'cfb-turnover-luck' (a Plus board while 'gop-plus' is on)
    'turnover-luck': {
        h1: (s, l) => `${s} ${sportTitle(l)} Turnover Luck Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Turnover Luck: Giveaways and Takeaways vs Expected | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} by giveaways and takeaways per game, the counts a model expects from the plays each offense and defense ran, and the turnover luck between them.`,
        intro: 'Turnovers swing games, and a large share of them comes down to bounces. Expected turnovers count what an average team would give away or take away on the same plays; turnover luck is the gap, and it tends not to last.',
    },
    // both leagues, behind 'nfl-situational' and 'cfb-situational' (a Plus board while 'gop-plus' is on)
    situational: {
        h1: (s, l) => `${s} ${sportTitle(l)} Situational Rankings: Early Downs, Third Downs, Red Zone`,
        title: (s, l) => `${s} ${sportTitle(l)} Situational Efficiency: Early-Down EPA, Third Down and Red Zone Success | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} offense and defense in ${s} by EPA per play on early downs, success rate and distance to go on third down, and success rate in the red zone.`,
        intro: 'Early downs set up everything else: an offense that wins first and second down faces shorter third downs. Third-down and red-zone success are where drives are finished or lost.',
    },
    // behind 'cfb-drive-efficiency' and 'nfl-drive-efficiency' (the NFL has no adjusted drive rating yet)
    'drive-efficiency': {
        h1: (s, l) => `${s} ${sportTitle(l)} Drive Efficiency Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Drive Efficiency: Points per Drive${l === 'nfl' ? ', Drives per Game' : ', Adjusted EPA per Drive'} | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} by points per drive for and against, ${l === 'nfl' ? '' : 'opponent-adjusted EPA per drive, '}drives per game and the strength of the offenses and defenses it faced.`,
        intro: 'Points per drive counts what each possession produced. Adjusted EPA per drive values every drive by the expected points it added and corrects for opponent and home field, and the strength-faced columns show how hard the schedule was on each side of the ball.',
    },
    // behind 'special-teams-board', both leagues
    'special-teams': {
        h1: (s, l) => `${s} ${sportTitle(l)} Special Teams Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Special Teams Rankings: Punting, Kickoffs, Returns, Field Goals | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} by special teams EPA per game, with EPA per punt, kickoff, punt return and kick return and field goal percentage over expected.`,
        intro: 'Special teams EPA is the expected points a team\'s punts, kickoffs and returns added compared with an average team\'s. Field goals are graded on their own, against a model\'s chance of making each kick.',
    },
    // behind 'cfb-defense-vs-position' (college) and 'nfl-defense-vs-position'
    'position-defense': {
        h1: (s, l) => `${s} ${sportTitle(l)} Position Defense Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Position Defense: EPA Allowed to QBs, RBs, WRs and TEs | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} defense in ${s} by what opposing quarterbacks, running backs, wide receivers and tight ends produced against it: EPA per play, success rate and yards per carry or target allowed.`,
        intro: 'A defense can be stout against the run and leak to tight ends. Each column is one position group, so a team\'s row shows where opponents found room and where they did not.',
    },
    // behind 'cfb-deserved-wins' (college) and 'nfl-deserved-wins'
    'deserved-wins': {
        h1: (s, l) => `${s} ${sportTitle(l)} Deserved Wins and Luck Rankings`,
        title: (s, l) => `${s} ${sportTitle(l)} Deserved Wins (Model Estimate) and Luck | Game on Paper`,
        description: (s, l) => `Every ${poolNoun(l)} team in ${s} by how many more or fewer games it won than a model estimates its play in each game deserved, from the Deserved Win % of every ${l === 'nfl' ? 'regular-season game it played' : 'game it played'}.`,
        intro: "Deserved wins add up a model's read of who played better in each game. A team that won more often than the model expects is on the lucky side; one that won less, the unlucky side.",
    },
};

/** The shared team-leaderboard categories every league has; per-league extras live in utils/league.ts. */
export const LEADERBOARD_CATEGORIES = ['offensive', 'defensive', 'differential'];

/** Copy for the three player-leaderboard categories. Same shape as LEADERBOARD_COPY, minus intro. */
export const PLAYER_LEADERBOARD_COPY: Record<string, Omit<LeaderboardCopy, 'intro'>> = {
    passing: {
        h1: (s) => `${s} Passing EPA per Play Leaders`,
        title: (s, l) => `${s} ${sportTitle(l)} Passing EPA per Play Leaders | Game on Paper`,
        description: (s, l) => `${s} ${poolNoun(l)} quarterbacks ranked by EPA per play (dropback), with total EPA, success rate, explosiveness and yards per attempt. Sortable, updated after every game.`,
    },
    rushing: {
        h1: (s) => `${s} Rushing EPA per Play Leaders`,
        title: (s, l) => `${s} ${sportTitle(l)} Rushing EPA per Play Leaders | Game on Paper`,
        description: (s, l) => `${s} ${poolNoun(l)} rushers ranked by EPA per play (carry), with total EPA, success rate, explosiveness and yards per carry. Sortable, updated after every game.`,
    },
    receiving: {
        h1: (s) => `${s} Receiving EPA per Play Leaders`,
        title: (s, l) => `${s} ${sportTitle(l)} Receiving EPA per Play Leaders | Game on Paper`,
        description: (s, l) => `${s} ${poolNoun(l)} receivers ranked by EPA per play (target), with total EPA, success rate, explosiveness and yards per target. Sortable, updated after every game.`,
    },
};

export const PLAYER_LEADERBOARD_CATEGORIES = Object.keys(PLAYER_LEADERBOARD_COPY);

/** Copy for a college week board (?week=N, 'weekly-leaders'). It follows ?sort= across every week metric (the Week
 * select carries the board's sort; the scoreboard's link sorts by total EPA), so none of its copy names a metric. */
export const playerWeekCopy = (category: string, w: number): Omit<LeaderboardCopy, 'intro'> => {
    const c = category.charAt(0).toUpperCase() + category.slice(1);
    return {
        h1: (s) => `${s} ${c} Leaders, Week ${w}`,
        title: (s, l) => `${s} ${sportTitle(l)} ${c} Leaders, Week ${w} | Game on Paper`,
        // the per-play column's own unit (weeklyLeaders WEEKLY_METRICS: EPA/DB, EPA/Rush, EPA/Tgt)
        description: (s, l) => `The best ${poolNoun(l)} ${category} games of week ${w} of the ${s} season, each with its stat line, total EPA, EPA per ${({ passing: 'dropback', rushing: 'carry', receiving: 'target' } as Record<string, string>)[category] ?? 'play'} and success rate.`,
    };
};

/** Copy for the all-time player boards (S17): `first`/`last` are the span the board covers. */
export const playerAllTimeCopy = (category: string, l: League | undefined, first: number, last: number) => {
    const c = category.charAt(0).toUpperCase() + category.slice(1);
    return {
        h1: `All-Time ${c} Leaders`,
        title: `All-Time ${sportTitle(l)} ${c} Leaders, ${first} to ${last} | Game on Paper`,
        description: `The top 100 ${poolNoun(l)} ${category} seasons from ${first} to ${last}, each qualified in its own season, ranked by total EPA, EPA per play, success rate and yards.`,
    };
};

/**
 * Copy for the head-coach boards. `season` is null on the careers page, which
 * pools every season a coach has led. The words here are the words people
 * search: "head coach", the league, "fourth down", "pace", "pass rate".
 */
type CoachBoardCopy = {
    h1: (season: number | null, l?: League) => string;
    title: (season: number | null, l?: League) => string;
    description: (season: number | null, l?: League) => string;
    intro: string;
    /** the schema.org variableMeasured names */
    variables: string[];
};

const coachScope = (s: number | null, l?: League) => (s === null ? `${sportTitle(l)} Head Coach Career` : `${s} ${sportTitle(l)} Head Coach`);
const coachPool = (s: number | null, l?: League) => (s === null ? `every ${poolNoun(l)} head coach across every season we have` : `every ${poolNoun(l)} head coach in ${s}`);

export const COACH_BOARD_COPY: Record<string, CoachBoardCopy> = {
    pace: {
        h1: (s, l) => `${coachScope(s, l)} Pace: Seconds per Play`,
        title: (s, l) => `${coachScope(s, l)} Pace Rankings: Seconds per Play, Plays per Game | Game on Paper`,
        description: (s, l) => `How fast ${coachPool(s, l)} plays: seconds of game clock per offensive play, situation-neutral pace, plays per game and plays per drive. Sortable head coach tendencies.`,
        intro: 'Seconds per play is game clock elapsed per offensive play, over drives with a usable clock. It is game clock, not time between snaps: an incompletion stops the clock, so a pass-heavy offense reads faster. Situation-neutral pace drops the two-minute drill and blowouts, where the score dictates the tempo.',
        variables: ['seconds per play', 'situation-neutral seconds per play', 'plays per game', 'plays per drive'],
    },
    tendencies: {
        h1: (s, l) => `${coachScope(s, l)} Run/Pass Tendencies: Situation-Neutral Pass Rate`,
        title: (s, l) => `${coachScope(s, l)} Pass Rate by Down, Score and Situation | Game on Paper`,
        description: (s, l) => `The run/pass balance of ${coachPool(s, l)}: situation-neutral pass rate, early-down pass rate, pass rate by down and while leading, tied or trailing. Sortable head coach tendencies.`,
        intro: 'Situation-neutral pass rate counts only snaps where the game is still in the balance (win probability between 20% and 80%, in regulation, outside the last two minutes of a half), so it reflects the head coach\'s philosophy instead of the scoreboard. The down and score splits show where that balance moves.',
        variables: ['pass rate', 'situation-neutral pass rate', 'early-down pass rate', 'pass rate by down'],
    },
    splits: {
        h1: (s, l) => `${coachScope(s, l)} Run/Pass Splits: EPA per Rush and per Pass`,
        title: (s, l) => `${coachScope(s, l)} Rushing and Passing Splits: EPA, Success Rate | Game on Paper`,
        description: (s, l) => `The offense under ${coachPool(s, l)}, split by play type: EPA, success rate and yards per rush and per dropback, and the pass rate on standard and passing downs.`,
        intro: 'A pass is a dropback: an attempt or a sack. These are the raw team numbers credited to the head coach for the games he coached.',
        variables: ['EPA per rush', 'EPA per pass', 'rushing success rate', 'passing success rate', 'yards per rush', 'yards per pass'],
    },
    efficiency: {
        h1: (s, l) => `${coachScope(s, l)} Offensive Efficiency: EPA per Play`,
        title: (s, l) => `${coachScope(s, l)} Efficiency Rankings: EPA per Play, Success Rate | Game on Paper`,
        description: (s, l) => `The offense under ${coachPool(s, l)} ranked by EPA per play, with success rate, explosive-play rate, yards per play, third-down conversion over expected and points per drive.`,
        intro: 'EPA per play is the average number of expected points an offense adds on each snap given down, distance and field position; success rate is the share of snaps that add any. These are the raw team numbers credited to the head coach for the games he coached, not adjusted for opponent.',
        variables: ['EPA per play', 'success rate', 'explosive-play rate', 'yards per play', 'third-down conversion over expected', 'points per drive'],
    },
    scoring: {
        h1: (s, l) => `${coachScope(s, l)} Scoring: Red Zone and Scoring Opportunities`,
        title: (s, l) => `${coachScope(s, l)} Red Zone and Scoring Opportunity Rankings | Game on Paper`,
        description: (s, l) => `How ${coachPool(s, l)} finishes drives: red-zone touchdown rate and points per trip, scoring-opportunity conversion inside the 40, and the scripted drives (a team\'s first two of each half) against the rest.`,
        intro: 'A scoring opportunity is a drive with a snap inside the opponent\'s 40, a wider net than the red zone that catches field-goal range too. Scripted drives are a team\'s first two drives of each half, the ones a head coach plans in the week; the unscripted columns are every drive after.',
        variables: ['red-zone touchdown rate', 'red-zone points per trip', 'scoring-opportunity touchdown rate', 'scripted drive EPA per play'],
    },
    'fourth-downs': {
        h1: (s, l) => `${coachScope(s, l)} Fourth Down Decisions: Go Rate and Model Agreement`,
        title: (s, l) => `${coachScope(s, l)} Fourth Down Aggressiveness: Go Rate vs the Model | Game on Paper`,
        description: (s, l) => `Fourth down decisions by ${coachPool(s, l)}: go rate, agreement with the win-probability model, go rate when the model says go or kick, conversion rate, and win probability left on the field per decision.`,
        intro: 'On every fourth down the model compares the win probability of going for it, kicking a field goal and punting. Agreement rate is how often the head coach made the model\'s exact call (go, field goal or punt). Win probability left on the field is the gap between the model\'s pick and the option the coach chose, summed over the decisions that went against the model, so a lower number is better.',
        variables: ['fourth-down go rate', 'fourth-down agreement rate', 'go rate when the model says go', 'fourth-down conversion rate', 'win probability left on the field'],
    },
    defense: {
        h1: (s, l) => `${coachScope(s, l)} Defense: EPA per Play Allowed`,
        title: (s, l) => `${coachScope(s, l)} Defensive Rankings: EPA per Play and Success Rate Allowed | Game on Paper`,
        description: (s, l) => `What the defense allowed under ${coachPool(s, l)}: EPA per play, success rate, explosive-play rate, third-down conversions, red-zone touchdowns and points per drive allowed. Lower is better.`,
        intro: 'Every column here is what opposing offenses did against the head coach\'s defense, so lower is better throughout. As with the offensive boards, the numbers are raw and cover the games he coached.',
        variables: ['EPA per play allowed', 'success rate allowed', 'explosive-play rate allowed', 'third-down conversion rate allowed', 'points per drive allowed'],
    },
    situations: {
        h1: (s, l) => `${coachScope(s, l)} Situations: Record After a Bye, in Openers and One-Score Games`,
        title: (s, l) => `${coachScope(s, l)} Situational Records: One-Score Games, After a Bye | Game on Paper`,
        description: (s, l) => `How ${coachPool(s, l)} does when it matters: games and win rate after a bye, in season openers, in one-score games${l === 'nfl' ? '' : ' and against ranked opponents'}.`,
        intro: 'After a bye is a regular-season game played at least 12 days after the team\'s previous one; an opener is the team\'s first regular-season game; a one-score game was decided by 8 points or fewer. In college, a ranked opponent is one ranked at kickoff. A rate is blank when the coach has no such game.',
        variables: ['win rate after a bye', 'season opener win rate', 'one-score game win rate'],
    },
};

/** Metrics an individual player page publishes, for its Dataset JSON-LD. */
export const PLAYER_PAGE_VARIABLES = [
    'EPA per play', 'success rate', 'total EPA', 'plays', 'percentile', 'rank',
];

export interface PlayerPageSpec {
    name: string;
    position?: string | null;
    team?: string | null;
    /** the season the page shows, or null for the career view */
    season: number | null;
    league?: League;
}

/**
 * A football schedule page's title. One week: "College Football Week 5 Schedule & Scores, 2026", or the round of an NFL
 * postseason ("NFL Wild Card Schedule & Scores, 2025"). Without `week` (/year/2026/type/2) the part of the season, and
 * without `seasontype` too (/year/2026) the season alone. College postseason weeks have no names (weekLabel), so they
 * all read "Postseason".
 */
export function scheduleTitle(p: { league: League; season: number; seasontype?: number; week?: number }): string {
    const phase = p.seasontype === 1 ? 'Preseason' : p.seasontype === 3 ? 'Postseason' : 'Regular Season';
    const when = p.seasontype === undefined ? ''
        : p.week === undefined ? phase
            : p.seasontype === 1 ? `Preseason Week ${p.week}`
                : weekLabel(p.league, p.week, p.seasontype === 3 ? 'postseason' : 'regular', p.season);
    return `${[LEAGUES[p.league].name, when].filter(Boolean).join(' ')} Schedule & Scores, ${p.season} | Game on Paper`;
}

export function playerTitle(p: PlayerPageSpec): string {
    const who = [p.position, p.name].filter(Boolean).join(' ');
    if (p.season === null) {
        return `${who} Career Stats: EPA per Play & Season Log | Game on Paper`;
    }
    return `${who} ${p.season} Stats: EPA per Play & Game Log | Game on Paper`;
}

export function playerDescription(p: PlayerPageSpec): string {
    const where = p.team ? ` with ${p.team}` : '';
    if (p.season === null) {
        return `${p.name}'s ${sportNoun(p.league)} career${where}: season-by-season EPA per play, success rate and percentile ranks from Game on Paper.`;
    }
    return `${p.name}'s ${p.season} ${sportNoun(p.league)} season${where}: EPA per play, success rate, percentile ranks, a full game log, and situational splits from Game on Paper.`;
}

// ---------------------------------------------------------------- indexing

/**
 * Keep a response out of search results: `X-Robots-Tag: noindex`, a header, so it needs no layout
 * prop, reaches every page a route renders (the 404 it may become included) and is cached with it.
 * Links on the page are still followed. A noindexed URL must not be listed in a sitemap.
 */
export function setNoindex(Astro: { response: { headers: Headers } }): void {
    Astro.response.headers.set('X-Robots-Tag', 'noindex');
}

/**
 * The first college football season whose game pages are indexed (owner's call, 2026-12-02): the
 * 2004-2009 games are an archive, and every crawl of an uncached one costs a full model run (robots.txt's
 * note). robots.txt cannot Disallow them -- /game/<id> carries no season -- so the game route sends
 * noindex instead. NFL games are not covered.
 */
export const CFB_INDEXED_GAMES_FROM = 2010;

/**
 * A basketball player's past season on fewer field-goal attempts than this is thin: a hex chart of a few
 * shots and splits with nothing in them. It is noindex, and the player sitemap leaves it out, both from
 * the same `shot_season_players` rows (seasonFga, isThinPlayerSeason), so no player sitemap URL is a
 * noindex page. (The team sitemap is another matter: /sitemap.xml lists a college member's bare team page,
 * which is noindex while its season has no shots linked.)
 */
export const THIN_PLAYER_FGA = 10;

/**
 * Each player's season field-goal attempts from `shot_season_players` rows: the larger of his charted shots
 * (`attempts`, a traded player's teams summed) and his box-score attempts (`fga_total`), so a season whose
 * games were mostly uncharted (college 2019: hundreds of rotation players under 10 charted shots) is not
 * thin for it.
 */
export function seasonFga(rows: { person_id: number | string | null; attempts: number | null; fga_total?: number | null }[]): Map<string, number> {
    const charted = new Map<string, number>();
    const box = new Map<string, number>();
    for (const r of rows) {
        if (r.person_id === null || r.person_id === undefined) continue;
        const id = String(r.person_id);
        charted.set(id, (charted.get(id) ?? 0) + (Number(r.attempts) || 0));
        box.set(id, Math.max(box.get(id) ?? 0, Number(r.fga_total) || 0));
    }
    return new Map([...charted].map(([id, n]) => [id, Math.max(n, box.get(id) ?? 0)]));
}

/**
 * Whether a player's season page is thin: noindex, and out of the player sitemap. Past seasons only: the
 * current season's page is the player's bare URL, every player starts a season under the line, and a
 * noindex there would drop his main page from search for weeks.
 */
export function isThinPlayerSeason(fga: number, season: number, current: number): boolean {
    return season !== current && fga < THIN_PLAYER_FGA;
}

/** Whether a football game page (`/game/<id>`) of `season` is an unindexed archive page. */
export function isArchiveGame(league: League, season: number | null | undefined): boolean {
    return league === 'cfb' && typeof season === 'number' && season < CFB_INDEXED_GAMES_FROM;
}
