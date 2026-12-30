/**
 * The game page's player props panel (BB-G44, behind 'bball-props'): each player's closing line per stat with the
 * over's no-vig chance (sdv-db's `{nba,wnba,mbb}.player_props`, BB-D33: medians across books), beside the box score's
 * number. The chance is computed here from the row's two prices (each implied probability normalised to sum to 1); a row
 * missing a price falls back to the table's own `over_prob` (its median no-vig chance). After the final, which side of
 * the line it landed on; live, the count so far against the line. Nothing is modelled: the line and prices are the
 * books', the count is the box score's. The NFL game page's panel (ACC-2026-0367, 'nfl-props') is the same view over
 * `nfl.player_props` and the page's own box score (nflPropsBox).
 */
import type { NbaPlayerRow } from '../resources/nbaGame';
import type { AnyPropStat, NflPropStat, PropRow, PropStat } from '../resources/playerProps';
import type { ProcessedGame } from '../resources/python';
import type { BasketballLeague } from './league';

/** The leagues with props upstream: women's college has none, so its game page never reads them. */
export const PROPS_LEAGUES: readonly BasketballLeague[] = ['nba', 'wnba', 'mbb'];

/** A panel column: the table's `stat`, its header text and title. */
export interface PropStatDef<S extends AnyPropStat = AnyPropStat> { stat: S; label: string; title: string }

/** Column order and header text; a stat no row carries (college has no threes or P+R+A lines) is left out. */
export const PROP_STATS: PropStatDef<PropStat>[] = [
    { stat: 'points', label: 'PTS', title: 'Points' },
    { stat: 'rebounds', label: 'REB', title: 'Rebounds' },
    { stat: 'assists', label: 'AST', title: 'Assists' },
    { stat: 'threes', label: '3PM', title: 'Three-pointers made' },
    { stat: 'pra', label: 'PRA', title: 'Points + rebounds + assists' },
];

/** The NFL panel's columns, in the box score's order (passing, rushing, receiving). */
export const NFL_PROP_STATS: PropStatDef<NflPropStat>[] = [
    { stat: 'pass_yds', label: 'Pass yds', title: 'Passing yards' },
    { stat: 'pass_tds', label: 'Pass TD', title: 'Passing touchdowns' },
    { stat: 'rush_yds', label: 'Rush yds', title: 'Rushing yards' },
    { stat: 'receptions', label: 'Rec', title: 'Receptions' },
    { stat: 'rec_yds', label: 'Rec yds', title: 'Receiving yards' },
];

export type PropResult = 'over' | 'under' | 'push';
interface PropCell {
    line: number
    /** the over's no-vig chance from the row's two prices, else the table's over_prob; null with neither */
    overProb: number | null
    /** the box score's count (so far, when live); null when the player has no box row or did not play */
    actual: number | null
    /** Final result, or a live over for a cumulative count. Yardage can decrease. */
    result: PropResult | null
}
/** `dnp`: never checked in (ESPN's DNP; on a final, no box row too); the row is greyed, its lines void (Nov 17 decisions, #456) */
export interface PropPlayer { athleteId: number; name: string; dnp: boolean; cells: Partial<Record<AnyPropStat, PropCell>> }
export interface PropsView {
    final: boolean; stats: AnyPropStat[]; away: PropPlayer[]; home: PropPlayer[]
    /** Q34: a final's players whose lines are void (they never checked in), named once each; empty live */
    voided: string[]
}

const num = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** An American price's implied probability (vig included); null for no price or a malformed one. */
export function impliedProb(price: number | null): number | null {
    if (price == null || !Number.isFinite(price) || Math.abs(price) < 100) return null;
    return price < 0 ? -price / (-price + 100) : 100 / (price + 100);
}

/** The over's no-vig chance from the two-sided prices: the implied probabilities normalised to sum to 1 (multiplicative). */
export function noVigOver(overPrice: number | null, underPrice: number | null): number | null {
    const o = impliedProb(overPrice), u = impliedProb(underPrice);
    return o == null || u == null ? null : o / (o + u);
}

/** The box score's count for a stat; threes from the "made-attempted" pair, P+R+A only when all three are there. */
export function actualStat(p: NbaPlayerRow, stat: PropStat): number | null {
    if (p.did_not_play) return null;
    if (stat === 'threes') return num(/^(\d+)-\d+$/.exec(p.fg3 ?? '')?.[1]);
    if (stat === 'pra') return p.points == null || p.rebounds == null || p.assists == null ? null : p.points + p.rebounds + p.assists;
    return p[stat];
}

