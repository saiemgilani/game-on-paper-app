/** Page-side step of the Team Leaders board (/leaders/teams and the /nfl twin): the controls, the read and the cache policy. */
import type { AstroGlobal } from 'astro';
import { sdvIngestStamp, sdvPin } from '../resources/sdv';
import { retrieveTeamLeaders } from '../resources/teamLeaders';
import { freshnessStamp } from '../utils/freshness';
import { parseTeamLeaders, type FootballLeague, type TeamLeaderRow, type TeamLeadersView } from '../utils/teamLeaders';
import { ALL_TIME_CACHE } from './allTime';

export interface TeamLeadersLoad {
    metric: string;
    view: TeamLeadersView;
    /** null: the read failed */
    rows: TeamLeaderRow[] | null;
    stamp: ReturnType<typeof freshnessStamp> | null;
}

export async function loadTeamLeaders(Astro: AstroGlobal, league: FootballLeague): Promise<TeamLeadersLoad> {
    Astro.locals.league = league;
    const { metric, view } = parseTeamLeaders(Astro.url.searchParams, league);
    const pin = sdvPin(await sdvIngestStamp(league, 'team_summaries'));
    const rows = await retrieveTeamLeaders(league, metric, view, pin);
    // the all-time player boards' policy (routes/allTime.ts): a failed read is never cached
    try { (Astro as any).cache?.set(rows === null ? false : ALL_TIME_CACHE); } catch { /* cache provider absent in dev */ }
    if (rows === null) {
        try { Astro.response?.headers?.set('Cache-Control', 'no-store'); } catch { /* as above */ }
    }
    return { metric, view, rows, stamp: pin?.held ? freshnessStamp(pin.version) : null };
}
