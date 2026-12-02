/**
 * Structured data for the basketball team and player pages (nba, wnba, mbb, wbb), as the game pages carry
 * `basketballEventJsonLd` (parity.ts). A team page is a `SportsTeam`, a player page a `Person` on the team
 * he played for; each page's numbers are the `Dataset` it is `subjectOf`, as football's leaderboards and
 * player pages describe theirs (utils/seo datasetJsonLd). Every URL is the page's canonical, absolute.
 *
 * Pure: the routes pass what they already rendered (name, season label, description, canonical path).
 */
import { ORIGIN } from '../utils/seo';
import type { BasketballLeague } from '../utils/league';
import { ORGANIZER } from './parity';

const abs = (path: string) => new URL(path, ORIGIN).href;

const KEYWORDS = ['basketball', 'shot chart', 'shooting', 'field goal percentage', 'effective field goal percentage', 'advanced stats'];

/** What a team or player season page measures, in the order its header shows it. */
export const BASKETBALL_PAGE_VARIABLES = ['Field goals made', 'Field goal attempts', 'FG%', 'eFG%', '3P%', 'Shot location'];

function dataset(name: string, description: string, url: string) {
    return {
        '@type': 'Dataset',
        name,
        description,
        url,
        keywords: KEYWORDS,
        creator: { '@type': 'Organization', name: 'Game on Paper', url: ORIGIN },
        isAccessibleForFree: true,
        variableMeasured: BASKETBALL_PAGE_VARIABLES.map((v) => ({ '@type': 'PropertyValue', name: v })),
    };
}

const organizer = (league: BasketballLeague) => ({ '@type': 'SportsOrganization', name: ORGANIZER[league] });

export interface BasketballTeamLdSpec {
    league: BasketballLeague;
    /** the page's canonical path (`/<league>/team/<id>`, `?season=` off the current season) */
    path: string;
    name: string;
    /** the season as the page writes it: "2025-26", or "2026" */
    seasonLabel: string;
    description: string;
    /** a college member with no shots this season: the page is a note, so no Dataset is claimed */
    empty?: boolean;
}

/** A team season page: the team, its league, and (with shots) the season's numbers as a Dataset. */
export function basketballTeamJsonLd(t: BasketballTeamLdSpec) {
    const url = abs(t.path);
    return {
        '@context': 'https://schema.org',
        '@type': 'SportsTeam',
        '@id': url,
        url,
        name: t.name,
        sport: 'Basketball',
        memberOf: organizer(t.league),
        ...(t.empty ? {} : { subjectOf: dataset(`${t.name} ${t.seasonLabel} shooting`, t.description, url) }),
    };
}

export interface BasketballPlayerLdSpec {
    league: BasketballLeague;
    /** the page's canonical path (`/<league>/players/<id>`, `?season=` off the current season) */
    path: string;
    name: string;
    seasonLabel: string;
    description: string;
    /** his headshot as the page shows it; omitted when the page has none */
    image?: string | null;
    /** the team he played for this season (his primary row): its name and, where the league has team pages, its page */
    team?: { name: string; path: string | null } | null;
}

/** A player season page: the player, his team, and the season's shooting as a Dataset. */
export function basketballPlayerJsonLd(p: BasketballPlayerLdSpec) {
    const url = abs(p.path);
    return {
        '@context': 'https://schema.org',
        '@type': 'Person',
        '@id': url,
        url,
        name: p.name,
        ...(p.image ? { image: abs(p.image) } : {}),
        ...(p.team ? {
            memberOf: {
                '@type': 'SportsTeam', name: p.team.name, sport: 'Basketball', memberOf: organizer(p.league),
                ...(p.team.path ? { url: abs(p.team.path) } : {}),
            },
        } : {}),
        subjectOf: dataset(`${p.name} ${p.seasonLabel} shooting`, p.description, url),
    };
}
