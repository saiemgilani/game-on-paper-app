/**
 * A college team's roster by position, in the order its players were used (/team/<id>/roster, 'cfb-depth-chart'). No school's
 * depth chart is read: the order is starts, then the position's own workload, from the box scores and play-by-play. Pure:
 * resources/depthChart.ts reads the rows.
 */
import { roundNumber } from './numberDisplay';
import { ROSTER_PORTAL_FIRST_SEASON } from './rosterBoard';

export interface RosterRow {
    athlete_id: number; full_name: string | null; jersey: string | null; position_abbreviation: string | null;
    experience_abbreviation: string | null; height: number | null; weight: number | null;
    birth_place_city: string | null; birth_place_state: string | null; birth_place_country: string | null;
}
/** One start: game_rosters rows with `starter` true. A game whose box score lists no starters has none for either team. */
export interface StartRow { athlete_id: number; game_id: number }
export interface UsageRow { player_id: number | string; touches: number | null; targets: number | null; opportunities: number | null; rush_yards: number | null; receiving_yards: number | null; touchdowns: number | null; epa_per_opportunity: number | null; rushes?: number | null; rush_epa?: number | null; games: number | null }
export interface PassingRow { player_id: number | string; dropbacks: number | null; EPAplay: number | null; yards: number | null; passing_td: number | null; pass_int: number | null; games: number | null }
export interface TackleRow { player_id: number | string; tackles: number | null; assists: number | null; tackle_share: number | null; games: number | null }
export interface KickRow { player_id: number | string; fg_made: number | null; fg_attempts: number | null; fg_long: number | null; xp_made: number | null; xp_attempts: number | null; kickoffs: number | null; games: number | null }
export interface PuntRow { player_id: number | string; punts: number | null; punt_avg: number | null; punt_inside_20: number | null; games: number | null }

/** One roster spot the season before, any division. */
export interface PreviousRow { athlete_id: number; team_id: number | string; team_location: string | null }

export interface DepthRows {
    roster: RosterRow[]; starts: StartRow[]; usage: UsageRow[]; passing: PassingRow[]; tackles: TackleRow[]; kicking: KickRow[]; punting: PuntRow[];
    /** null or left out: not read, so nobody is called a transfer */
    previous?: PreviousRow[] | null;
}

export type Role = 'Starter' | 'Spot starter' | 'Played' | 'Reserve';
export interface StatColumn { key: string; label: string; hover?: string; format: 'count' | 'percent' | 'rate' | 'epa' | 'text' }
export interface DepthPlayer {
    id: string; name: string; jersey: string | null; position: string; year: string | null; size: string | null; hometown: string | null;
    /** starts, or games with a stat in his position's tables when that is more */
    games: number;
    /** the other college team whose roster he was on the season before */
    previous: { id: string; name: string } | null;
    starts: number; role: Role; stats: Record<string, number | string | null>;
    /** he has passing, rushing or receiving rows, so the site has a page for him */
    linked: boolean;
}
export interface DepthGroup { key: string; title: string; columns: StatColumn[]; players: DepthPlayer[] }

const SKILL: StatColumn[] = [
    { key: 'touches', label: 'Touches', hover: 'Carries and catches', format: 'count' }, { key: 'targets', label: 'Targets', format: 'count' },
    { key: 'yards', label: 'Yards', hover: 'Rushing and receiving', format: 'count' }, { key: 'td', label: 'TD', format: 'count' },
    { key: 'epa', label: 'EPA/Opp', hover: 'EPA per carry or target', format: 'epa' },
];
const DEFENSE: StatColumn[] = [
    { key: 'tackles', label: 'Tackles', hover: 'Solo and assisted', format: 'count' },
    { key: 'share', label: 'Tackle %', hover: "Share of the team's tackles in the games he made one, an assist counting half", format: 'percent' },
];
/**
 * The first season whose roster rows carry that season's class, size and number (ACC-2026-0620). Earlier rows hold the player's last-known
 * ones: a 2019 freshman reads as the senior he became. Hometown and name do not change, and position is shown as the source has it.
 */
