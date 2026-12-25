/**
 * The reads behind /stay-or-go ('cfb-stay-or-go'): the newest draft class's four-year deals, the players of ten finished drafts, and the
 * large contracts those players signed. Contracts are Over The Cap's through nflverse, which the free site may show and a paid page
 * may not (decided 2026-12-15): don't put this page or these reads behind Plus or Pro.
 */
import { retrieveRowsFrom } from './sdv';
import { leagueSource } from '../utils/league';
import { GOOD_DEAL, outcomeDrafts, type DraftedRow, type LaterDealRow, type RookieDealRow } from '../utils/stayOrGo';

const DAY = 24 * 60 * 60;
/** Ten drafts are about 2,550 players, and about 1,100 of their contracts are large ones. */
const LIMIT = 6000;

async function read<T>(table: string, query: Record<string, string>): Promise<T[]> {
    const rows = await retrieveRowsFrom<T>(leagueSource('nfl'), table, { ...query, limit: String(LIMIT) }, DAY, true, 8000);
    if (rows.length >= LIMIT) throw new Error(`nfl ${table} filled its ${LIMIT}-row limit`);
    return rows;
}

export interface StayReads { rookies: RookieDealRow[]; drafted: DraftedRow[]; deals: LaterDealRow[] }
export async function retrieveStayOrGo(draft: number): Promise<StayReads> {
    const [first, last] = outcomeDrafts(draft).map(String);
    const [rookies, drafted, deals] = await Promise.all([
        read<RookieDealRow>('contracts', { draft_year: String(draft), year_signed: String(draft), years: '4', select: 'draft_round,draft_overall,value,guaranteed' }),
        read<DraftedRow>('players', { draft_year__gte: first, draft_year__lte: last, draft_pick__isnull: 'false', select: 'draft_year,draft_pick,last_season' }),
        read<LaterDealRow>('contracts', { draft_year__gte: first, draft_year__lte: last, apy_cap_pct__gte: String(GOOD_DEAL), select: 'draft_year,draft_overall,year_signed,apy_cap_pct' }),
    ]);
    return { rookies, drafted, deals };
}
