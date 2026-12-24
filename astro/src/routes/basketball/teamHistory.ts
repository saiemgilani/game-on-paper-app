/** Page-side step of /<league>/teams/history ('bball-team-history', ACC-2026-0528): ?team=&stats=&show=, over every season's team_season_rates and team_strength row. */
import type { AstroGlobal } from 'astro';
import { BASKETBALL, listedSeasons } from '../../basketball/config';
import type { Team } from '../../nba/data/teams';
import { WNBA_DEFUNCT } from '../../nba/data/wnbaTeams';
import { NBA_READ_TIMEOUT_MS } from '../../resources/nbaGames';
import { retrieveRowsFrom } from '../../resources/sdv';
import { isFeatureEnabled } from '../../utils/features';
import { leagueSource, type BasketballLeague } from '../../utils/league';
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
    const q = Astro.url.searchParams, module = BASKETBALL[league].teams, seasons = listedSeasons(league);
    // every team of any listed season, under its latest name: a folded franchise has a history too
    const latest = (id: number) => { const last = [...seasons].reverse().find((y) => module.seasonsOf(id, y)?.includes(y)); return last === undefined ? undefined : module.inSeason(id, last); };
    const ids = new Set([...module.all.map((t) => t.team_id), ...(league === 'wnba' ? WNBA_DEFUNCT.map((t) => t.team_id) : [])]);
    const teams = [...ids].map(latest).filter((t): t is Team => t !== undefined).sort((a, b) => a.name.localeCompare(b.name));
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null, stats = parseStats(q.get('stats'), league), show = parseShow(q.get('show'));
    let lines: HistoryPoint[][] = [];
    if (team) {
        const read = (from: TeamStat['from'], table: string, extra: Record<string, string>) => {
            const cols = stats.filter((s) => s.from === from).flatMap((s) => [s.key, `${s.key}_rank`]);
            return cols.length ? retrieveRowsFrom<HistoryRow>(leagueSource(league), table, { team_id: String(team.team_id), ...extra, select: ['season', ...cols].join(','), order: 'season', limit: LIMIT }, TTL, true, NBA_READ_TIMEOUT_MS) : Promise.resolve([]);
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
