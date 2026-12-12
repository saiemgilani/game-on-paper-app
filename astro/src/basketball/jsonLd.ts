/**
 * Structured data for the basketball team and player pages (nba, wnba, mbb, wbb), as the game pages carry
 * `basketballEventJsonLd` (parity.ts). A team page is a `SportsTeam`, a player page a `Person` on the team
 * he played for; each page's numbers are the `Dataset` it is `subjectOf` (the fields of football's
 * utils/seo datasetJsonLd, season included). `url` is the page's canonical; `@id` names the team or
 * player across seasons (the season-less page + `#team` / `#person`), so every season page describes the
 * same entity, and a player page's team is the team page's node.
 *
 * Pure: the routes pass what they already rendered (name, season, description, canonical path).
 */
import { ORIGIN } from '../utils/seo';
import type { BasketballLeague } from '../utils/league';
import { basketballPath } from '../nba/hrefs';
import { BASKETBALL } from './config';
import { ORGANIZER } from './parity';

const abs = (path: string) => new URL(path, ORIGIN).href;

/** An absolute image URL, or null for one that does not parse: structured data never takes a page down. */
function imageUrl(src: string | null | undefined): string | null {
    if (!src) return null;
    try { return new URL(src, ORIGIN).href; } catch { return null; }
}

const KEYWORDS = ['basketball', 'shot chart', 'shooting', 'field goal percentage', 'effective field goal percentage', 'advanced stats'];

/** What a team or player season page measures, in the order its header shows it. */
export const BASKETBALL_PAGE_VARIABLES = ['Field goals made', 'Field goal attempts', 'FG%', 'eFG%', '3P%', 'Shot location'];

/** A season (named by its END year) as an ISO 8601 interval: "2025/2026" for a season that spans two years, "2026" for one that does not. */
export function seasonCoverage(league: BasketballLeague, season: number): string {
    return BASKETBALL[league].seasonLabelStyle === 'span' ? `${season - 1}/${season}` : String(season);
}

function dataset(name: string, description: string, url: string, temporalCoverage: string) {
    return {
        '@type': 'Dataset',
        name,
        description,
        url,
        temporalCoverage,
        keywords: KEYWORDS,
        creator: { '@type': 'Organization', name: 'Game on Paper', url: ORIGIN },
        isAccessibleForFree: true,
        variableMeasured: BASKETBALL_PAGE_VARIABLES.map((v) => ({ '@type': 'PropertyValue', name: v })),
    };
}

const organizer = (league: BasketballLeague) => ({ '@type': 'SportsOrganization', name: ORGANIZER[league] });
const teamId = (league: BasketballLeague, id: number) => abs(basketballPath(league, `/team/${id}`)) + '#team';

export interface BasketballTeamLdSpec {
    league: BasketballLeague;
    teamId: number;
    /** the page's canonical path (`/<league>/team/<id>`, `?season=` off the current season) */
    path: string;
    name: string;
    season: number;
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
        '@id': teamId(t.league, t.teamId),
        url,
        name: t.name,
        sport: 'Basketball',
        memberOf: organizer(t.league),
        ...(t.empty ? {} : { subjectOf: dataset(`${t.name} ${t.seasonLabel} shooting`, t.description, url, seasonCoverage(t.league, t.season)) }),
    };
}

export interface BasketballPlayerLdSpec {
    league: BasketballLeague;
    personId: number;
    /** the page's canonical path (`/<league>/players/<id>`, `?season=` off the current season) */
    path: string;
    name: string;
    season: number;
    seasonLabel: string;
    description: string;
    /** his headshot as the page shows it; omitted when the page has none (or it is not a URL) */
    image?: string | null;
    /** the team he played for this season (his primary row): its id, its name, and its page when it has one that season */
    team?: { id: number; name: string; path: string | null } | null;
}

/**
 * An all-time board ('bball-all-time'): the league's top careers as a Dataset over the seasons they span (first season's
 * label to the latest, as `seasonCoverage` writes them), measuring the box totals and rates the table shows.
 */
export function basketballAllTimeJsonLd(league: BasketballLeague, name: string, description: string, path: string, firstSeason: number) {
    const [from] = seasonCoverage(league, firstSeason).split('/');
    return {
        '@context': 'https://schema.org',
        ...dataset(name, description, abs(path), `${from}/..`),
        keywords: ['basketball', 'career leaders', 'all-time leaders', 'points', 'rebounds', 'assists'],
        variableMeasured: ['Games', 'Minutes', 'Points', 'Rebounds', 'Assists', 'Per game', 'Per 36 minutes']
            .map((v) => ({ '@type': 'PropertyValue', name: v })),
    };
}

/** A player season page: the player, his team, and the season's shooting as a Dataset. */
export function basketballPlayerJsonLd(p: BasketballPlayerLdSpec) {
    const url = abs(p.path);
    const image = imageUrl(p.image);
    return {
        '@context': 'https://schema.org',
        '@type': 'Person',
        '@id': abs(basketballPath(p.league, `/players/${p.personId}`)) + '#person',
        url,
        name: p.name,
        ...(image ? { image } : {}),
        ...(p.team ? {
            memberOf: {
                '@type': 'SportsTeam', '@id': teamId(p.league, p.team.id), name: p.team.name, sport: 'Basketball', memberOf: organizer(p.league),
                ...(p.team.path ? { url: abs(p.team.path) } : {}),
            },
        } : {}),
        subjectOf: dataset(`${p.name} ${p.seasonLabel} shooting`, p.description, url, seasonCoverage(p.league, p.season)),
    };
}
