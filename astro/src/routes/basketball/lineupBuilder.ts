/**
 * Page-side step of /nba/lineups/build ('bball-lineup-builder', ACC-2026-0513 and 0514): ?ids= (up to five player ids), ?team= (whose
 * players the add box, the best fives and the fifth-man list offer), ?by= (what those two rank by) and ?all=1 (fives with a role missing too) over the season's latest daily ratings (utils/lineupBuilder.ts). The ratings
 * are 'bball-current-impact' numbers, which Plus sells once 'gop-plus' launches: a viewer it is locked for gets the Plus card and no read.
 */
import type { AstroGlobal } from 'astro';
import { retrieveImpactUpdate } from '../../resources/currentImpact';
import { retrieveSeasonStyles } from '../../resources/playStyles';
import { retrieveRows } from '../../resources/sdv';
import { retrieveSkillTables } from '../../resources/skills';
import { bestFifths, bestFives, builderPool, buildLineup, FIFTH_SKILLS, FIVE, isRating, lineupId, parseLineupIds, RATINGS, type BuiltLineup, type Fifth, type PoolPlayer, type Rating } from '../../utils/lineupBuilder';
import { skillScores, type SkillPlayer } from '../../utils/skills';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { listedSeasons } from '../../basketball/config';
import { playerCache, setCache, uncacheable } from './cache';

const TTL = 6 * 60 * 60;

/** The five's own season together, when it has one (sdv-db lineup_seasons). */
export interface PlayedTogether { minutes: number; poss: number; off_rtg: number | null; def_rtg: number | null; net_rtg: number | null }

export interface LineupBuilderParams {
    season: number;
    asOf: string;
    ids: number[];
    team: string | null;
    teams: string[];
    /** the add box's players: the chosen team's, by name */
    roster: PoolPlayer[];
    lineup: BuiltLineup;
    /** with four picked: the best fifths from the chosen team, or from anyone */
    fifths: Fifth[];
    /** ?by=, one of `ways`; a skill ranks the fifths alone */
    by: string;
    ways: { key: string; label: string }[];
    /** the skill scores were asked for and could not be read */
    skillsFailed: boolean;
    /** a chosen team's best fives around the players picked; null with no team, or four or five picked */
    fives: { rows: BuiltLineup[]; by: Rating; /** only fives with every role */ covered: boolean; /** the roles are known, so `covered` can be asked for */ roles: boolean; /** no five has every role: `rows` are the best without */ short: boolean } | null;
    /** a full five: its season together, or null when it has not played (or the read failed) */
    together: PlayedTogether | null;
}

export type LineupBuilderPrep = { notFound: true } | { locked: true } | { unavailable: true } | LineupBuilderParams;

export async function prepareLineupBuilder(Astro: AstroGlobal): Promise<LineupBuilderPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-lineup-builder', Astro.locals) || !isFlagLive('bball-current-impact', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a made-up five is a query, not a page: none is indexed
    Astro.response.headers.set('X-Robots-Tag', 'noindex');
    if (!isFeatureEnabled('bball-current-impact', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!;
    const asked = parseLineupIds(Astro.url.searchParams.get('ids'));
    let pool: PoolPlayer[], asOf: string, roles: boolean, rolesFailed = false;
    try {
        // roles only color the notes and thin the best fives: without them the five still adds up
        const [update, styles] = await Promise.all([retrieveImpactUpdate('nba', season), retrieveSeasonStyles(season).catch((e) => {
            console.error(`ERROR while loading the nba ${season} roles for the lineup builder: ${e}`);
            rolesFailed = true;
            return [];
        })]);
        roles = styles.length > 0;
        if (!update.asOf) throw new Error('no ratings yet');
        [pool, asOf] = [builderPool(update, styles), update.asOf];
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} ratings for the lineup builder: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
    // an id with no rating this season is dropped, so the page never shows a five of four
    const ids = asked.filter((id) => pool.some((p) => p.id === id));
    const teams = [...new Set(pool.map((p) => p.team).filter(Boolean))].sort();
    const t = Astro.url.searchParams.get('team');
    const team = t && teams.includes(t) ? t : null;
    let together: PlayedTogether | null = null;
    let whole = true;
    // the skills are their own feature: a viewer without it ranks by rating alone
    const ways = [{ key: 'net', label: 'Net rating' }, { key: 'offense', label: 'Offense' }, { key: 'defense', label: 'Defense' },
        ...(ids.length === FIVE - 1 && isFeatureEnabled('bball-skills', Astro.locals) ? FIFTH_SKILLS.map((s) => ({ key: s.key, label: s.label })) : [])];
    const by = ways.find((w) => w.key === Astro.url.searchParams.get('by'))?.key ?? RATINGS[0];
    let skills: SkillPlayer[] = [], skillsFailed = false;
    if (!isRating(by)) {
        try {
            skills = skillScores(await retrieveSkillTables(season));
        } catch (e) {
            console.error(`ERROR while loading the nba ${season} skills for the lineup builder: ${e}`);
            skillsFailed = true;
            whole = false;
        }
    }
    const covered = roles && Astro.url.searchParams.get('all') !== '1';
    if (ids.length === FIVE) {
        try {
            together = (await retrieveRows<PlayedTogether>('nba', 'lineup_seasons', { season: String(season), n_players: String(FIVE), lineup_id: lineupId(ids),
                select: 'minutes,poss,off_rtg,def_rtg,net_rtg', order: '-poss', limit: '1' }, TTL, true))[0] ?? null;
        } catch (e) {
            console.error(`ERROR while loading the nba ${season} lineup ${lineupId(ids)}: ${e}`);
            whole = false;
        }
    }
    if (whole && !rolesFailed) setCache(Astro, playerCache('nba'));
    else uncacheable(Astro);
    let fives: LineupBuilderParams['fives'] = null;
    if (team !== null && ids.length < FIVE - 1 && isRating(by)) {
        const rows = bestFives(pool, ids, team, by, covered), short = covered && rows.length === 0;
        fives = { rows: short ? bestFives(pool, ids, team, by, false) : rows, by, covered, roles, short };
    }
    return {
        season, asOf, ids, team, teams, together, lineup: buildLineup(pool, ids),
        roster: team === null ? [] : pool.filter((p) => p.team === team && !ids.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name)),
        fifths: ids.length === FIVE - 1 ? bestFifths(pool, ids, team, by, skills) : [], by, ways, skillsFailed,
        fives,
    };
}