export const ROSTER_DETAIL_FIRST_SEASON = 2025;
/** The first season with positions: the rosters of 2004 to 2013 have none for 91% to 100% of players, and 2014's lack 1%. */
export const DEPTH_FIRST_SEASON = 2014;
/** The seasons a team has a roster page for, oldest first. */
export const depthSeasons = (seasons: readonly number[]): number[] => seasons.filter((s) => s >= DEPTH_FIRST_SEASON).sort((a, b) => a - b);
/** Rosters carry the ids that show a player on another team the year before from here on (as utils/rosterBoard.ts has it). */
export const PREVIOUS_FIRST_SEASON = ROSTER_PORTAL_FIRST_SEASON;

/** In the order a depth chart lists them; `use` orders players with the same number of starts. */
export const GROUPS: { key: string; title: string; positions: string[]; columns: StatColumn[]; use: string }[] = [
    { key: 'QB', title: 'Quarterbacks', positions: ['QB'], use: 'dropbacks', columns: [
        { key: 'dropbacks', label: 'Dropbacks', format: 'count' }, { key: 'epa', label: 'EPA/DB', hover: 'EPA per dropback', format: 'epa' },
        { key: 'yards', label: 'Yards', format: 'count' }, { key: 'td', label: 'TD', format: 'count' }, { key: 'int', label: 'INT', format: 'count' },
        { key: 'rushes', label: 'Rushes', format: 'count' }, { key: 'rushEpa', label: 'EPA/Rush', format: 'epa' }] },
    { key: 'RB', title: 'Running Backs', positions: ['RB', 'FB', 'HB', 'TB'], use: 'touches', columns: SKILL },
    { key: 'WR', title: 'Wide Receivers', positions: ['WR'], use: 'targets', columns: SKILL },
    { key: 'TE', title: 'Tight Ends', positions: ['TE'], use: 'targets', columns: SKILL },
    { key: 'OL', title: 'Offensive Line', positions: ['OL', 'OT', 'OG', 'G', 'C', 'T'], use: 'starts', columns: [] },
    { key: 'DL', title: 'Defensive Line', positions: ['DL', 'DE', 'DT', 'NT', 'EDGE'], use: 'tackles', columns: DEFENSE },
    { key: 'LB', title: 'Linebackers', positions: ['LB', 'ILB', 'OLB'], use: 'tackles', columns: DEFENSE },
    { key: 'DB', title: 'Defensive Backs', positions: ['DB', 'CB', 'S', 'SAF', 'FS', 'SS'], use: 'tackles', columns: DEFENSE },
    { key: 'K', title: 'Kickers', positions: ['PK', 'K'], use: 'kicks', columns: [
        { key: 'fg', label: 'FG', format: 'text' }, { key: 'long', label: 'Long', format: 'count' }, { key: 'xp', label: 'XP', format: 'text' }] },
    { key: 'P', title: 'Punters', positions: ['P'], use: 'punts', columns: [
        { key: 'punts', label: 'Punts', format: 'count' }, { key: 'avg', label: 'Avg', format: 'rate' }, { key: 'in20', label: 'Inside 20', format: 'count' }] },
    { key: 'LS', title: 'Long Snappers', positions: ['LS'], use: 'starts', columns: [] },
    { key: 'OTHER', title: 'Position Not Listed', positions: [], use: 'touches', columns: [] },
];

export const inches = (h: number | null) => (h ? `${Math.floor(h / 12)}'${Math.round(h % 12)}"` : null);
const sum = (...v: (number | null | undefined)[]) => (v.every((x) => x == null) ? null : v.reduce<number>((n, x) => n + (x ?? 0), 0));

/**
 * What the season's numbers call him, by one rule: a starter started at least half of the games whose starters are listed; a spot
 * starter started any; "played" has a carry, target, dropback, tackle or kick on record but no start; everyone else is a reserve. A lineman or
 * snapper who only comes off the bench has no such record, so he reads as a reserve.
 */
