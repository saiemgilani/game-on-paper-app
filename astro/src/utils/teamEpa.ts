import { easternDate } from './gameInfo';

/** The two ESPN box rows in adv_team and the matching schedule use the same game and team IDs. */
export interface Game {
    game_id: number;
    home_id: number;
    home_team: string;
    away_id: number;
    away_team: string;
    completed: boolean;
    start_date: string;
    season_type_id: number;
}

export interface TeamBox {
    game_id: number;
    pos_team_id: number;
    EPA_overall_offense: number;
    EPA_special_teams: number;
    EPA_rushing_overall: number;
    EPA_passing_overall: number;
}

export const series = {
    offense: 'Offense', defense: 'Defense', special: 'Net special teams',
    pass: 'Passing', rush: 'Rushing',
};
export const metrics = Object.keys(series) as (keyof typeof series)[];
type Values = Record<keyof typeof series, number>;

function validDate(value: string) {
    const time = Date.parse(value);
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

/** July through June keeps the playoff games in the preceding football season. */
function footballYear(value: string) {
    return Number(value.slice(0, 4)) - (value.slice(5, 7) < '07' ? 1 : 0);
}

export function seasonsForRange(from: string, to: string, available: number[]) {
    if (!validDate(from) || !validDate(to) || from > to) return [];
    const start = footballYear(from);
    const end = footballYear(to);
    if (end - start >= 4) return [];
    const years = Array.from({ length: end - start + 1 }, (_, i) => start + i);
    return years.every(year => available.includes(year)) ? years : [];
}

function gameValues(pair: TeamBox[], team: number, opponent: number): Values | string {
    if (pair.length === 0) return 'No team boxes';
    if (pair.length === 1) return 'Only one team box';
    const own = pair.find(row => row.pos_team_id === team);
    const other = pair.find(row => row.pos_team_id === opponent);
    if (pair.length !== 2 || !own || !other || team === opponent) return 'Conflicting team boxes';
    // Do not coerce a missing defense or kicking value to zero by negating or subtracting null.
    if (![own.EPA_overall_offense, other.EPA_overall_offense, own.EPA_special_teams, other.EPA_special_teams,
        own.EPA_passing_overall, own.EPA_rushing_overall].every(Number.isFinite)) return 'Incomplete EPA values';
    return {
        offense: own.EPA_overall_offense, defense: -other.EPA_overall_offense,
        special: own.EPA_special_teams - other.EPA_special_teams,
        pass: own.EPA_passing_overall, rush: own.EPA_rushing_overall,
    };
}

export function teamTimeline(schedule: Game[], boxes: TeamBox[], team: number, from: string, to: string) {
    const pairs = new Map<number, TeamBox[]>();
    for (const box of boxes) {
        const rows = pairs.get(box.game_id) ?? [];
        rows.push(box);
        pairs.set(box.game_id, rows);
    }
    const teams = new Map<number, string>();
    const seen = new Set<number>();
    const totals: Values = { offense: 0, defense: 0, special: 0, pass: 0, rush: 0 };
    const games = [];
    const missing = [];
    // Build the picker once, then sort only this team's games (four CFB seasons can exceed 15,000 fixtures).
    const finals: Game[] = [];
    for (const g of schedule) {
        if (g.completed !== true || ![2, 3].includes(g.season_type_id)) continue;
        // An archived team can have scheduled finals but no published boxes.
        // Keep its identity and picker selection without listing every uncovered opponent.
        const hasBox = pairs.has(g.game_id);
        if (hasBox || g.home_id === team) teams.set(g.home_id, g.home_team);
        if (hasBox || g.away_id === team) teams.set(g.away_id, g.away_team);
        if (g.home_id === team || g.away_id === team) finals.push(g);
    }
    finals.sort((a, b) => Date.parse(a.start_date) - Date.parse(b.start_date) || a.game_id - b.game_id);
    for (const g of finals) {
        const pair = pairs.get(g.game_id);
        const home = g.home_id === team;
        if (!Number.isSafeInteger(g.game_id) || seen.has(g.game_id)) throw new Error('Invalid or duplicate schedule game');
        seen.add(g.game_id);
        const date = easternDate(g.start_date);
        if (!date) throw new Error('Missing kickoff date');
        if (date < from || date > to) continue;
        const opponent = home ? g.away_team : g.home_team;
        const values = gameValues(pair ?? [], team, home ? g.away_id : g.home_id);
        if (typeof values === 'string') {
            missing.push({ id: g.game_id, date, opponent, reason: values });
            continue;
        }
        for (const metric of metrics) totals[metric] += values[metric];
        games.push({ id: g.game_id, date, opponent, values, running: { ...totals } });
    }
    return { games, missing, teams: [...teams].sort((a, b) => a[1].localeCompare(b[1])), name: teams.get(team), totals };
}
