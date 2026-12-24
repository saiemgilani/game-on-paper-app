/**
 * Every FBS player at a position with his season's numbers (/players/positions/<key>, 'cfb-player-lists'): offense, defense and
 * specialists. The numbers and columns are the roster page's (utils/depthChart.ts), and the positions that have a score
 * (utils/playerScores.ts) lead with it. Linemen on offense and long snappers have no list: the plays name none of them. Pure:
 * routes/playerTools.ts reads the rows.
 */
import { GROUPS, statCells, type KickRow, type PassingRow, type PuntRow, type StatColumn, type TackleRow, type UsageRow } from './depthChart';
import { targetsUsable, type PlayerScore, type PositionScores, type ScorePosition } from './playerScores';

export interface PlayerList { key: string; group: string; title: string; noun: string; score: ScorePosition | null; first: string; positions: string[]; columns: StatColumn[] }
const list = (key: string, group: string, noun: string, first: string, score: ScorePosition | null = null): PlayerList => {
    const g = GROUPS.find((x) => x.key === group)!;
    return { key, group, title: g.title, noun, score, first, positions: g.positions, columns: g.columns };
};
export const PLAYER_LISTS: PlayerList[] = [
    list('qb', 'QB', 'quarterback', 'dropbacks', 'QB'), list('rb', 'RB', 'running back', 'touches', 'RB'), list('wr', 'WR', 'wide receiver', 'targets', 'WR'),
    list('te', 'TE', 'tight end', 'targets'), list('dl', 'DL', 'defensive lineman', 'tackles'), list('lb', 'LB', 'linebacker', 'tackles'), list('db', 'DB', 'defensive back', 'tackles'),
    list('k', 'K', 'kicker', 'fg'), list('p', 'P', 'punter', 'punts', 'P'),
];
export const playerList = (key: string | undefined): PlayerList | null => PLAYER_LISTS.find((l) => l.key === key) ?? null;
export const CLASSES = { FR: 'Freshmen', SO: 'Sophomores', JR: 'Juniors', SR: 'Seniors' } as const;
export type ClassKey = keyof typeof CLASSES;
export const PAGE_SIZE = 100;

export interface ListEntry {
    id: string; name: string; teamId: number; team: string; conference: string | null; year: string | null; games: number | null;
    stats: Record<string, number | string | null>;
    /** what each column sorts by: made field goals for "12-15" */
    order: Record<string, number | null>;
    score: PlayerScore | null; rank: number | null;
}
export interface ListSource {
    usage?: UsageRow; passing?: PassingRow; tackles?: TackleRow; kicking?: KickRow; punting?: PuntRow;
    id: number | string; name: string | null; teamId: number; games: number | null;
}
/** The columns a season shows: EPA rests on named targets, so it goes where incompletions rarely name one. */
export const listColumns = (l: PlayerList, season: number): StatColumn[] =>
    l.columns.filter((c) => c.key !== 'epa' || l.group === 'QB' || targetsUsable(season));

export function listEntries(l: PlayerList, sources: ListSource[], teams: { team_id: number; pos_team: string | null; conference: string | null }[], scores: PositionScores | null, classes: Record<string, string> | null): ListEntry[] {
    const byTeam = new Map(teams.map((t) => [Number(t.team_id), t]));
    const scored = new Map((scores?.players ?? []).map((p, i) => [`${p.id}|${p.teamId}`, { p, rank: i + 1 }]));
    return sources.flatMap((s) => {
        const team = byTeam.get(Number(s.teamId)), id = String(s.id);
        if (!team || !(Number(s.id) > 0)) return [];
        const cells = statCells(l.group, s), stats = Object.fromEntries(l.columns.map((c) => [c.key, cells[c.key] ?? null]));
        const order = Object.fromEntries(l.columns.map((c) => [c.key, c.key === 'fg' ? s.kicking?.fg_attempts ? s.kicking.fg_made : null : c.key === 'xp' ? s.kicking?.xp_attempts ? s.kicking.xp_made : null : stats[c.key] as number | null]));
        // a row with nothing in the position's own column is a player who did something else: a safety's punt
        if (!l.columns.some((c) => order[c.key] !== null && order[c.key] !== 0)) return [];
        const hit = scored.get(`${id}|${team.team_id}`);
        return [{ id, name: s.name ?? '', teamId: Number(s.teamId), team: team.pos_team ?? '', conference: team.conference, year: classes?.[id] ?? null, games: s.games, stats, order, score: hit?.p ?? null, rank: hit?.rank ?? null }];
    });
}

export interface ListView { sort: string; ascending: boolean; team: number | null; conference: string | null; year: ClassKey | null; page: number }
export function listView(q: URLSearchParams, columns: StatColumn[], scored: boolean, first: string, entries: ListEntry[], hasClass: boolean): ListView {
    const keys = [...(scored ? ['score'] : []), ...columns.map((c) => c.key)];
    const sort = q.get('sort') ?? '', conference = q.get('conference'), year = q.get('class'), team = Number(q.get('team'));
    return {
        sort: keys.includes(sort) ? sort : scored ? 'score' : first,
        ascending: q.get('dir') === 'asc',
        team: entries.some((e) => e.teamId === team) ? team : null,
        conference: entries.some((e) => e.conference === conference) ? conference : null,
        year: hasClass && year !== null && Object.hasOwn(CLASSES, year) ? year as ClassKey : null,
        page: Math.max(1, Math.floor(Number(q.get('page'))) || 1),
    };
}
/** The players the view keeps, in its order; one without the sorted number is last both ways. */
export function listRows(entries: ListEntry[], v: ListView): ListEntry[] {
    const of = (e: ListEntry) => (v.sort === 'score' ? e.score?.value ?? null : e.order[v.sort] ?? null);
    return entries.filter((e) => (v.team === null || e.teamId === v.team) && (v.conference === null || e.conference === v.conference) && (v.year === null || e.year === v.year))
        .sort((a, b) => {
            const x = of(a), y = of(b);
            if (x === null || y === null) return (x === null ? 1 : 0) - (y === null ? 1 : 0) || a.name.localeCompare(b.name);
            return (v.ascending ? x - y : y - x) || a.name.localeCompare(b.name);
        });
}
