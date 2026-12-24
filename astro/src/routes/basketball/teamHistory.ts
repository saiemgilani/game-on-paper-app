/** Page-side step of /<league>/teams/history ('bball-team-history', ACC-2026-0528): ?team=&stats=&show=, over every season's team_season_rates and team_strength row. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, listedSeasons } from '../../basketball/config';
import type { Team } from '../../nba/data/teams';
import { retrieveRows } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import type { BasketballLeague } from '../../utils/league';
import { parseShow, parseStats, statHistory, type HistoryPoint, type HistoryRow, type Show, type TeamStat } from '../../utils/teamHistory';
import { playerCache, setCache, uncacheable } from './cache';

const TTL = 6 * 60 * 60;
/** One row a season. */
const LIMIT = '100';

export interface TeamHistoryParams { league: BasketballLeague; teams: Team[]; team: Team | null; stats: TeamStat[]; show: Show; lines: HistoryPoint[][] }
export type TeamHistoryPrep = { notFound: true } | { unavailable: true } | TeamHistoryParams;

export async function prepareTeamHistory(Astro: AstroGlobal, league: BasketballLeague): Promise<TeamHistoryPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-team-history', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const q = Astro.url.searchParams, module = BASKETBALL[league].teams, current = listedSeasons(league).at(-1)!;
    const teams = module.all.map((t) => module.inSeason(t.team_id, current)).filter((t): t is Team => t !== undefined).sort((a, b) => a.name.localeCompare(b.name));
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null, stats = parseStats(q.get('stats'), league), show = parseShow(q.get('show'));
    let lines: HistoryPoint[][] = [];
    if (team) {
        const read = (from: TeamStat['from'], table: string, extra: Record<string, string>) => {
            const cols = stats.filter((s) => s.from === from).flatMap((s) => [s.key, `${s.key}_rank`]);
            return cols.length ? retrieveRows<HistoryRow>(league, table, { team_id: String(team.team_id), ...extra, select: ['season', ...cols].join(','), order: 'season', limit: LIMIT }, TTL, true) : Promise.resolve([]);
        };
        try {
            const [rates, strength] = await Promise.all([read('rates', 'team_season_rates', { split: 'all' }), read('strength', 'team_strength', {})]);
            lines = stats.map((s) => statHistory(rates, strength, s));
        } catch (e: any) {
            console.error(`ERROR while loading the ${league} history of team ${team.team_id}: ${e}, ${e?.stack}`);
            uncacheable(Astro);
            return { unavailable: true };
        }
    }
    if (team && lines.every((l) => !l.length)) uncacheable(Astro);
    else setCache(Astro, playerCache(league));
    return { league, teams, team, stats, show, lines };
}
