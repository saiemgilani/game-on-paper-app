/**
 * Weekly leaders (roadmap TFD-1, behind 'weekly-leaders'): one CFB regular-season week's player games, for the
 * week mode of the player boards (`?week=N` on /year/N/players[/category]) and the scoreboard's Top performances.
 *
 * The rows are the Data API's per-game `adv_passing` / `adv_rushing` / `adv_receiving` (one row per player-game,
 * with the producer's EPA and success rate; EPA per play is computed here over the count shown, see statsOf).
 * They name the player but carry no id, so each joins the
 * season table's row for the same team and name, which gives the player id and the team's conference that season;
 * a row the season table does not hold (or holds for two players of the team) keeps no link, and takes its conference
 * from the team's other rows. FBS vs FBS games only, as the season boards:
 * the week's regular-season schedule decides (the postseason restarts its week numbers, so it is left out).
 *
 * The NFL (N8, behind 'nfl-weekly-leaders') reads the same per-game tables, regular season only (season_type 2: the
 * tables carry preseason weeks too), every game of the week. Its rows name the player by ESPN full name from 2014 and by
 * nflverse short name ("T.Brady") before (a few later rows keep one too), while its season tables carry short names,
 * some with a space ("M. Faulk"), keyed on gsis ids. So a row's id is the ESPN athlete id of the same name on the same
 * team in the same game of the week's espn_player_box (every passer, rusher and receiver of 2025 week 1 and 2026 week
 * 13 but two short names), else the season row's gsis id by team and name, the space after the initial dropped on both
 * sides (the 2002-2013 rows; the player route resolves a gsis id). A player whose rows of one game carry two names (a
 * short one and a full one) is two entries in Top performances, which adds up a player-game by name. Conference and
 * division come from the season rows, as the college conference does (no team has changed division since the 2002
 * realignment, the NFL boards' first season).
 */
import { retrieveRows, retrieveRowsFrom } from './sdv';
import { LEAGUES, leagueSource, type League } from '../utils/league';
import { keepRow, isFiltered, type BoardFilter } from '../utils/conferenceFilter';

export type WeeklyCategory = 'passing' | 'rushing' | 'receiving';
export const WEEKLY_CATEGORIES: readonly WeeklyCategory[] = ['passing', 'rushing', 'receiving'];
export type WeeklyLeague = 'cfb' | 'nfl';

/** The flag behind a league's week boards and Top performances; a league with none has neither. */
export const WEEKLY_FLAG: Partial<Record<League, string>> = { cfb: 'weekly-leaders', nfl: 'nfl-weekly-leaders' };

/** A finished week's rows do not change; the latest week's refresh with the nightly build. */
const TTL = 60 * 60 * 6;
const SCHEDULE_SELECT = 'game_id,fbs_game,home_id,away_id,home_team,away_team,home_abbreviation,away_abbreviation';
/** the NFL's espn_schedule has no fbs_game: every regular-season game counts */
const NFL_SCHEDULE_SELECT = 'game_id,home_id,away_id,home_team,away_team,home_abbreviation,away_abbreviation';

/**
 * The season boards' per-team-game minimums (utils/players.ts PLAYER_STAT_MINIMUMS), for one game: rounded up. Each
 * counts the board's own volume column: a rusher's carries are designed runs, as the season board's are, so a
 * quarterback's sacks no longer count toward his 7.
 */
const WEEKLY_MINIMUMS: Record<WeeklyCategory, { min: number; label: string }> = {
    passing: { min: 14, label: 'min. 14 dropbacks (attempts plus sacks) in the game; in a few games EPA and Pass SR% cover one or two other plays' },
    rushing: { min: 7, label: 'min. 7 designed runs in the game (the stat line, like the box score, also counts sacks)' },
    receiving: { min: 2, label: 'min. 2 targets in the game' },
};
/** The NFL's minimum labels where its count differs from college's: a rusher's are his rushes less kneel-downs (statsOf). */
const NFL_WEEKLY_MINIMUM_LABELS: Partial<Record<WeeklyCategory, string>> = {
    rushing: 'min. 7 rushes in the game, scrambles in and kneel-downs out (the stat line, like the box score, counts kneel-downs)',
};
export const weeklyMinimumLabel = (category: WeeklyCategory, league: League): string =>
    (league === 'nfl' ? NFL_WEEKLY_MINIMUM_LABELS[category] : undefined) ?? WEEKLY_MINIMUMS[category].label;

