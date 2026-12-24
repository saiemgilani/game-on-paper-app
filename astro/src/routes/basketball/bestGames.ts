// src/routes/basketball/bestGames.ts
/**
 * Page-side step of /<league>/best-games (BB-G29, behind 'bball-best-games' inside the league's flag): the season (the current
 * one, or last season's while the current one has fewer than FALLBACK_BELOW ranked games), its games joined and ordered by GEI, then the
 * day-range, team and (college, ACC-2026-0407) conference filters. The template is components/routes/BestGamesRoute.astro.
 */
import type { AstroGlobal } from 'astro';
import { retrieveBestGamesSeason } from '../../resources/bestGames';
import { withDeadline } from '../../resources/footballBestGames';
import { retrieveConferenceRows, type GroupRow, type TeamGroupRow } from '../../resources/nbaShots';
import { boardConferences, BOARD_SIZE, BOARD_SORTS, filterBestGames, isDay, joinBestGames, sortBestGames, teamOptions, type BestGame, type BestGamesFilter, type BoardSort } from '../../utils/bestGames';
import type { ConferenceOption } from '../../basketball/dashboards';
import { LEAGUES, PRO_LEAGUES, type BasketballLeague, type League } from '../../utils/league';
import { collegeSeasonOf } from '../../utils/bracketology';
import { proSeasonOf, type ProLeague } from '../../features/playoffPicture/basketball/standings';
import { seasonCache, setCache, uncacheable } from './cache';

/**
 * The first season the select offers (END years): the first season sdv-db's game_excitement holds per league, read off the
 * live table 2026-11-04 (season-filtered probes: nba and wnba from 2002, the game-page backfill floor; mbb from 2003, 18
 * games; wbb from 2004). A season the table does not hold renders the empty state.
 */
const GEI_FIRST_SEASON: Record<BasketballLeague, number> = { nba: 2002, wnba: 2002, mbb: 2003, wbb: 2004 };

/** The default board shows last season while the current one has fewer ranked games (finals) than this (Nov 17 decisions, #397). */
export const FALLBACK_BELOW = 25;

/** The conference rows' deadline: they load after the board, which renders without them rather than wait longer than this. */
const CONFERENCE_DEADLINE_MS = 4000;

export interface BestGamesParams {
    /** a basketball league, or 'cfb' / 'nfl' (routes/footballBestGames.ts, ACC-2026-0363) */
    league: League;
    seasons: number[];
    current: number;
    season: number;
    /** the current season had too few ranked games (see FALLBACK_BELOW), so this is last season's board */
    fallback: boolean;
    /** on a fallback, the current season's ranked games (0 when it has none yet) */
    currentTotal: number;
    filter: BestGamesFilter;
    teams: { id: string; name: string }[];
    /** college: the season's conferences to pick, Power first; absent for the other leagues and when the read failed */
    conferences?: ConferenceOption[];
    /** what the Power option holds, by name; empty when it is not offered */
    powerNames?: string[];
    /** the conference read failed: the page has no conference select and says so */
    conferenceFailed?: true;
    /** football only: the board's order */
    sort?: BoardSort;
    /** the board: every game that passes the filters when a team is picked, else the first BOARD_SIZE of them */
    games: BestGame[];
    /** the games that pass the filters */
    matched: number;
    /** the season's ranked games before the filters */
    total: number;
    /** the season's first and last ranked game days (the date inputs' bounds); null when it has none */
    days: { first: string; last: string } | null;
}

export type BestGamesPrep = { unavailable: true } | BestGamesParams;

/** The season being played (END year), or the league's last known one when that is later: the standings pages' rule. */
const seasonOf = (league: BasketballLeague, day: Date) =>
    Math.max(PRO_LEAGUES.includes(league) ? proSeasonOf(league as ProLeague, day) : collegeSeasonOf(day), LEAGUES[league].seasons.at(-1)!);

export async function prepareBestGames(Astro: AstroGlobal, league: BasketballLeague, today = new Date()): Promise<BestGamesPrep> {
    return prepareBoard(Astro, {
        league, current: seasonOf(league, today), first: GEI_FIRST_SEASON[league],
        load: async (s) => { const r = await retrieveBestGamesSeason(league, s); return joinBestGames(r.excitement, r.schedule); },
        cache: seasonCache(league),
        ...(PRO_LEAGUES.includes(league) ? {} : { conferences: (s: number) => retrieveConferenceRows(s, league, CONFERENCE_DEADLINE_MS) }),
    });
}

