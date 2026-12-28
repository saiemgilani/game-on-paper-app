/** The Team Leaders board's one read of `{league}.team_summaries` ('team-leaders'; utils/teamLeaders.ts). */
import { LEAGUES, leagueSource } from '../utils/league';
import {
    floorColumn, lowLeads, playsColumn, teamLeaderColumns, TEAM_LEADERS_LIMIT, TEAM_LEADERS_MIN_PLAYS,
    type FootballLeague, type TeamLeaderRow, type TeamLeadersView,
} from '../utils/teamLeaders';
import { requestTable, type SdvPin } from './sdv/transport';

/** Every team-season since 2004 is 2,907 rows (2026-12-22). A read that fills this throws rather than average part of the table. */
const PROGRAM_ROWS_LIMIT = 5000;
const TIMEOUT_MS = 20_000;

export function teamLeadersQuery(league: FootballLeague, metric: string, view: TeamLeadersView, advanced = true, localSort: string | null = null): URLSearchParams {
    const display = teamLeaderColumns(metric, advanced, localSort);
    metric = display[0];
    const programs = view.kind === 'programs';
    const columns = programs ? [metric, playsColumn(metric)] : display.flatMap((m) => [m, ...(hasRank(m) ? [`${m}_rank`] : [])]);
    const q = new URLSearchParams({
        select: [...new Set(['season', 'team_id', 'pos_team', 'conference', ...(league === 'nfl' && view.kind === 'season' ? ['division'] : []), ...columns])].join(','),
        order: programs ? 'season' : `${lowLeads(metric) ? '' : '-'}${metric}`,
        limit: String(programs ? PROGRAM_ROWS_LIMIT : view.kind === 'season' ? 200 : TEAM_LEADERS_LIMIT),
        // drops the rows without the stat, which a descending order would list first
        [`${metric}__gte`]: '-1000000',
    });
    if (view.kind === 'season') q.set('season', String(view.season));
    else {
        q.set('season__gte', String(LEAGUES[league].seasons[0]));
        q.set(`${floorColumn(metric)}__gte`, String(TEAM_LEADERS_MIN_PLAYS));
    }
    return q;
}

/** The counts the producer publishes without a rank, in both leagues' tables; asking for one is a 400 (test/fixtures/team-leaders.json `ranked`). */
export const hasRank = (metric: string): boolean => !/^(total_(gained|available)_yards|plays|drives)_(off|def)(_pass|_rush)?$/.test(metric);

/** `null` when the read failed, so the page says the board is unavailable rather than showing an empty one as the truth. */
export async function retrieveTeamLeaders(league: FootballLeague, metric: string, view: TeamLeadersView, pin?: SdvPin, advanced = true, localSort: string | null = null): Promise<TeamLeaderRow[] | null> {
    try {
        const body = await requestTable<TeamLeaderRow>('team_summaries', {
            source: leagueSource(league), query: teamLeadersQuery(league, metric, view, advanced, localSort), cacheTTL: 60 * 60 * 24 * 3, strict: true, timeoutMs: TIMEOUT_MS, pin,
        });
        if (view.kind === 'programs' && body.data.length >= PROGRAM_ROWS_LIMIT) throw new Error(`more than ${PROGRAM_ROWS_LIMIT} team-seasons`);
        return body.data;
    } catch (err) {
        console.error(`ERROR while loading ${league} team leaders by ${metric}: ${err}`);
        return null;
    }
}
