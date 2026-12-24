/** Team history ('bball-team-history', ACC-2026-0528): one team's season numbers over every season we have, as the number or its rank that season. */
import { isNcaaDashboards } from '../basketball/dashboards';
import type { BasketballLeague } from './league';

export const MAX_STATS = 3;
export const SHOW = ['value', 'rank'] as const;
export type Show = (typeof SHOW)[number];
export type HistoryRow = Record<string, number | string | null | undefined> & { season: number | string };
export interface TeamStat { key: string; label: string; hover: string; group: string; from: 'rates' | 'strength'; fmt: 'pct' | 'dec' | 'dec3' | 'signed' }

const stat = (key: string, label: string, hover: string, group: string, fmt: TeamStat['fmt'], from: TeamStat['from'] = 'rates'): TeamStat => ({ key, label, hover, group, from, fmt });
/** The team page's season block, in its order; every one has the producer's `<key>_rank` (1 is best; fastest for pace). */
export const teamStats = (league: BasketballLeague): TeamStat[] => [
    stat('adj_net_rtg', isNcaaDashboards(league) ? 'Adj. EM' : 'Adj. net', 'Points per 100 possessions better than an average opponent on a neutral court', 'Strength', 'signed', 'strength'),
    stat('adj_off_rtg', isNcaaDashboards(league) ? 'Adj. O' : 'Adj. ORtg', 'Points scored per 100 possessions, adjusted for the opponents', 'Strength', 'dec', 'strength'),
    stat('adj_def_rtg', isNcaaDashboards(league) ? 'Adj. D' : 'Adj. DRtg', 'Points allowed per 100 possessions, adjusted for the opponents', 'Strength', 'dec', 'strength'),
    stat('sos', 'SOS', 'Strength of schedule: the opponents\' average adjusted net rating', 'Strength', 'signed', 'strength'),
    stat('net_rtg', 'Net', 'ORtg minus DRtg', 'Per 100 possessions', 'signed'), stat('off_rtg', 'ORtg', 'Points scored per 100 possessions', 'Per 100 possessions', 'dec'),
    stat('def_rtg', 'DRtg', 'Points allowed per 100 possessions', 'Per 100 possessions', 'dec'), stat('pace', isNcaaDashboards(league) ? 'Tempo' : 'Pace', `Possessions per ${league === 'nba' ? 48 : 40} minutes`, 'Per 100 possessions', 'dec'),
    stat('efg_pct', 'eFG%', 'Effective field-goal percentage', 'Offense', 'pct'), stat('tov_pct', 'TOV%', 'Turnovers per possession', 'Offense', 'pct'),
    stat('orb_pct', 'ORB%', 'Offensive rebounds over offensive-rebound chances', 'Offense', 'pct'), stat('ft_rate', 'FT rate', 'Free-throw attempts per field-goal attempt', 'Offense', 'dec3'),
    stat('opp_efg_pct', 'Opp. eFG%', "The opponents' effective field-goal percentage", 'Defense', 'pct'), stat('opp_tov_pct', 'Opp. TOV%', "The opponents' turnovers per possession", 'Defense', 'pct'),
    stat('opp_orb_pct', 'Opp. ORB%', "The opponents' offensive rebounds over their chances", 'Defense', 'pct'), stat('opp_ft_rate', 'Opp. FT rate', "The opponents' free-throw attempts per field-goal attempt", 'Defense', 'dec3'),
];
export const parseStats = (raw: string | null, league: BasketballLeague): TeamStat[] => {
    const all = teamStats(league), asked = [...new Set((raw ?? '').split(','))].flatMap((k) => all.find((s) => s.key === k) ?? []).slice(0, MAX_STATS);
    return asked.length ? asked : all.slice(0, 3);
};
export const parseShow = (raw: string | null): Show => (raw === 'rank' ? 'rank' : 'value');

export interface HistoryPoint { season: number; value: number; rank: number | null }
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** One stat's seasons, oldest first; a season without the number is left out. */
export function statHistory(rates: readonly HistoryRow[], strength: readonly HistoryRow[], s: TeamStat): HistoryPoint[] {
    return (s.from === 'rates' ? rates : strength).flatMap((r) => { const value = num(r[s.key]); return value === null ? [] : [{ season: Number(r.season), value, rank: num(r[`${s.key}_rank`]) }]; }).sort((a, b) => a.season - b.season);
}
