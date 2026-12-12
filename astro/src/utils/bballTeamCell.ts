/**
 * A basketball table's Team cell for an ESPN team id in a given season (Season Search, the all-time boards;
 * ACC-2026-0360): the team as it was that season, and its logo in both modes.
 *
 * A WNBA id draws a different logo by era (3 is Detroit, Tulsa, then Dallas), so its cells are classed by the season's
 * logo key and get a dark rule only where the dark logo differs (a site-hosted logo serves both modes); the other
 * leagues' logos are keyed by id alone (DarkModeLogos).
 */
import { BASKETBALL } from '../basketball/config';
import { WNBA_DEFUNCT, wnbaEraTricode, wnbaLogoId } from '../nba/data/wnbaTeams';
import { teamLogoUrl, type BasketballLeague } from './league';

/**
 * The team's tricode as it was that season: a folded or relocated WNBA franchise's, a college program's season list,
 * else today's; null for an id the league's list lacks. By the season's logo key, so the 2000-02 Fire ESPN files under
 * the 2026 Fire's 132052 reads POR.
 */
export function bballTeamAbbr(league: BasketballLeague, id: number, season: number): string | null {
    const teams = BASKETBALL[league].teams;
    const college = league === 'mbb' || league === 'wbb';
    const wnbaThen = () => WNBA_DEFUNCT.find((d) => String(d.espn_id) === wnbaLogoId(id, season) && season <= d.through)?.tricode
        ?? wnbaEraTricode(id, season);
    return (league === 'wnba' ? wnbaThen() : undefined)
        ?? (college ? teams.inSeason(id, season)?.tricode : undefined) ?? teams.byEspnId(id)?.tricode ?? null;
}

/** The class a WNBA logo carries for its era's dark rule (wnbaDarkLogoCss). */
export const wnbaLogoClass = (id: number, season: number): string => `team-logo-wnba-${wnbaLogoId(id, season).replace(/[^a-z0-9]/gi, "")}`;

/** A logo's `<img>` class: DarkModeLogos' `team-logo-<id>`, and a WNBA cell's era class beside it. */
export const bballLogoClass = (league: BasketballLeague, id: number, season: number): string =>
    `img-fluid team-logo-${id}${league === "wnba" ? ` ${wnbaLogoClass(id, season)}` : ""} me-2`;

/** The WNBA cells' dark rules, one per era logo whose dark logo differs from its light one; '' for any other league. */
export function wnbaDarkLogoCss(league: BasketballLeague, cells: { id: number; season: number }[]): string {
    if (league !== "wnba") return "";
    return [...new Map(cells.map(({ id, season }) => {
        const dark = teamLogoUrl(league, id, true, season);
        return [wnbaLogoClass(id, season), dark === teamLogoUrl(league, id, false, season) ? null : dark] as const;
    }))].filter(([, dark]) => dark).map(([key, dark]) => {
        // through ESPN's resizing combiner, as DarkModeLogos does
        const src = dark!.startsWith("/") ? dark : `https://a.espncdn.com/combiner/i?img=${new URL(dark!).pathname}&h=120&w=120`;
        return `img.${key}{content:url('${src}')}`;
    }).join("");
}

/** The ids DarkModeLogos keys (every league but the WNBA, whose eras wnbaDarkLogoCss covers). */
export function bballDarkLogoIds(league: BasketballLeague, ids: (number | null)[]): number[] {
    return league === "wnba" ? [] : [...new Set(ids.filter((t): t is number => t !== null))];
}