/**
 * The week mode's columns, keyed as the season boards key the same measure, so ?sort= carries across. The rushing
 * board has no Yards column: adv_rushing's Yds is the box score's, sack losses in, and the producer publishes no sack
 * yards to take them out, so beside designed-run carries it would rank (and read per carry) wrongly. The stat line
 * keeps the box-score yards, and ?sort=yards on a rushing week falls back to total EPA (weekMetric).
 */
export const WEEKLY_METRICS: Record<WeeklyCategory, Record<string, { title: string; percent?: boolean; fixed: number }>> = {
    passing: {
        dropbacks: { title: 'Dropbacks', fixed: 0 },
        yards: { title: 'Yards', fixed: 0 },
        TEPA: { title: 'EPA', fixed: 2 },
        EPAplay: { title: 'EPA/DB', fixed: 2 },
        success: { title: 'Pass SR%', percent: true, fixed: 1 },
    },
    rushing: {
        plays: { title: 'Carries', fixed: 0 },
        TEPA: { title: 'EPA', fixed: 2 },
        EPAplay: { title: 'EPA/Rush', fixed: 2 },
        success: { title: 'Rush SR%', percent: true, fixed: 1 },
    },
    receiving: {
        targets: { title: 'Targets', fixed: 0 },
        comp: { title: 'Catches', fixed: 0 },
        yards: { title: 'Yards', fixed: 0 },
        TEPA: { title: 'EPA', fixed: 2 },
        EPAplay: { title: 'EPA/Tgt', fixed: 2 },
        success: { title: 'Rec SR%', percent: true, fixed: 1 },
    },
};

/** The sort a week board uses: the asked metric when the week mode has it, else total EPA. */
export const weekMetric = (category: WeeklyCategory, metric: string): string =>
    Object.hasOwn(WEEKLY_METRICS[category], metric) ? metric : 'TEPA';

export interface WeekRow {
    category: WeeklyCategory;
    player_id: number | string | null;
    name: string;
    team_id: number;
    team: string;
    conference: string | null;
    /** the NFL only: the team's division that season ('nfl-leaderboard-division-filter') */
    division?: string | null;
    game_id: number;
    home: boolean;
    opponent: string;
    /** the qualifying volume: dropbacks, carries or targets */
    volume: number;
    /** the WEEKLY_METRICS columns */
    stats: Record<string, number>;
    line: string;
}

type Row = Record<string, any>;
const NAME: Record<WeeklyCategory, string> = { passing: 'passer_player_name', rushing: 'rusher_player_name', receiving: 'receiver_player_name' };
/** each category's per-game table, named in full so the flag evidence (utils/flagEvidence.ts) can find its reads */
const ADV_TABLE: Record<WeeklyCategory, string> = { passing: 'adv_passing', rushing: 'adv_rushing', receiving: 'adv_receiving' };
const ADV: Record<WeeklyCategory, string> = {
    passing: 'Comp,Att,Sck,Yds,Pass_TD,Int,EPA,EPA_per_Play,SR',
    rushing: 'Car,Yds,Rush_TD,EPA,EPA_per_Play,SR',
    receiving: 'Tar,Rec,Yds,Rec_TD,EPA,EPA_per_Play,SR',
};
const n = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
// A missing measure stays unranked. Numeric zero is still an observation.
const measure = (v: unknown): number => typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
const display = (v: number) => Number.isFinite(v) ? String(v) : '-';
const td = (k: number, label = 'TD') => (k > 0 ? `, ${k} ${label}` : '');

/**
 * (game, team, passer) -> the sacks adv_passing charges him (Sck): the carries a rusher row's Car holds that are not
 * runs. Keyed on the name because the adv rows carry no player id: two teammates sharing a name in one game would
 * share a key (none do in 2026), the same limit the season-row join has.
 */
const playerGame = (game: unknown, team: unknown, name: unknown) => `${Number(game)}|${Number(team)}|${name}`;
function sacksOf(passing: readonly Row[]): Map<string, number> {
    return new Map(passing.map((r) => [playerGame(r.game_id, r.pos_team_id, r.passer_player_name), n(r.Sck)]));
}