export function propResult(actual: number | null, line: number, final: boolean): PropResult | null {
    if (actual == null) return null;
    if (actual > line) return 'over';
    if (!final) return null;
    return actual < line ? 'under' : 'push';
}

/** A box player a props view reads: the ESPN athlete id, the box score's name and whether they never checked in. */
export interface PropsBoxPlayer { athlete_id: number | string | null; name: string; did_not_play?: boolean }
/** What a props view reads of a game: its status and each side's team id and box score players (NbaGame is one). */
export interface PropsBox<P extends PropsBoxPlayer> {
    status: { completed: boolean }
    home: { team: { id: unknown }; players: P[] }
    away: { team: { id: unknown }; players: P[] }
}
export interface PropsViewOptions<P> {
    /** the columns (default basketball's PROP_STATS) */
    stats?: readonly PropStatDef[]
    /** a box player's count for a stat (default basketball's actualStat) */
    actual?: (p: P, stat: AnyPropStat) => number | null
    /**
     * whether a final's player with no box row never checked in (default true: basketball's box lists every rostered
     * player). False for the NFL, whose box lists only players with a pass, carry or catch: no row is no count, not a DNP.
     */
    absentIsDnp?: boolean
}

/**
 * The panel's rows, or null when no line matches a player on either side (an unmapped game: no panel). A row the books'
 * name could not be matched to an ESPN athlete (athlete_id null) has no side and no count, so it is left out. Live, a
 * player with no box row yet keeps the lines with no count.
 */
export function propsView<P extends PropsBoxPlayer>(rows: PropRow[], game: PropsBox<P>, opts: PropsViewOptions<P> = {}): PropsView | null {
    const stats = opts.stats ?? PROP_STATS;
    const actualOf = opts.actual ?? (actualStat as unknown as (p: P, stat: AnyPropStat) => number | null);
    const absentIsDnp = opts.absentIsDnp ?? true;
    const final = game.status.completed;
    // The same player/stat must not settle differently when the source
    // changes row order. Keep unrelated lines, including the player's other stats.
    const keyOf = (row: PropRow) => num(row.athlete_id) + '/' + row.stat;
    const keys = new Set<string>(), duplicates = new Set<string>();
    for (const row of rows) {
        const key = keyOf(row);
        if (keys.has(key)) duplicates.add(key);
        keys.add(key);
    }
    // An absent player can have a pending count or DNP. A repeated athlete
    // on either roster is ambiguous, even on one team. Do not pick the
    // first row and let the feed order decide whether a line was void.
    const roster = new Map<number, { side: 'home' | 'away'; player: P } | null>();
    for (const side of ['home', 'away'] as const) {
        for (const player of game[side].players) {
            // The box and lines can encode the same ESPN id as decimal text or a number.
            const raw = player.athlete_id;
            const id = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
            if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) {
                roster.set(id, roster.has(id) ? null : { side, player });
            }
        }
    }
    const home = num(game.home.team.id), away = num(game.away.team.id);
    const players = { home: new Map<number, PropPlayer>(), away: new Map<number, PropPlayer>() };
    const seen = new Set<AnyPropStat>();
    const voided = new Map<number, string>();
    for (const r of rows) {
        const id = num(r.athlete_id), line = num(r.line), team = num(r.team_id);
        const def = stats.find((d) => d.stat === r.stat);
        if (id == null || !Number.isSafeInteger(id) || id <= 0 || line == null || !def || duplicates.has(keyOf(r))) continue;
        const entry = roster.get(id);
        if (entry === null || (r.team_id != null && team === null)) continue;
        const s = team === null ? entry?.side : team === home ? 'home' : team === away ? 'away' : null;
        if (!s || (entry && entry.side !== s)) continue;
        const box = entry?.player;
        // a player who never checked in (a DNP row; on a final, no box row either) keeps the row, greyed, with no count; a
        // final's lines for them are void at the books, named under the tables
        const dnp = box?.did_not_play === true || (final && !box && absentIsDnp);
        if (final && dnp) voided.set(id, box?.name ?? r.player_name);
        const player = players[s].get(id) ?? { athleteId: id, name: box?.name ?? r.player_name, dnp, cells: {} };
        const actual = box && !dnp ? actualOf(box, def.stat) : null;
        // Nov 17 decisions (#456): the no-vig chance from the two prices shown; the producer's over_prob when a side is missing
        // A loss on the next carry or catch can take a live total back
        // below the line. Display yards throughout, compare at the final.
        const result = !final && def.stat.endsWith('_yds') ? null : propResult(actual, line, final);
        player.cells[def.stat] = { line, overProb: noVigOver(num(r.over_price), num(r.under_price)) ?? num(r.over_prob), actual, result };
        players[s].set(id, player);
        seen.add(def.stat);
    }
    if (!seen.size) return null;
    // the books' biggest lines first: points, then the next stat for a player with no points line; DNPs last
    const order = (m: Map<number, PropPlayer>) => [...m.values()].sort((a, b) => {
        if (a.dnp !== b.dnp) return a.dnp ? 1 : -1;
        for (const { stat } of stats) { const d = (b.cells[stat]?.line ?? -1) - (a.cells[stat]?.line ?? -1); if (d) return d; }
        return a.name.localeCompare(b.name);
    });
    return { final, stats: stats.map((d) => d.stat).filter((s) => seen.has(s)), away: order(players.away), home: order(players.home), voided: [...voided.values()] };
}

