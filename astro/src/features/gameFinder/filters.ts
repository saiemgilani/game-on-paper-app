/**
 * The game finder's URL (BB-G57; every league, ACC-2026-0355): `/<league>/games/find?pts=40&reb=10&from=2020&to=2026&type=2&ha=home&res=W&team=13&opp=2&unit=player`
 * (`/games/find` for college football), and the Data API query it becomes (sdv-db's `/v1/<league>/game_finder`, BB-D41). Pure,
 * so the page and the tests share it. `type` also takes a playoff round in basketball (`type=finals`, FINDER_ROUNDS).
 *
 * Every threshold is "at least N"; `sort=fga` lists the highest of a stat first and `sort=fga-low` the lowest (ACC-2026-0508), alone or with
 * thresholds. The whitelist is the only thing between the query string and the API; the route answers 400 to
 * an unknown key, so an unlisted one would turn the page into "unavailable" rather than a quiet unfiltered list, and is dropped here.
 */
import { isBasketball, type League } from '../../utils/league';

export type FinderUnit = 'player' | 'team' | 'coach';

export const FINDER_UNITS: readonly FinderUnit[] = ['player', 'team', 'coach'];

export interface FinderStat { label: string; title: string; units?: readonly FinderUnit[]; group?: string; nflOnly?: boolean }

/** Basketball's folded group: the page shows one of its columns only when a search uses it. */
export const MORE = 'More stats';

/** Basketball threshold keys (the API's stat keys) and their column labels, in the form's order. `min` is on the player box only. */
export const FINDER_STATS: Record<string, FinderStat & { units: readonly FinderUnit[] }> = {
    pts: { label: 'PTS', title: 'Points', units: ['player', 'team'] },
    reb: { label: 'REB', title: 'Rebounds', units: ['player', 'team'] },
    ast: { label: 'AST', title: 'Assists', units: ['player', 'team'] },
    stl: { label: 'STL', title: 'Steals', units: ['player', 'team'] },
    blk: { label: 'BLK', title: 'Blocks', units: ['player', 'team'] },
    fg3m: { label: '3PM', title: 'Three-pointers made', units: ['player', 'team'] },
    ftm: { label: 'FTM', title: 'Free throws made', units: ['player', 'team'] },
    tov: { label: 'TOV', title: 'Turnovers', units: ['player', 'team'] },
    min: { label: 'MIN', title: 'Minutes', units: ['player'] },
    oreb: { label: 'OREB', title: 'Offensive rebounds', units: ['player', 'team'], group: MORE },
    dreb: { label: 'DREB', title: 'Defensive rebounds', units: ['player', 'team'], group: MORE },
    fgm: { label: 'FGM', title: 'Field goals made', units: ['player', 'team'], group: MORE },
    fga: { label: 'FGA', title: 'Field goal attempts', units: ['player', 'team'], group: MORE },
    fg3a: { label: '3PA', title: 'Three-point attempts', units: ['player', 'team'], group: MORE },
    fta: { label: 'FTA', title: 'Free throw attempts', units: ['player', 'team'], group: MORE },
    pf: { label: 'PF', title: 'Fouls', units: ['player', 'team'], group: MORE },
    opp_pts: { label: 'OPP PTS', title: 'Points by the opponent', units: ['player', 'team'], group: MORE },
};

/** Football player keys, grouped as the box's categories. `nflOnly`: the CFB box lacks the column (the route answers 400). */
export const FOOTBALL_PLAYER_STATS: Record<string, FinderStat> = {
    cmp: { label: 'CMP', title: 'Completions', group: 'Passing' },
    att: { label: 'ATT', title: 'Pass attempts', group: 'Passing' },
    pass_yds: { label: 'PASS YDS', title: 'Passing yards', group: 'Passing' },
    pass_td: { label: 'PASS TD', title: 'Passing touchdowns', group: 'Passing' },
    int: { label: 'INT', title: 'Interceptions thrown', group: 'Passing' },
    rush_att: { label: 'CAR', title: 'Rushes', group: 'Rushing' },
    rush_yds: { label: 'RUSH YDS', title: 'Rushing yards', group: 'Rushing' },
    rush_td: { label: 'RUSH TD', title: 'Rushing touchdowns', group: 'Rushing' },
    fum_lost: { label: 'FUM LOST', title: 'Fumbles lost', group: 'Rushing' },
    rec: { label: 'REC', title: 'Receptions', group: 'Receiving' },
    rec_yds: { label: 'REC YDS', title: 'Receiving yards', group: 'Receiving' },
    rec_td: { label: 'REC TD', title: 'Receiving touchdowns', group: 'Receiving' },
    targets: { label: 'TGT', title: 'Targets', group: 'Receiving', nflOnly: true },
    tackles: { label: 'TKL', title: 'Total tackles', group: 'Defense' },
    solo: { label: 'SOLO', title: 'Solo tackles', group: 'Defense' },
    sacks: { label: 'SACK', title: 'Sacks', group: 'Defense' },
    tfl: { label: 'TFL', title: 'Tackles for loss', group: 'Defense' },
    pd: { label: 'PD', title: 'Passes defended', group: 'Defense' },
    qb_hits: { label: 'QBH', title: 'Quarterback hits', group: 'Defense', nflOnly: true },
    def_int: { label: 'DEF INT', title: 'Interceptions', group: 'Defense' },
    def_td: { label: 'DEF TD', title: 'Defensive touchdowns', group: 'Defense' },
    fgm: { label: 'FGM', title: 'Field goals made', group: 'Kicking' },
    fga: { label: 'FGA', title: 'Field goal attempts', group: 'Kicking' },
    xpm: { label: 'XPM', title: 'Extra points made', group: 'Kicking' },
    xpa: { label: 'XPA', title: 'Extra point attempts', group: 'Kicking' },
    kick_pts: { label: 'K PTS', title: 'Kicking points', group: 'Kicking' },
    punts: { label: 'PUNTS', title: 'Punts', group: 'Punting' },
    punt_yds: { label: 'PUNT YDS', title: 'Punt yards', group: 'Punting' },
};

