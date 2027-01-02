/**
 * Page-side step of /<league>/players/compare for the four basketball leagues (BB-G13, behind 'bball-compare'): the
 * football compare page's `?ids=` / `?season=` scheme (routes/compare.ts, #359) over the basketball player page's reads.
 * Each card's season, as football's: `?season=` for every card when given, else that player's latest season with a
 * shot_season_players row (his page's own season list, retrievePlayerSeasons, capped at the league's listed seasons).
 *
 * Each card season's shot_season_players read (the one the player page and /players already make, cached by season)
 * names its cards and fills their shooting rows, and the add control lists the asked-for (else the current) season's
 * teams, so every one of those reads must succeed or the page is a 503. A failed season-list read keeps his card on
 * the current season and the page uncached. Each player's Impact and Value reads
 * are the player page's own (readPlayerImpact / readDecorative, each behind its flag): decorative, so a failed one is that
 * card's dashes and an uncached page. So is his position read (ACC-2026-0380, retrievePlayerPosition): a failed one is his
 * team line without it. The shot charts are decorative too (compareShots.ts). An id with no row that season keeps its card ("no line"), so a season switch
 * never drops him from the comparison.
 */
import type { AstroGlobal } from 'astro';
import { headshotsFromRows, playerSeasonsFromRows, teamsOfPlayer } from '../../nba/adapters';
import type { PlayerSeason } from '../../nba/data/players';
import { retrievePlayerPosition, retrievePlayerSeasons, retrieveSeasonPlayerRows, type SeasonPlayerRow } from '../../resources/nbaShots';
import type { PlayerImpactRow } from '../../resources/playerImpact';
import { retrievePlayerWar, type PlayerWarRow } from '../../resources/playerWar';
import { MAX_COMPARE, parseCompareIds } from '../../utils/compare';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { setNoindex } from '../../utils/seo';
import type { BasketballLeague } from '../../utils/league';
import { currentImpactFlag } from '../../resources/currentImpact';
import { retrieveCareer, retrieveCareerGames, retrieveLeagueCareers } from '../../resources/careerChart';
import { alignsFor, byGame, careerLine, MAX_CAREERS, parseAlign, parseStat, seasonStats, type Align, type CareerLine } from '../../utils/careerChart';
import { gameLine, gameStats, parseGameStat, type GameLine } from '../../utils/careerGames';
import { ageNorms, type AgeNorms } from '../../utils/ageNorms';
import { closestCareers, type Closest } from '../../utils/closestCareers';
import type { Metric } from '../../utils/playerTable';
import { playerCache, setCache, uncacheable } from './cache';
import { readCompareShots, type CompareShots } from './compareShots';
import { readDecorative, readPlayerImpact } from './player';
import { resolveBasketballSeason } from './season';

type BasketballCompareEntry =
    | { id: string; missing: true }
    | {
        id: string; player: PlayerSeason; teams: string[]; headshot: string | null;
        /** his listed position that season (retrievePlayerPosition), beside his teams; null when unlisted or the read failed */
        position: string | null;
        /** his primary shot_season_players row that season: the shooting rows' percentages, ranks and shading */
        row: SeasonPlayerRow;
        /** the card's season: `?season=`, else his latest */
        season: number;
        /** present only with 'bball-impact' on; null when the read failed */
        impact?: PlayerImpactRow[] | null;
        /** present only with 'bball-war' on; null when the read failed */
        war?: PlayerWarRow[] | null;
    };

export interface BasketballCompareParams {
    /** `?season=`, or null for each player's latest */
    season: number | null;
    seasons: number[];
    current: number;
    entries: BasketballCompareEntry[];
    /** the add control's first step: the season's (no `?season=`: the current one's) teams, by tricode */
    teams: { id: number; tricode: string }[];
    /** `?team=`, the add control's second step: that team's players not already compared */
    roster: PlayerSeason[] | null;
    team: number | null;
    /** each compared player's shot chart, one size scale for all; absent with nobody to draw */
    shots?: CompareShots;
    /** how many players the page compares: one more with the career chart */
    max: number;
    /** only with 'bball-career-chart' on and a player to draw; null when a read failed, 'locked' (and nothing read) for a reader without Plus once it launched */
    career?: CareerData | 'locked' | null;
}

