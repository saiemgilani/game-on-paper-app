import { basketball, listedSeasons } from '../basketball/config';
import { gameHref, playerHref, seasonQuery, teamHref, teamHrefFromEspn } from '../nba/links';
import { SPECIAL_IMAGES, SPECIAL_IMAGES_DARK } from './constants';
import { isBasketball, leaguePath, teamLogoUrl, type BasketballLeague, type League } from './league';
import { cleanTextForTeam } from './misc';
import { playerPath } from './players';
import { teamIdByAbbr, teamIdByName } from './teams';

/** What the header search returns, in the order its groups are shown. */
const SEARCH_TYPES = ['team', 'player', 'game'] as const;
export type SearchType = (typeof SEARCH_TYPES)[number];
const MAX_HITS = 8;

/** One row of the Data API's `GET /v1/search`. Its `path` is ignored: GOP builds its own hrefs. */
export interface SearchRow {
    type: string;
    id: string | number;
    label: string;
    sublabel?: string | null;
    league: string;
    season?: number | null;
    score?: number;
}

export interface SearchHit {
    type: SearchType; id: string; label: string; sublabel: string; href: string;
    /** Teams only: the light and dark logo, with the SPECIAL_IMAGES overrides DarkModeLogos.astro applies. */
    logo?: string; logoDark?: string;
}

/** A team's light and dark logo by its ESPN id, overrides first, as DarkModeLogos.astro resolves them. `season` picks a WNBA era's logo. */
function teamLogos(league: League, id: string, season?: number | null): { logo: string; logoDark: string } {
    const special = SPECIAL_IMAGES[id];
    return {
        logo: special ?? teamLogoUrl(league, id, false, season),
        logoDark: SPECIAL_IMAGES_DARK[id] ?? special ?? teamLogoUrl(league, id, true, season),
    };
}

export function hrefFor(row: { type: SearchType; id: string; league: League }): string {
    return row.type === 'player' ? playerPath(row.league, row.id) : leaguePath(row.league, `/${row.type}/${row.id}`);
}

/**
 * The query sent upstream, or null when there is nothing to send: trimmed and 2-64
 * characters. One-letter words are dropped, since the Data API answers 400 to them and
 * "texas a" on the way to "texas a&m" should still find Texas.
 */
export function searchQuery(raw: string | null): string | null {
    const q = (raw ?? '').trim();
    if (q.length < 2 || q.length > 64) return null;
    const kept = q.split(/\s+/).filter((t) => t.length >= 2).join(' ');
    return kept.length >= 2 ? kept : null;
}

/**
 * A basketball row's page (and a team's logos), or null when the site has no page to link to. A player or team page shows one
 * season and is a 404 without data in it, so the row's `season` (the newest with a page) rides along as ?season=; the current
 * season, and one the site does not list yet, keep the canonical URL; one from before the league's pages start has none. NBA and WNBA team ids are the stats site's, not ESPN's.
 */
function basketballLink(r: SearchRow, type: SearchType, league: BasketballLeague): Pick<SearchHit, 'href' | 'logo' | 'logoDark'> | null {
    if (type === 'game') return { href: gameHref(league, r.id) };
    const seasons = listedSeasons(league);
    const current = seasons[seasons.length - 1];
    if (r.season != null && r.season < seasons[0]) return null;
    const season = r.season != null && seasons.includes(r.season) ? r.season : current;
    const q = seasonQuery(season, current);
    if (type === 'player') return { href: playerHref(Number(r.id), q, league) };
    const cfg = basketball(league);
    const team = cfg.teams.inSeason(Number(r.id), season);
    if (!team) return null;
    // college: only a member of that season has a page
    const href = cfg.currentMembers ? teamHrefFromEspn({ id: team.espn_id }, league, season) : teamHref(team.team_id, q, league);
    return href ? { href, ...teamLogos(league, String(team.espn_id), season) } : null;
}

const typeOrder = (t: string) => (SEARCH_TYPES as readonly string[]).indexOf(t);

/**
 * Upstream rows to the hits this viewer may follow: teams, then players, then games,
 * each group by score, capped at MAX_HITS. Players are dropped unless player pages are
 * enabled for the viewer, and NFL rows unless the NFL is: a link into a 404 namespace
 * is worse than no link. `basketball` is the basketball league asked for, set only when its
 * flag is on for the viewer: no other basketball row is kept, and 'player-pages' (football's)
 * does not gate its players. `only` keeps one type, before the cap: the compare page's add box
 * wants players, which eight team hits would otherwise crowd out.
 */
export function rankHits(rows: SearchRow[], opts: { players: boolean; nfl: boolean; basketball?: BasketballLeague; only?: string }): SearchHit[] {
    return rows
        .filter((r) => typeOrder(r.type) >= 0 && /^\d{1,12}$/.test(String(r.id)) && !!r.label
            && (isBasketball(r.league as League) ? r.league === opts.basketball
                : (r.league === 'cfb' || (r.league === 'nfl' && opts.nfl)) && (opts.players || r.type !== 'player'))
            && (!opts.only || r.type === opts.only))
        // before the cap, so a row with no page takes no slot
        .map((r) => ({ r, link: isBasketball(r.league as League) ? basketballLink(r, r.type as SearchType, r.league as BasketballLeague) : undefined }))
        .filter(({ link }) => link !== null)
        .sort(({ r: a }, { r: b }) => typeOrder(a.type) - typeOrder(b.type) || (b.score ?? 0) - (a.score ?? 0))
        .slice(0, MAX_HITS)
        .map(({ r, link }) => {
            const type = r.type as SearchType;
            const id = String(r.id);
            const league = r.league as League;
            // the site separates with slashes, not dots (docs/design-conventions.md §8)
            const sublabel = (r.sublabel ?? '').replaceAll(' · ', ' / ');
            // the meme list holds college ids, which are the same in every sport; pro names and ids never match it
            const names: League = isBasketball(league) ? 'cfb' : league;
            // a team's own name follows the meme list, as cleanField does everywhere else; a
            // player follows his latest team (the abbreviation that opens his context line),
            // and his name and that team are lowercased together, as on his page
            const memeId = type === 'team' ? id
                : type === 'player' ? teamIdByAbbr(names, sublabel.split(' / ')[0]) : null;
            // a team's sublabel opens with its abbreviation, which follows the list too (not the conference)
            const [abbr, ...rest] = sublabel.split(' / ');
            // a game's label names two teams ("X @ Y", "X vs Y"); each follows its own meme-list entry
            const gameLabel = () => r.label.split(/( @ | vs\.? )/)
                .map((part, i) => (i % 2 ? part : cleanTextForTeam(part, teamIdByName(names, part)))).join('');
            return {
                type,
                id,
                label: type === 'game' ? gameLabel() : cleanTextForTeam(r.label, memeId),
                sublabel: type === 'player' ? cleanTextForTeam(sublabel, memeId)
                    : type === 'team' ? [cleanTextForTeam(abbr, memeId), ...rest].join(' / ') : sublabel,
                ...(link ?? { href: hrefFor({ type, id, league }), ...(type === 'team' ? teamLogos(league, id) : {}) }),
            };
        });
}