export interface BoardSource {
    league: League;
    /** the season being played (the select's last), and the first the producer's table holds */
    current: number;
    first: number;
    /** a season's ranked games, joined and ordered (joinBestGames); throws on a failed read */
    load: (season: number) => Promise<BestGame[]>;
    /** college basketball: the season's conference rows; a failed read drops the select, not the board */
    conferences?: (season: number) => Promise<{ teams: TeamGroupRow[]; groups: GroupRow[] }>;
    /** the hold for a non-empty board */
    cache: { maxAge: number; swr?: number; tags: string[] };
}

/** The board steps every league shares: the season pick and its fallback, the reads, the URL's filters, the cache. */
export async function prepareBoard(Astro: AstroGlobal, src: BoardSource): Promise<BestGamesPrep> {
    const { league, current, first, load } = src;
    Astro.locals.league = league;
    const sp = Astro.url.searchParams;
    const seasons = Array.from({ length: current - first + 1 }, (_, i) => first + i);
    const asked = Number(sp.get('season'));
    let season = seasons.includes(asked) ? asked : current;
    let fallback = false;
    let currentTotal = 0;
    let all: BestGame[];
    try {
        all = await load(season);
        // the current season falls back once, labelled: the default URL while it has fewer than FALLBACK_BELOW ranked games,
        // its own ?season= only when it has none (so its thin board stays one link away). An explicit past season never
        // does (the bracketology pages' rule)
        if (season === current && all.length < (asked === current ? 1 : FALLBACK_BELOW) && seasons.includes(current - 1)) {
            currentTotal = all.length;
            season = current - 1;
            fallback = true;
            all = await load(season);
        }
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} best games: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    const teams = teamOptions(all);
    const from = sp.get('from');
    const to = sp.get('to');
    const t = sp.get('team');
    // read for the season shown, which the fallback settles above
    let conferences: ReturnType<typeof boardConferences> | undefined;
    let conferenceFailed = false;
    if (src.conferences && all.length > 0) {
        try {
            const rows = await withDeadline(src.conferences(season), CONFERENCE_DEADLINE_MS, 'the conference read');
            // the reference tables hold every season the board offers, so none is a table mid-reload, not a season without conferences
            if (!rows.teams.length || !rows.groups.length) throw new Error(`no ${season} conference rows`);
            conferences = boardConferences(all, rows, season);
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} conferences for the ${season} best games: ${e}, ${e?.stack}`);
            conferenceFailed = true;
        }
    }
    const conference = conferences?.options.find((o) => o.slug === sp.get('conference'))?.slug;
    const filter: BestGamesFilter = {
        from: isDay(from) ? from : null,
        to: isDay(to) ? to : null,
        team: t && teams.some((x) => x.id === t) ? t : null,
        ...(conference ? { conference } : {}),
    };
    // an empty board, or one missing its conferences, is never held for the season window
    if (all.length > 0 && !conferenceFailed) setCache(Astro, src.cache);
    else uncacheable(Astro);
    const dates = all.map((g) => g.date).sort();
    const days = dates.length ? { first: dates[0], last: dates.at(-1)! } : null;
    const order = sp.get('sort') ?? '';
    const sort = LEAGUES[league].sport === 'football' ? (Object.hasOwn(BOARD_SORTS, order) ? order : 'gei') as BoardSort : undefined;
    const matches = sortBestGames(filterBestGames(all, filter, conference ? conferences!.teamsOf(conference) : undefined), sort ?? 'gei');
    return {
        league, seasons, current, season, fallback, currentTotal, filter, teams, ...(sort ? { sort } : {}),
        ...(conferences ? { conferences: conferences.options, powerNames: conferences.powerNames } : {}), ...(conferenceFailed ? { conferenceFailed: true as const } : {}),
        // a team's season is short enough to list whole; its mildest games are otherwise nowhere on the page (ACC-2026-0406)
        games: filter.team ? matches : matches.slice(0, BOARD_SIZE), matched: matches.length, total: all.length, days,
    };
}