/**
 * A player-game's volume, columns and stat line. The per-play column is EPA over the count the row shows, computed
 * here: the producer's EPA_per_Play (and SR) is a mean over its own plays, a count it does not publish, which is not
 * always the one shown. A passer's Att + Sck counts twice a play ESPN files as a Sack whose text is an incompletion
 * (Devon Dampier, week 13: 23 dropbacks, EPA/play over 22), and a rusher's Car follows the box score, where a sack is
 * the passer's carry (and its yards his) while EPA, EPA_per_Play and SR are over designed runs only. So: per dropback
 * (Att + Sck, the season board's EPA/DB), per designed run (Car less the passer's sacks: the season board's carries),
 * per target. SR stays the producer's: it publishes no success count to put over another denominator.
 */
function statsOf(category: WeeklyCategory, r: Row, sacks: number, league: WeeklyLeague = 'cfb'): { volume: number; stats: Record<string, number>; line: string } {
    const success = measure(r.SR);
    const common = { yards: measure(r.Yds), TEPA: measure(r.EPA), success: success >= 0 && success <= 1 ? success : NaN };
    const per = (count: number) => (count > 0 ? common.TEPA / count : 0);
    if (category === 'passing') {
        const dropbacks = n(r.Att) + n(r.Sck);
        return { volume: dropbacks, stats: { dropbacks, ...common, EPAplay: per(dropbacks) }, line: `${display(measure(r.Comp))}/${display(measure(r.Att))}, ${display(common.yards)} yds${td(n(r.Pass_TD))}${td(n(r.Int), 'INT')}` };
    }
    if (category === 'rushing') {
        const runs = league === 'nfl' ? nflRuns(r) : Math.max(0, n(r.Car) - sacks);
        const { yards: _boxYards, ...rates } = common; // no Yards column: see WEEKLY_METRICS
        return { volume: runs, stats: { plays: runs, ...rates, EPAplay: per(runs) }, line: `${n(r.Car)} car, ${display(common.yards)} yds${td(n(r.Rush_TD))}` };
    }
    return { volume: n(r.Tar), stats: { targets: n(r.Tar), comp: measure(r.Rec), ...common, EPAplay: per(n(r.Tar)) }, line: `${display(measure(r.Rec))} rec, ${display(common.yards)} yds${td(n(r.Rec_TD))}` };
}

/**
 * An NFL rusher's runs. His Car is the box score's, which counts kneel-downs (and not sacks, which the NFL books to the
 * passer), while EPA, EPA_per_Play and SR leave the kneel-downs out: the producer's own count, EPA over EPA_per_Play,
 * equals adv_player_usage's `rushes` (scrambles in, kneel-downs out) on every row the two share in 2025 week 1 and
 * 2026 week 13 (243 rows; the two left out are quarterbacks with nothing but kneel-downs). A
 * row with no EPA_per_Play ran nothing but kneel-downs; one whose EPA_per_Play is exactly 0 keeps the box score's count.
 */
function nflRuns(r: Row): number {
    if (r.EPA_per_Play === null || r.EPA_per_Play === undefined) return 0;
    const perPlay = measure(r.EPA_per_Play);
    if (!Number.isFinite(perPlay)) return 0;
    if (perPlay === 0) return n(r.Car);
    const runs = Math.round(measure(r.EPA) / perPlay);
    return runs > 0 && runs <= n(r.Car) ? runs : 0;
}

/**
 * One category's player-games of the week, in FBS vs FBS regular-season games, each joined to its season row.
 * `passing` is the week's adv_passing rows: rushing needs them for the sacks its carries hold (statsOf), and the
 * other categories ignore them. The NFL (`league`) keeps every game of the schedule, joins `box` (the week's
 * espn_player_box) first for an ESPN athlete id, takes each team's division too, and has no sacks to take out.
 */