export const roleOf = (starts: number, listed: number, used: boolean): Role =>
    (starts > 0 && starts * 2 >= listed ? 'Starter' : starts > 0 ? 'Spot starter' : used ? 'Played' : 'Reserve');

/** A player's numbers by column key, from whichever stat rows he has. The group decides whose yards and EPA count. */
export function statCells(group: string, row: { usage?: UsageRow; passing?: PassingRow; tackles?: TackleRow; kicking?: KickRow; punting?: PuntRow }): Record<string, number | string | null> {
    const { usage: u, passing: q, tackles: t, punting: n } = row, k = row.kicking;
    const kick = k && (k.fg_attempts || k.xp_attempts || k.kickoffs) ? k : undefined;
    return {
        touches: u?.touches ?? null, targets: u?.targets ?? null, tackles: sum(t?.tackles, t?.assists), share: t?.tackle_share ?? null,
        ...(group === 'QB' ? { dropbacks: q?.dropbacks ?? null, epa: q?.EPAplay ?? null, yards: q?.yards ?? null, td: q?.passing_td ?? null, int: q?.pass_int ?? null,
                rushes: u?.rushes ?? null, rushEpa: u?.rushes && typeof u.rush_epa === 'number' ? u.rush_epa / u.rushes : null }
            : { yards: u ? sum(u.rush_yards, u.receiving_yards) : null, td: u?.touchdowns ?? null, epa: u?.epa_per_opportunity ?? null }),
        kicks: sum(kick?.fg_attempts, kick?.xp_attempts, kick?.kickoffs), fg: kick?.fg_attempts ? `${kick.fg_made ?? 0}-${kick.fg_attempts}` : null,
        long: kick?.fg_made ? kick.fg_long : null, xp: kick?.xp_attempts ? `${kick.xp_made ?? 0}-${kick.xp_attempts}` : null,
        punts: n?.punts || null, avg: n?.punts ? n.punt_avg : null, in20: n?.punts ? n.punt_inside_20 : null,
    };
}
/** How a column prints. */
export const statText = (c: Pick<StatColumn, 'format'>, v: number | string | null): string => (v === null || typeof v === 'string' ? v ?? '—'
    : c.format === 'percent' ? `${roundNumber(v * 100, 1, 1)}%` : c.format === 'epa' ? roundNumber(v, 2, 2) : c.format === 'rate' ? roundNumber(v, 1, 1) : roundNumber(v, 0, 0));

/** The roster in a few numbers, for the tiles above the tables. */
export interface MakeUp {
    /** FR to SR, only the classes on the roster; a player with none listed is left out */
    classes: { key: string; label: string; n: number }[];
    /** null when last season's rosters were not read */
    transfers: { n: number; starters: number } | null;
    starters: number;
    /** the most common home states, most first */
    states: { state: string; n: number }[];
}
const CLASSES = [['FR', 'Freshmen'], ['SO', 'Sophomores'], ['JR', 'Juniors'], ['SR', 'Seniors']] as const;
/** Where each player was the season before, when it was one other team: a player listed on this team or on two others is not called a transfer. */
export function previousTeams(teamId: string, rows: readonly PreviousRow[]): Map<string, { id: string; name: string }> {
    const seen = new Map<string, Map<string, string>>();
    for (const r of rows) {
        const id = String(r.athlete_id);
        if (!seen.has(id)) seen.set(id, new Map());
        seen.get(id)!.set(String(r.team_id), r.team_location ?? '');
    }
    return new Map([...seen].flatMap(([id, teams]) => {
        const [[from, name]] = teams;
        return teams.size === 1 && from !== teamId && name ? [[id, { id: from, name }] as const] : [];
    }));
}

