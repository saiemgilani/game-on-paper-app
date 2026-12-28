/** Page-side step of the /leaders/* boards and their /nfl twins: the controls, the read and the cache policy. */
import type { AstroGlobal } from 'astro';
import { sdvIngestStamp, sdvPin, type SdvPin } from '../resources/sdv';
import { retrieveSpecialTeams } from '../resources/specialTeams';
import { retrieveTeamLeaders } from '../resources/teamLeaders';
import { freshnessStamp } from '../utils/freshness';
import { parseSpecial, SPECIAL_BOARDS, type SpecialRow, type SpecialView } from '../utils/specialTeams';
import { advancedTeamMetrics, parseTeamLeaders, type FootballLeague, type TeamLeaderRow, type TeamLeadersView } from '../utils/teamLeaders';
import { ALL_TIME_CACHE } from './allTime';
import { uncacheable } from './player';

interface BoardRead<T> {
    /** null: the read failed */
    rows: T[] | null;
    stamp: ReturnType<typeof freshnessStamp> | null;
}
export type TeamLeadersLoad = BoardRead<TeamLeaderRow> & { metric: string; view: TeamLeadersView };
export type SpecialTeamsLoad = BoardRead<SpecialRow> & { view: SpecialView };

async function readBoard<T>(Astro: AstroGlobal, league: FootballLeague, table: string, read: (pin?: SdvPin) => Promise<T[] | null>, personalized = false): Promise<BoardRead<T>> {
    Astro.locals.league = league;
    const pin = sdvPin(await sdvIngestStamp(league, table));
    const rows = await read(pin);
    // a failed read is never cached, nor rows an ingest overtook: the page would hold them for three days
    if (personalized || rows === null || pin?.held === false) uncacheable(Astro);
    else try { (Astro as any).cache?.set(ALL_TIME_CACHE); } catch { /* cache provider absent in dev */ }
    return { rows, stamp: pin?.held ? freshnessStamp(pin.version) : null };
}

export async function loadTeamLeaders(Astro: AstroGlobal, league: FootballLeague): Promise<TeamLeadersLoad> {
    const advanced = advancedTeamMetrics(Astro.locals);
    const { metric, view } = parseTeamLeaders(Astro.url.searchParams, league, advanced);
    // Never prime the shared page cache with paid values, even before Plus launches.
    const personalized = advanced || !!Astro.locals.plusTeaser;
    return { metric, view, ...await readBoard(Astro, league, 'team_summaries', (pin) => retrieveTeamLeaders(league, metric, view, pin, advanced, Astro.url.searchParams.get('lsort')), personalized) };
}

export async function loadSpecialTeams(Astro: AstroGlobal, league: FootballLeague): Promise<SpecialTeamsLoad> {
    const view = parseSpecial(Astro.url.searchParams, league);
    return { view, ...await readBoard(Astro, league, SPECIAL_BOARDS[view.board].table, (pin) => retrieveSpecialTeams(league, view, pin)) };
}