export function buildWeekRows(category: WeeklyCategory, schedule: readonly Row[], adv: readonly Row[], season: readonly Row[], passing: readonly Row[], league: WeeklyLeague = 'cfb', box: readonly Row[] = []): WeekRow[] {
    const nfl = league === 'nfl';
    // the NFL's season tables write some short names with a space ("M. Faulk"), its per-game rows never ("M.Faulk")
    const nameKey = (v: unknown) => (nfl && typeof v === 'string' ? v.replace(/\.\s+/g, '.') : v);
    const sacks = category === 'rushing' && !nfl ? sacksOf(passing) : new Map<string, number>();
    const games = new Map(schedule.filter((g) => nfl || g.fbs_game === true).map((g) => [Number(g.game_id), g]));
    // (game, team, name) -> the ESPN athlete id; a name two athletes share there gets none
    const athletes = new Map<string, unknown>();
    for (const b of box) {
        const k = playerGame(b.game_id, b.team_id, b.athlete_name);
        athletes.set(k, athletes.has(k) && athletes.get(k) !== b.athlete_id ? null : b.athlete_id);
    }
    const divisions = new Map<number, string>();
    const name = NAME[category];
    // (team, name) -> the season row; a name the team carries twice (two players, or one player's two rows) is
    // ambiguous and gets no id rather than a guess
    const ids = new Map<string, Row | null>();
    // the team's conference that season, from any of its rows, so an unlinked row still filters by conference
    const conferences = new Map<number, string>();
    for (const s of season) {
        if (s.conference) conferences.set(Number(s.team_id), s.conference);
        if (nfl && s.division) divisions.set(Number(s.team_id), s.division);
        const k = `${Number(s.team_id)}|${nameKey(s[name])}`;
        ids.set(k, ids.has(k) && ids.get(k)?.player_id !== s.player_id ? null : s);
    }
    const out: WeekRow[] = [];
    for (const r of adv) {
        const g = games.get(Number(r.game_id));
        const team_id = Number(r.pos_team_id);
        if (!g || !r[name] || (team_id !== Number(g.home_id) && team_id !== Number(g.away_id))) continue;
        const home = team_id === Number(g.home_id);
        const s = ids.get(`${team_id}|${nameKey(r[name])}`);
        const key = playerGame(r.game_id, team_id, r[name]);
        out.push({
            category, name: r[name], team_id, game_id: Number(r.game_id), home,
            // a name the box score gives two athletes is no one's: the season row is not asked
            player_id: athletes.has(key) ? (athletes.get(key) as WeekRow['player_id']) ?? null : s?.player_id ?? null,
            conference: conferences.get(team_id) ?? null,
            ...(nfl ? { division: divisions.get(team_id) ?? null } : {}),
            team: home ? g.home_team : g.away_team,
            opponent: home ? g.away_abbreviation : g.home_abbreviation,
            ...statsOf(category, r, sacks.get(key) ?? 0, league),
        });
    }
    return out;
}

/** A week board: the rows that clear the minimum (and the filter), best `metric` first (total EPA breaks ties). */
export function weekBoard(rows: readonly WeekRow[], category: WeeklyCategory, metric: string, filter: BoardFilter, season: number, limit = 150): WeekRow[] {
    const keep = isFiltered(filter) ? keepRow(filter, season) : () => true;
    const tiebreak = (r: WeekRow) => Number.isFinite(r.stats.TEPA) ? r.stats.TEPA : -Infinity;
    return rows
        .filter((r) => r.volume >= WEEKLY_MINIMUMS[category].min && Number.isFinite(r.stats[metric]) && keep(r))
        .toSorted((a, b) => (b.stats[metric] - a.stats[metric]) || (tiebreak(b) - tiebreak(a)))
        .slice(0, limit);
}

export interface Performance {
    name: string;
    player_id: number | string | null;
    team_id: number;
    team: string;
    game_id: number;
    home: boolean;
    opponent: string;
    epa: number;
    line: string;
}

/**
 * The week's best individual games by total EPA: each player-game's passing, rushing and receiving EPA summed
 * (a quarterback's carries count with their throws), the stat lines joined in that order. No minimum: a total is
 * not a rate.
 */
export function topPerformances(byCategory: Partial<Record<WeeklyCategory, readonly WeekRow[]>>, limit = 5): Performance[] {
    const games = new Map<string, Performance>();
    const incomplete = new Set<string>();
    for (const category of WEEKLY_CATEGORIES) {
        for (const r of byCategory[category] ?? []) {
            const key = `${r.game_id}|${r.team_id}|${r.name}`;
            if (!Number.isFinite(r.stats.TEPA)) {
                incomplete.add(key);
                games.delete(key);
                continue;
            }
            if (incomplete.has(key)) continue;
            const p = games.get(key);
            if (p) {
                p.epa += r.stats.TEPA;
                p.line += ` · ${r.line}`;
                p.player_id ??= r.player_id;
            } else {
                games.set(key, { name: r.name, player_id: r.player_id, team_id: r.team_id, team: r.team, game_id: r.game_id, home: r.home, opponent: r.opponent, epa: r.stats.TEPA, line: r.line });
            }
        }
    }
    return [...games.values()].toSorted((a, b) => b.epa - a.epa).slice(0, limit);
}

