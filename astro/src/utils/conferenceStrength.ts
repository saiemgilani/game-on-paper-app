/**
 * The college conference board ('bball-conferences', ACC-2026-0506): how strong each conference is, from its best teams to its
 * worst, and one conference's standings with what each team did in conference games alone. The ratings and national ranks are
 * the producer's (sdv-db team_strength); this averages them by conference and adds up the conference schedule.
 */
import type { GroupRow, TeamGroupRow } from '../resources/nbaShots';

export interface StrengthRow { team_id: number | string; wins: number | null; losses: number | null; adj_net_rtg: number | null; adj_net_rtg_rank: number | null }
/** One conference game, conference tournaments left out. */
export interface ConferenceGameRow { home_id: number | string; away_id: number | string; home_score: number | null; away_score: number | null; status_type_completed: boolean | null }

export interface ConferenceTeam {
    id: number;
    wins: number | null;
    losses: number | null;
    net: number;
    rank: number | null;
    confWins: number;
    confLosses: number;
    /** points a game over the opponent in conference games; null before the first */
    confMargin: number | null;
}
export interface ConferenceLine {
    id: string;
    name: string;
    /** 1 is the strongest average */
    rank: number;
    /** best rating first */
    teams: ConferenceTeam[];
    average: number;
    /** the average of the best and of the worst quarter of its teams, at least one team each */
    top: number;
    bottom: number;
    /** teams in the national top 50 */
    top50: number;
}

const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;

export function conferenceBoard(strength: readonly StrengthRow[], members: readonly TeamGroupRow[], groups: readonly GroupRow[], games: readonly ConferenceGameRow[]): ConferenceLine[] {
    const confOf = new Map(members.map((m) => [String(m.team_id), String(m.conference_id)]));
    const played = new Map<string, { w: number; l: number; diff: number }>();
    for (const g of games) {
        const home = String(g.home_id), away = String(g.away_id);
        // the schedule's own flag, and both teams in the same conference that season
        if (g.status_type_completed !== true || g.home_score == null || g.away_score == null || g.home_score === g.away_score || !confOf.has(home) || confOf.get(home) !== confOf.get(away)) continue;
        for (const [id, diff] of [[home, g.home_score - g.away_score], [away, g.away_score - g.home_score]] as const) {
            const p = played.get(id) ?? { w: 0, l: 0, diff: 0 };
            played.set(id, { w: p.w + (diff > 0 ? 1 : 0), l: p.l + (diff < 0 ? 1 : 0), diff: p.diff + diff });
        }
    }
    const byConf = new Map<string, ConferenceTeam[]>();
    for (const r of strength) {
        const id = String(r.team_id), conf = confOf.get(id);
        if (!conf || r.adj_net_rtg == null) continue;
        const p = played.get(id);
        byConf.set(conf, [...(byConf.get(conf) ?? []), {
            id: Number(id), wins: r.wins, losses: r.losses, net: r.adj_net_rtg, rank: r.adj_net_rtg_rank,
            confWins: p?.w ?? 0, confLosses: p?.l ?? 0, confMargin: p ? p.diff / (p.w + p.l) : null,
        }]);
    }
    const names = new Map(groups.map((g) => [String(g.group_id), String(g.short_name)]));
    return [...byConf].map(([id, list]) => {
        const teams = list.sort((a, b) => b.net - a.net || a.id - b.id);
        const quarter = Math.max(1, Math.round(teams.length / 4));
        const nets = teams.map((t) => t.net);
        return { id, name: names.get(id) ?? id, rank: 0, teams, average: mean(nets), top: mean(nets.slice(0, quarter)), bottom: mean(nets.slice(-quarter)), top50: teams.filter((t) => t.rank != null && t.rank <= 50).length };
    }).sort((a, b) => b.average - a.average || a.name.localeCompare(b.name)).map((c, i) => ({ ...c, rank: i + 1 }));
}

/** The conference's standings: by conference winning percentage, then conference margin, then rating. */
export function standings(c: ConferenceLine): ConferenceTeam[] {
    const pct = (t: ConferenceTeam) => (t.confWins + t.confLosses ? t.confWins / (t.confWins + t.confLosses) : -1);
    return [...c.teams].sort((a, b) => pct(b) - pct(a) || (b.confMargin ?? -999) - (a.confMargin ?? -999) || b.net - a.net);
}