export function depthChart(rows: DepthRows, teamId = ''): { groups: DepthGroup[]; listedGames: number; players: number; makeUp: MakeUp } {
    const by = <T extends { player_id: number | string }>(list: T[]) => new Map(list.map((r) => [String(r.player_id), r]));
    const usage = by(rows.usage), passing = by(rows.passing), tackles = by(rows.tackles), kicking = by(rows.kicking), punting = by(rows.punting);
    const before = previousTeams(teamId, rows.previous ?? []);
    const games = new Set(rows.starts.map((r) => String(r.game_id)));
    const starts = new Map<string, Set<string>>();
    for (const r of rows.starts) {
        const id = String(r.athlete_id);
        if (!starts.has(id)) starts.set(id, new Set());
        starts.get(id)!.add(String(r.game_id));
    }
    const groups = GROUPS.map((g) => ({ g, players: [] as { p: DepthPlayer; use: number }[] }));
    const other = groups[groups.length - 1];
    for (const r of new Map(rows.roster.map((x) => [String(x.athlete_id), x])).values()) {
        const id = String(r.athlete_id), pos = (r.position_abbreviation ?? '').toUpperCase();
        const slot = groups.find(({ g }) => g.positions.includes(pos)) ?? other;
        const u = usage.get(id), q = passing.get(id), t = tackles.get(id), k = kicking.get(id), n = punting.get(id);
        const started = starts.get(id)?.size ?? 0;
        const all: Record<string, number | string | null> = { starts: started, ...statCells(slot.g.key, { usage: u, passing: q, tackles: t, kicking: k, punting: n }) };
        const used = [u?.opportunities, q?.dropbacks, all.tackles as number | null, all.kicks as number | null, n?.punts].some((v) => (v ?? 0) > 0);
        const home = [r.birth_place_city, r.birth_place_state ?? r.birth_place_country].filter(Boolean).join(', ');
        const size = [inches(r.height), r.weight ? `${Math.round(r.weight)}` : null].filter(Boolean).join(', ');
        slot.players.push({
            use: Number(all[slot.g.use] ?? 0),
            p: {
                id, name: r.full_name ?? '', jersey: r.jersey || null, position: pos && pos !== '-' ? pos : '', year: r.experience_abbreviation, size: size || null, hometown: home || null,
                games: Math.max(started, u?.games ?? 0, q?.games ?? 0, t?.games ?? 0, k?.games ?? 0, n?.games ?? 0), previous: before.get(id) ?? null,
                starts: started, role: roleOf(started, games.size, used), linked: (u?.opportunities ?? 0) > 0 || (q?.dropbacks ?? 0) > 0,
                stats: Object.fromEntries(slot.g.columns.map((c) => [c.key, all[c.key] ?? null])),
            },
        });
    }
    const ROLES: Role[] = ['Starter', 'Spot starter', 'Played', 'Reserve'];
    const everyone = groups.flatMap((x) => x.players.map(({ p }) => p));
    const moved = everyone.filter((p) => p.previous);
    const states = new Map<string, number>();
    for (const r of new Map(rows.roster.map((x) => [String(x.athlete_id), x])).values()) if (r.birth_place_state) states.set(r.birth_place_state, (states.get(r.birth_place_state) ?? 0) + 1);
    return {
        makeUp: {
            classes: CLASSES.map(([key, label]) => ({ key, label, n: everyone.filter((p) => p.year === key).length })).filter((c) => c.n > 0),
            transfers: rows.previous ? { n: moved.length, starters: moved.filter((p) => p.role === 'Starter').length } : null,
            starters: everyone.filter((p) => p.role === 'Starter').length,
            states: [...states].map(([state, n]) => ({ state, n })).sort((a, b) => b.n - a.n || a.state.localeCompare(b.state)).slice(0, 3),
        },
        listedGames: games.size,
        players: groups.reduce((n, x) => n + x.players.length, 0),
        groups: groups.filter((x) => x.players.length > 0).map(({ g, players }) => ({
            key: g.key, title: g.title, columns: g.columns,
            players: players.sort((a, b) => b.p.starts - a.p.starts || ROLES.indexOf(a.p.role) - ROLES.indexOf(b.p.role) || b.use - a.use || a.p.name.localeCompare(b.p.name)).map((x) => x.p),
        })),
    };
}