/** ACC-2026-0518: the career chart's stat, how the careers line up, and a line a player. */
export interface CareerData {
    metric: Metric;
    align: Align;
    aligns: readonly Align[];
    /** the stats the select offers this viewer */
    stats: Metric[];
    /** by season, age or year */
    lines: CareerLine[];
    /** by career game or date, instead of `lines` */
    games: GameLine[];
    /** `?near=`: the careers closest to that player's; undefined unless asked for */
    near?: Closest;
    /** 'bball-career-arcs', the NBA: what the rating normally is at each age drawn; null when the chart is not lined up by age, or the stat has none */
    norms?: AgeNorms | null;
}
/** The NBA's tables start with 1996-97, when careers were already under way; the WNBA's with its first season. */
const DATA_SINCE: Partial<Record<BasketballLeague, number>> = { nba: 1997 };

export type BasketballComparePrep = { notFound: true } | { unavailable: true } | BasketballCompareParams;

export async function prepareBasketballCompare(Astro: AstroGlobal, league: BasketballLeague): Promise<BasketballComparePrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-compare', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    const resolved = resolveBasketballSeason(Astro, league);
    const { seasons, current } = resolved;
    // as the team comparison (teamCompare.ts): a query over the player pages, not a page of its own, so no ?ids= permutation is indexed
    setNoindex(Astro);
    const season = Astro.url.searchParams.has('season') ? resolved.season : null;
    // the season tables key on numbers: `01629008` is 1629008, so canonical spellings, deduped (one card per player)
    const withCareer = isFeatureEnabled('bball-career-chart', Astro.locals), max = withCareer ? MAX_CAREERS : MAX_COMPARE;
    const ids = [...new Set(parseCompareIds(Astro.url.searchParams.getAll('ids').join(','), max).map((id) => String(Number(id))))];
    let degraded = false;
    // each card's season: the asked-for one, else his latest listed season with a row (null: none, a "no line" card)
    const cardSeasons = await Promise.all(ids.map(async (id): Promise<number | null> => {
        if (season !== null) return season;
        try {
            return (await retrievePlayerSeasons(Number(id), league)).filter((s) => seasons.includes(s)).at(-1) ?? null;
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} seasons of player ${id} for player compare: ${e}, ${e?.stack}`);
            degraded = true;
            return current;
        }
    }));
    const control = season ?? current;
    const bySeason = new Map<number, SeasonPlayerRow[]>();
    try {
        const wanted = [...new Set([control, ...cardSeasons.filter((s): s is number => s !== null)])];
        const read = await Promise.all(wanted.map((s) => retrieveSeasonPlayerRows(s, league)));
        wanted.forEach((s, i) => bySeason.set(s, read[i]));
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season ?? 'latest'} season players for player compare: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    const rows = bySeason.get(control)!;
    // read for a viewer without Plus too: BPM is free (owner 2026-12-07); BasketballCompare shows him BPM's rows alone
    const withImpact = isFlagLive('bball-impact', Astro.locals);
    const withWar = isFeatureEnabled('bball-war', Astro.locals);

    // not ingested yet: never hold the empty page for the cache window
    if ([...bySeason.values()].some((r) => r.length === 0)) degraded = true;
    // the players with a card to draw (the entries' own test, below); started here so the reads run together
    const shooters = ids.flatMap((id, i) => {
        const s = cardSeasons[i];
        return s !== null && bySeason.get(s)!.some((r) => r.person_id === Number(id)) ? [{ id, season: s }] : [];
    });
    const shotsP = shooters.length ? readCompareShots(league, shooters) : undefined; // never rejects
    const entries = await Promise.all(ids.map(async (id, i): Promise<BasketballCompareEntry> => {
        const s = cardSeasons[i];
        const sRows = s === null ? [] : bySeason.get(s)!;
        const player = playerSeasonsFromRows(sRows).find((p) => p.person_id === Number(id));
        if (s === null || !player) {
            degraded = true; // a stale id or a transient omission: never hold the nameless card for the cache window
            return { id, missing: true };
        }
        const [impact, war, position] = await Promise.all([
            withImpact ? readPlayerImpact(league, s, player.person_id, !isFeatureEnabled('bball-impact', Astro.locals)) : undefined,
            withWar ? readDecorative('WAR', league, s, player.person_id, retrievePlayerWar) : undefined,
            // decorative: a failed read (undefined) is a card without a position and an uncached page
            retrievePlayerPosition(s, player.person_id, league).catch((e: any) => {
                console.error(`ERROR while loading the ${league} ${s} position of player ${player.person_id} for player compare: ${e}, ${e?.stack}`);
                return undefined;
            }),
        ]);
        if (impact === null || war === null || position === undefined) degraded = true;
        return {
            id, player, season: s, row: sRows.find((r) => r.person_id === player.person_id && r.is_primary) ?? sRows.find((r) => r.person_id === player.person_id)!, teams: teamsOfPlayer(sRows, player.person_id), headshot: headshotsFromRows(sRows).get(player.person_id) ?? null,
            position: position ?? null,
            ...(impact !== undefined ? { impact } : {}), ...(war !== undefined ? { war } : {}),
        };
    }));

    const teams = [...new Map(rows.filter((r) => r.team_id !== 0).map((r) => [r.team_id, { id: r.team_id, tricode: r.team_tricode }])).values()]
        .sort((a, b) => a.tricode.localeCompare(b.tricode));
    const teamParam = Number(Astro.url.searchParams.get('team'));
    const team = teams.some((t) => t.id === teamParam) ? teamParam : null;
    const roster = team === null ? null : playerSeasonsFromRows(rows, team)
        .filter((p) => !ids.includes(String(p.person_id)))
        .sort((a, b) => a.player_name.localeCompare(b.player_name));

    const drawn = entries.flatMap((e) => ('missing' in e ? [] : [e.id]));
    let career: BasketballCompareParams['career'] | undefined;
    if (drawn.length && withCareer) {
        const params = Astro.url.searchParams, pro = league === 'nba' || league === 'wnba' ? league : null;
        const align = parseAlign(params.get('by'), !pro), raw = params.get('career');
        try {
            const near = pro && drawn.find((id) => id === params.get('near'));
            const nearR = near ? retrieveLeagueCareers(pro).then((l) => closestCareers(near, l.advanced, l.impact, DATA_SINCE[pro] ?? null)) : undefined;
            // awaited below, after the chart's own reads: a failure must not surface as unhandled first
            nearR?.catch(() => {});
            if (pro && byGame(align)) {
                const now = isFeatureEnabled(currentImpactFlag(pro), Astro.locals), metric = parseGameStat(raw, now);
                const games = await Promise.all(drawn.map((id) => retrieveCareerGames(pro, id, metric)));
                career = { metric, align, aligns: alignsFor(false), stats: gameStats(now), lines: [], games: games.map((g) => gameLine(g, metric, align)) };
            } else {
                const impact = isFeatureEnabled('bball-impact', Astro.locals) && withWar, metric = parseStat(raw, impact, !pro);
                const rows = await Promise.all(drawn.map((id) => retrieveCareer(league, id, metric)));
                career = { metric, align, aligns: alignsFor(!pro), stats: seasonStats(impact, !pro), lines: rows.map((r) => careerLine(r, metric, align)), games: [] };
            }
            if (league === 'nba' && isFeatureEnabled('bball-career-arcs', Astro.locals)) career.norms = align === 'age' ? await ageNorms(career.metric.key, career.lines) : null;
            if (nearR) career.near = await nearR;
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} careers of ${drawn.join(',')} for player compare: ${e}, ${e?.stack}`);
            career = null;
            degraded = true;
        }
    } else if (drawn.length && isFlagLive('bball-career-chart', Astro.locals)) career = 'locked';

    const shots = await shotsP;
    if (shots?.degraded) degraded = true;
    if (degraded) uncacheable(Astro);
    else setCache(Astro, playerCache(league));
    return { season, seasons, current, entries, teams, roster, team, max, ...(shots ? { shots: shots.shots } : {}), ...(career !== undefined ? { career } : {}) };
}