/** A player of the NFL page's box score: the ESPN athlete id (from the plays) and their counts. */
export interface NflPropsPlayer extends PropsBoxPlayer { athlete_id: number; stats: Partial<Record<NflPropStat, number | null>> }

/**
 * The NFL game page's box score as a props box (ACC-2026-0367): the page's passing, rushing and receiving rows (the
 * play-by-play box, keyed by the plays' names) with each name's ESPN athlete id from the plays that carry it, split by
 * the row's team. A box row whose name no play gives an id for is left out (its lines show with no count). A stat the
 * player has no row for counts 0 only with team coverage, no unassigned production and no play in that role. Counts are
 * this page's, which can differ by a yard from the official stat line the books settle on.
 */
export function nflPropsBox(game: Pick<ProcessedGame, 'advBoxScore' | 'plays'>, homeId: string | number, awayId: string | number, completed: boolean): PropsBox<NflPropsPlayer> {
    // The box is grouped by name. If two IDs share that name on the
    // same team, neither can safely inherit the combined total.
    const ids = new Map<string, Set<number>>();
    const appearances = new Set<string>();
    const rolesWithoutId: { team: number; name: string; role: string }[] = [];
    for (const p of game.plays ?? []) {
        for (const [role, id, name] of [
            ['pass', p.passer_player_id, p.passer_player_name],
            ['rush', p.rusher_player_id, p.rusher_player_name],
            ['receiver', p.receiver_player_id, p.receiver_player_name],
        ] as const) {
            const n = num(id);
            if (n == null || !Number.isSafeInteger(n) || n <= 0) {
                const team = num(p.pos_team);
                if (name && team != null) rolesWithoutId.push({ team, name, role });
                continue;
            }
            appearances.add(`${num(p.pos_team)}|${n}|${role}`);
            if (!name) continue;
            const key = `${num(p.pos_team)}|${name}`;
            if (!ids.has(key)) ids.set(key, new Set());
            ids.get(key)!.add(n);
        }
    }
    // A play can name a carrier without an ID. Resolve after all roles
    // are indexed, so a later passing play can prevent a false rushing zero.
    for (const { team, name, role } of rolesWithoutId) {
        for (const id of ids.get(team + '|' + name) ?? []) appearances.add(team + '|' + id + '|' + role);
    }
    const players = new Map<string, NflPropsPlayer & { team: number }>();
    const ambiguous = new Map<string, Set<NflPropStat>>();
    const reported = new Set<string>();
    const unassigned = new Set<string>();
    const add = (team: number | null, name: string | undefined, counts: Partial<Record<NflPropStat, number | null | undefined>>) => {
        if (team == null || name === 'TEAM') return;
        const candidates = name && ids.get(team + '|' + name);
        if (!name || !candidates) {
            // An unlinked alias could belong to a player listed under a
            // different role. Keep attributed counts, but don't infer a
            // zero from a teammate when some production is unassigned.
            for (const [stat, value] of Object.entries(counts)) {
                if (value !== 0) unassigned.add(team + '|' + stat);
            }
            return;
        }
        if (candidates.size > 1) {
            for (const id of candidates) {
                const key = `${team}|${id}`;
                if (!ambiguous.has(key)) ambiguous.set(key, new Set());
                for (const stat of Object.keys(counts) as NflPropStat[]) ambiguous.get(key)!.add(stat);
            }
            return;
        }
        const [id] = candidates;
        const key = `${team}|${id}`;
        const p = players.get(key) ?? { athlete_id: id, name, did_not_play: false, stats: {}, team };
        for (const [k, v] of Object.entries(counts) as [NflPropStat, number | null | undefined][]) {
            const n = typeof v === 'number' && Number.isSafeInteger(v)
                && (v >= 0 || k.endsWith('_yds')) ? v : null;
            // A row with an unknown count must not turn into a losing
            // zero or a partial sum, even if another row has a count.
            // One aggregated box row per team, name and category. Two
            // aliases can sum, but a repeated row cannot count twice.
            const source = JSON.stringify([team, name, k]);
            const prior = reported.has(source) ? null : p.stats[k];
            reported.add(source);
            p.stats[k] = n === null || prior === null ? null : (prior ?? 0) + n;
        }
        players.set(key, p);
    };
    const box = game.advBoxScore;
    // Missing and malformed categories cannot establish zero participation.
    // Validate each category separately so others can still be graded.
    const table = <T,>(rows: T[] | null | undefined) =>
        Array.isArray(rows) && rows.every(r => r && typeof r === 'object' && !Array.isArray(r)) ? rows : null;
    const passing = table(box?.pass);
    const rushing = table(box?.rush);
    const receiving = table(box?.receiver);
    const side = (id: string | number) => ({ team: { id }, players: [...players.values()].filter((p) => p.team === num(id)) });
    const result = () => ({ status: { completed }, home: side(homeId), away: side(awayId) });
    // Some archived finals contain complete-looking but zero-filled boxes
    // despite positive gains. Restoring a player ID alone cannot repair them.
    // A partial box needs an actual contradiction. A missing distance on
    // a credited catch is not a zero, even when unrelated rows have zeros.
    const fullZeroBox = [passing, rushing, receiving].every(rows => rows?.length && rows.every(row => row.Yds === 0));
    const completedPasses = [
        ...(passing ?? []).filter(row => row.Comp > 0),
        ...(receiving ?? []).filter(row => row.Rec > 0),
    ];
    const zeroCompletions = completedPasses.length > 0 && completedPasses.every(row => row.Yds === 0)
        && [passing, rushing, receiving].every(rows => !rows || rows.every(row => row.Yds == null || row.Yds === 0));
    if (completed && game.plays?.some(play => play.statYardage > 0
        && ((fullZeroBox && (play.pass || play.rush)) || (zeroCompletions && play.pass)))) {
        return result();
    }
    for (const r of passing ?? []) {
        // Only a known completion total can contradict the touchdown count.
        const impossible = Number.isSafeInteger(r.Comp) && r.Comp >= 0 && r.Pass_TD > r.Comp;
        add(num(r.pos_team), r.passer_player_name, { pass_yds: r.Yds, pass_tds: impossible ? null : r.Pass_TD });
    }
    for (const r of rushing ?? []) add(num(r.pos_team), r.rusher_player_name, { rush_yds: r.Yds });
    for (const r of receiving ?? []) add(num(r.pos_team), r.receiver_player_name, { receptions: r.Rec, rec_yds: r.Yds });
    // A candidate with an unambiguous row elsewhere would otherwise
    // settle the disputed counts as zero or as an incomplete sum.
    for (const [key, stats] of ambiguous) {
        const player = players.get(key);
        if (player) for (const stat of stats) player.stats[stat] = null;
    }
    // Only a usable, attributed count establishes coverage. A malformed
    // row or a valid receptions total cannot establish receiving yards.
    const coverage = new Set<string>();
    for (const { team, stats } of players.values()) {
        for (const { stat } of NFL_PROP_STATS) {
            if (stats[stat] != null) coverage.add(`${team}|${stat}`);
        }
    }
    for (const key of unassigned) coverage.delete(key);
    for (const [key, player] of players) {
        for (const { stat } of NFL_PROP_STATS) {
            if (player.stats[stat] !== undefined) continue;
            const role = stat.startsWith('pass_') ? 'pass' : stat === 'rush_yds' ? 'rush' : 'receiver';
            if (appearances.has(`${key}|${role}`) || !coverage.has(`${player.team}|${stat}`)) player.stats[stat] = null;
        }
    }
    return result();
}

/** An NFL box player's count: their row's number, 0 for a stat they have no row for. */
function nflActualStat(p: NflPropsPlayer, stat: AnyPropStat): number | null {
    const count = p.stats[stat as NflPropStat];
    return count === undefined ? 0 : count;
}

/** The NFL view's options: its columns and counts, and no DNP from a missing box row. */
export const NFL_PROPS_OPTIONS: PropsViewOptions<NflPropsPlayer> = { stats: NFL_PROP_STATS, actual: nflActualStat, absentIsDnp: false };