/** The season's regular-season weeks with per-game rows, first to last; [] when the reads find none or fail. */
export async function retrieveWeeks(season: number, league: WeeklyLeague = 'cfb'): Promise<number[]> {
    // the NFL's rows hold the preseason's weeks too (season_type 1)
    const read = (order: string) => retrieveRows<{ week: number }>(league, 'adv_passing', { season: String(season), ...(league === 'nfl' ? { season_type: '2' } : {}), select: 'week', order, limit: '1' }, TTL);
    const [[first], [last]] = await Promise.all([read('week'), read('-week')]).catch(() => [[], []]);
    const a = Number(first?.week), b = Number(last?.week);
    if (!Number.isInteger(a) || !Number.isInteger(b) || b < a) return [];
    return Array.from({ length: b - a + 1 }, (_, i) => a + i);
}

/** How long a rushing-only board waits for the passers' sacks before showing box-score carries (as retrieveFirstFinal's reads). */
const SACKS_TIMEOUT_MS = 3000;

/** A week's rows by category; `sacksUnavailable` when a rushing board's carries had to stay the box score's (sacks in). */
export type WeekRead = Partial<Record<WeeklyCategory, WeekRow[]>> & { sacksUnavailable?: true };

/**
 * The categories' week rows, the schedule read once. Strict: any failed read throws, since a failed read and an empty
 * table both answer [] otherwise, and a top-performances total summed over the categories that did load would be wrong.
 * Callers render no board or strip on a throw. The one exception is a rushing-only board's read of the passers' sacks,
 * which only refines the carries: bounded by SACKS_TIMEOUT_MS, and on a failure or timeout the board keeps the box
 * score's carries and says so through `sacksUnavailable` (the caller marks that render uncacheable, so the next retries).
 */
export async function retrieveWeek(season: number, week: number, categories: readonly WeeklyCategory[] = WEEKLY_CATEGORIES, league: WeeklyLeague = 'cfb'): Promise<WeekRead> {
    const s = String(season), w = String(week);
    const nfl = league === 'nfl';
    const regular: Record<string, string> = nfl ? { season_type: '2' } : {};
    // a rushing board without the passing one still needs the passers' sacks (buildWeekRows); the NFL takes none out
    const sacksRead = !nfl && categories.includes('rushing') && !categories.includes('passing');
    const [schedule, sackRows, box, ...reads] = await Promise.all([
        retrieveRows<Row>(league, LEAGUES[league].scheduleTable, { season: s, week: w, season_type: 'regular', select: nfl ? NFL_SCHEDULE_SELECT : SCHEDULE_SELECT, limit: '1000' }, TTL, true),
        sacksRead
            ? retrieveRowsFrom<Row>(leagueSource('cfb'), 'adv_passing', { season: s, week: w, select: 'game_id,pos_team_id,passer_player_name,Sck', limit: '5000' }, TTL, true, SACKS_TIMEOUT_MS)
                .catch((e) => { console.error(`weekly-leaders: ${season} week ${week} sacks: ${e}`); return null; })
            : Promise.resolve([] as Row[]),
        // the NFL's ESPN athlete ids (buildWeekRows)
        nfl
            ? retrieveRows<Row>('nfl', 'espn_player_box', { season: s, week: w, ...regular, select: 'game_id,team_id,athlete_name,athlete_id', limit: '5000' }, TTL, true)
            : Promise.resolve([] as Row[]),
        ...categories.flatMap((c) => [
            retrieveRows<Row>(league, ADV_TABLE[c], { season: s, week: w, ...regular, select: `game_id,pos_team_id,${NAME[c]},${ADV[c]}`, limit: '5000' }, TTL, true),
            retrieveRows<Row>(league, c, { season: s, select: `player_id,${NAME[c]},team_id,conference${nfl ? ',division' : ''}`, limit: '10000' }, TTL, true),
        ]),
    ]);
    const passing = sacksRead ? sackRows ?? [] : reads[2 * categories.indexOf('passing')] ?? [];
    const out: WeekRead = Object.fromEntries(categories.map((c, i) => [c, buildWeekRows(c, schedule, reads[2 * i], reads[2 * i + 1], passing, league, box)]));
    if (sacksRead && sackRows === null) out.sacksUnavailable = true;
    return out;
}