/** Football team (and coach) keys: the team box plus the schedule's score. */
export const FOOTBALL_TEAM_STATS: Record<string, FinderStat> = {
    pts: { label: 'PTS', title: 'Points', group: 'Scoring' },
    opp_pts: { label: 'OPP PTS', title: 'Points allowed', group: 'Scoring' },
    total_yds: { label: 'YDS', title: 'Total yards', group: 'Offense' },
    pass_yds: { label: 'PASS YDS', title: 'Passing yards', group: 'Offense' },
    rush_yds: { label: 'RUSH YDS', title: 'Rushing yards', group: 'Offense' },
    rush_att: { label: 'CAR', title: 'Rushes', group: 'Offense' },
    cmp: { label: 'CMP', title: 'Completions', group: 'Offense' },
    att: { label: 'ATT', title: 'Pass attempts', group: 'Offense' },
    first_downs: { label: '1ST', title: 'First downs', group: 'Offense' },
    plays: { label: 'PLAYS', title: 'Offensive plays', group: 'Offense', nflOnly: true },
    tov: { label: 'TO', title: 'Turnovers', group: 'Turnovers' },
    int: { label: 'INT', title: 'Interceptions thrown', group: 'Turnovers' },
    fum_lost: { label: 'FUM LOST', title: 'Fumbles lost', group: 'Turnovers' },
};

const TOURNAMENT: [string, string][] = [
    ['opening_round', 'First Four or Opening Round'], ['round_of_64', 'Round of 64'], ['round_of_32', 'Round of 32'], ['sweet_16', 'Sweet 16'],
    ['elite_8', 'Elite Eight'], ['final_four', 'Final Four'], ['championship', 'Championship game'],
];

/** Each basketball league's playoff rounds (the API's `round` keys, sdv-db's `api/game_rounds.py`) in order, and their names. */
export const FINDER_ROUNDS: Partial<Record<League, [key: string, name: string][]>> = {
    nba: [['first_round', 'First round'], ['conference_semifinals', 'Conference semifinals'], ['conference_finals', 'Conference finals'], ['finals', 'NBA Finals']],
    wnba: [['first_round', 'First round'], ['second_round', 'Second round (2016 to 2021)'], ['semifinals', 'Semifinals'], ['finals', 'WNBA Finals']],
    mbb: TOURNAMENT,
    wbb: TOURNAMENT,
};

/** The threshold keys a league's unit offers, in the form's order (a coach's games are team games: the team keys). */
export function finderStats(league: League, unit: FinderUnit): [string, FinderStat][] {
    if (isBasketball(league)) return Object.entries(FINDER_STATS).filter(([, s]) => s.units.includes(unit === 'coach' ? 'team' : unit));
    return Object.entries(unit === 'player' ? FOOTBALL_PLAYER_STATS : FOOTBALL_TEAM_STATS).filter(([, s]) => league === 'nfl' || !s.nflOnly);
}

/** The rows the page asks for and the count rows it shows (the API caps them at 500 and 200). */
export const FINDER_ROWS = 100;
const FINDER_COUNTS = 25;

/** A threshold is a whole number of at most four digits, what the form's `min=0 step=1` field submits. */
const THRESHOLD_RE = /^\d{1,4}$/;

export interface FinderFilter {
    unit: FinderUnit;
    /** stat key -> at least this, in FINDER_STATS order */
    stats: Record<string, number>;
    from: number;
    to: number;
    /** ESPN's season type: 2 regular season, 3 postseason; null both */
    type: 2 | 3 | null;
    /** a playoff round of the league (FINDER_ROUNDS), basketball only; set, `type` is 3 */
    round: string | null;
    homeAway: 'home' | 'away' | null;
    /** T, a tie: football only */
    result: 'W' | 'L' | 'T' | null;
    /** the player's (team's, coach's) team and its opponent: ESPN team ids from the league's team list (BB-G63); null any */
    team: number | null;
    opp: number | null;
    /** the stat the games are ordered by, highest or lowest first; null: the first threshold, highest first */
    sort: { key: string; low: boolean } | null;
}

