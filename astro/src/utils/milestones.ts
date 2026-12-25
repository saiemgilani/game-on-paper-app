/**
 * Season milestones (/milestones, 'cfb-milestones'): FBS players about to pass a round number of yards, and the ones who already have, from
 * the official box scores (`cfb.player_box`). Our season tables count yards play by play and leave out games against FCS teams, so they are
 * not used here.
 */
export type MilestoneStat = 'passing' | 'rushing' | 'receiving';
export const MILESTONES: Record<MilestoneStat, { heading: string; marks: number[] }> = {
    passing: { heading: 'Passing yards', marks: [3000, 4000, 5000] },
    rushing: { heading: 'Rushing yards', marks: [1000, 1500, 2000] },
    receiving: { heading: 'Receiving yards', marks: [1000, 1500] },
};
/** checked against known season totals from here on */
export const MILESTONE_FIRST_SEASON = 2014;

export interface MilestoneBoxRow { athlete_id: number | string | null; athlete_name: string | null; team_id: number | string; game_id: number | string; yards: string | number | null }
export interface MilestoneGame { game_id: number | string; start_date: string | null; completed: boolean | null; home_id: number | string | null; home_team: string | null; away_id: number | string | null; away_team: string | null }
export interface MilestoneTeam { id: string; name: string }

export interface MilestonePlayer {
    id: string; name: string; team: MilestoneTeam;
    yards: number; games: number;
    /** the next round number, and the yards to it */
    mark: number; need: number;
    /** his team's next game */
    next: { id: string; date: string; opponent: MilestoneTeam; home: boolean } | null;
}
export interface MilestoneBoard {
    stat: MilestoneStat;
    /** within one average game of the next mark: with a game to come, or finished just short */
    close: MilestonePlayer[]; short: MilestonePlayer[];
    /** how many have passed each mark */
    passed: { mark: number; count: number }[];
}

export function milestones(stat: MilestoneStat, rows: readonly MilestoneBoxRow[], teams: ReadonlyMap<string, string>, games: readonly MilestoneGame[], now: number): MilestoneBoard {
    const next = new Map<string, MilestonePlayer['next']>();
    for (const g of [...games].sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))) {
        // a canceled game stays unplayed in the table after its day
        if (g.completed || !g.start_date || Date.parse(g.start_date) < now - 86_400_000) continue;
        const home = { id: String(g.home_id), name: g.home_team ?? '' }, away = { id: String(g.away_id), name: g.away_team ?? '' };
        for (const [me, opponent] of [[home, away], [away, home]]) if (!next.has(me.id)) next.set(me.id, { id: String(g.game_id), date: g.start_date, opponent, home: me === home });
    }
    const players = new Map<string, { name: string; team: string; yards: number; games: Set<string> }>();
    for (const r of rows) {
        const id = Number(r.athlete_id), team = String(r.team_id), yards = Number(r.yards);
        // an id below zero is the team's own line
        if (!(id > 0) || !teams.has(team) || r.yards === null || !Number.isFinite(yards)) continue;
        const p = players.get(String(id)) ?? { name: r.athlete_name ?? '', team, yards: 0, games: new Set<string>() };
        if (p.games.has(String(r.game_id))) continue;
        p.yards += yards;
        p.games.add(String(r.game_id));
        players.set(String(id), p);
    }
    const marks = MILESTONES[stat].marks, all = [...players];
    const near = all.flatMap(([id, p]): MilestonePlayer[] => {
        const mark = marks.find((m) => m > p.yards);
        if (!mark || mark - p.yards > p.yards / p.games.size) return [];
        return [{ id, name: p.name, team: { id: p.team, name: teams.get(p.team)! }, yards: p.yards, games: p.games.size, mark, need: mark - p.yards, next: next.get(p.team) ?? null }];
    }).sort((a, b) => a.need - b.need || a.name.localeCompare(b.name));
    return {
        stat, close: near.filter((p) => p.next), short: near.filter((p) => !p.next),
        passed: marks.map((mark) => ({ mark, count: all.filter(([, p]) => p.yards >= mark).length })),
    };
}