/** A search reads something: a threshold, or a stat to sort by. */
export const isSearch = (f: FinderFilter): boolean => f.sort !== null || Object.keys(f.stats).length > 0;

const pick = <T extends string>(raw: string | null, allowed: readonly T[]): T | null => (allowed.includes(raw as T) ? (raw as T) : null);

/**
 * The filter a URL asks for. Seasons outside the league's list fall back to the current one, and a reversed range is put in
 * order; an unknown unit is the player unit; a threshold the unit lacks, a non-integer
 * or an unknown key is dropped. A team or opponent id outside `teamIds` (the league's team list) is any team.
 */
export function parseFinder(q: URLSearchParams, seasons: readonly number[], current: number, league: League, teamIds: readonly number[] = []): FinderFilter {
    const unit = pick(q.get('unit'), FINDER_UNITS) ?? 'player';
    const stats: Record<string, number> = {};
    for (const [key] of finderStats(league, unit)) {
        const raw = q.get(key)?.trim();
        if (raw && THRESHOLD_RE.test(raw)) stats[key] = Number(raw);
    }
    const season = (raw: string | null) => (seasons.includes(Number(raw)) ? Number(raw) : current);
    const a = season(q.get('from'));
    const b = season(q.get('to'));
    const round = FINDER_ROUNDS[league]?.find(([k]) => k === q.get('type'))?.[0] ?? null;
    const type = q.get('type') === '2' ? 2 : q.get('type') === '3' || round ? 3 : null;
    const results = isBasketball(league) ? (['W', 'L'] as const) : (['W', 'L', 'T'] as const);
    const team = (raw: string | null) => (raw && /^\d+$/.test(raw) && teamIds.includes(Number(raw)) ? Number(raw) : null);
    const [, key, low] = q.get('sort')?.match(/^([a-z0-9_]+?)(-low)?$/) ?? [];
    const sort = finderStats(league, unit).some(([k]) => k === key) ? { key, low: low !== undefined } : null;
    return { unit, stats, from: Math.min(a, b), to: Math.max(a, b), type, round, homeAway: pick(q.get('ha'), ['home', 'away'] as const), result: pick(q.get('res'), results), team: team(q.get('team')), opp: team(q.get('opp')), sort };
}

/** The API query: one `<stat>__gte` per threshold, by the sort stat or else the first threshold descending (newest first among ties). */
export function finderQuery(f: FinderFilter): Record<string, string> {
    const q: Record<string, string> = { unit: f.unit, season_from: String(f.from), season_to: String(f.to) };
    for (const [k, v] of Object.entries(f.stats)) q[`${k}__gte`] = String(v);
    if (f.type) q.season_type = String(f.type);
    if (f.round) q.round = f.round;
    if (f.homeAway) q.home_away = f.homeAway;
    if (f.result) q.result = f.result;
    if (f.team) q.team_id = String(f.team);
    if (f.opp) q.opponent_team_id = String(f.opp);
    const first = Object.keys(f.stats)[0];
    q.order = f.sort ? `${f.sort.low ? '' : '-'}${f.sort.key}` : first ? `-${first}` : '-game_date';
    q.limit = String(FINDER_ROWS);
    q.counts_limit = String(FINDER_COUNTS);
    return q;
}

/** The page's own URL for a filter, defaults left off (the player unit, the current season, both season types). */
export function finderHref(path: string, f: FinderFilter, current: number): string {
    const q = new URLSearchParams();
    if (f.unit !== 'player') q.set('unit', f.unit);
    for (const [k, v] of Object.entries(f.stats)) q.set(k, String(v));
    if (f.from !== current || f.to !== current) { q.set('from', String(f.from)); q.set('to', String(f.to)); }
    if (f.type) q.set('type', f.round ?? String(f.type));
    if (f.homeAway) q.set('ha', f.homeAway);
    if (f.result) q.set('res', f.result);
    if (f.team) q.set('team', String(f.team));
    if (f.opp) q.set('opp', String(f.opp));
    if (f.sort) q.set('sort', `${f.sort.key}${f.sort.low ? '-low' : ''}`);
    const s = q.toString();
    return s ? `${path}?${s}` : path;
}

/** "40+ PTS, 10+ REB": the thresholds in words, for the heading and the counts column. */
export function thresholdLabel(league: League, f: FinderFilter): string {
    const labels = Object.fromEntries(finderStats(league, f.unit));
    return Object.entries(f.stats).map(([k, v]) => `${v}+ ${labels[k].label}`).join(', ');
}
