/**
 * The draft page ('bball-draft-board', ACC-2026-0465): /mbb/draft and /wbb/draft list a draft class with each pick's college box plus-minus,
 * and let a reader keep their own order of a past class or of the college players who could be next. Pure: the island imports it.
 *
 * ESPN's draft list carries the player's college id for most picks. A pick is taken as that player only when the surname agrees,
 * then by name at the same college; the ids below are the picks neither finds, each checked by hand.
 */
import { foldText } from '../nba/format';

export type DraftLeague = 'mbb' | 'wbb';
/** The first draft with college ratings behind it (the men's start in 2005-06), and ESPN's first WNBA draft list. */
export const DRAFT_FIRST_YEAR: Record<DraftLeague, number> = { mbb: 2006, wbb: 2018 };
/** The first college season with player ratings. */
export const RATINGS_FIRST_SEASON: Record<DraftLeague, number> = { mbb: 2006, wbb: 2014 };
/** A drafted player's last college season is the draft's, or one or two before it (a redshirt or a year abroad). */
export const LAST_SEASON_BACK = 2;
/** The seasons before the draft's that the season-by-season view shows. */
export const HISTORY_BACK = 5;
/** The producer's own floor for a rating worth ranking. */
export const RATED_MINUTES = 300;
/** Players the search on an upcoming class covers. */
export const POOL_SIZE = 1500;
/** The most players an upcoming board holds. */
export const BOARD_SIZE = 100;

export interface DraftRow {
    season: number;
    round: number;
    overall_pick: number;
    athlete_uid: string | null;
    athlete_full_name: string | null;
    athlete_height: string | null;
    athlete_position_abbreviation: string | null;
    college_id: number | string | null;
    college_name: string | null;
    team_abbreviation: string | null;
    team_display_name: string | null;
}
export interface ValueRow {
    player_id: string | number;
    player: string;
    season: number;
    team_id: string | number;
    min: number;
    box_obpm: number | null;
    box_dbpm: number | null;
    box_bpm: number | null;
}
export interface DraftPick {
    pick: number;
    round: number;
    name: string;
    pro: string | null;
    proName: string | null;
    pos: string | null;
    height: string | null;
    /** the college player's id, null for a pick with no rated college season */
    id: string | null;
    /** the draft list's word for the college, for a pick with none of our numbers */
    college: string | null;
    last: ValueRow | null;
}

const CHECKED: Record<DraftLeague, Record<string, { id: string; name?: string }>> = {
    mbb: {
        '2008-30': { id: '15187' }, '2008-47': { id: '34658' }, '2009-31': { id: '26880' }, '2009-42': { id: '32030' },
        '2010-47': { id: '45995' }, '2013-35': { id: '45525' }, '2014-56': { id: '51524' }, '2021-50': { id: '4397667' },
    },
    wbb: {
        '2018-12': { id: '3151645' }, '2018-18': { id: '18090' }, '2018-31': { id: '18759' }, '2019-3': { id: '3913903', name: 'Teaira McCowan' },
        '2019-4': { id: '3917453', name: 'Katie Lou Samuelson' }, '2022-25': { id: '4065745' },
    },
};

const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);
/** A name's words, without accents, punctuation or a suffix: "D.J. Wagner Jr." is dj wagner. */
export const nameWords = (name: string): string[] =>
    foldText(name).replace(/[.'’‘`]/g, '').replace(/[^a-z]+/g, ' ').split(' ').filter((w) => w && !SUFFIX.has(w));
const uidOf = (uid: string | null) => /a:(\d+)$/.exec(uid ?? '')?.[1] ?? null;

/** Whether a year's draft is over: the last pick listed is named, in the last round the draft before it had. ESPN lists the order before any
 *  pick, a draft can take two days, and asked for a year it has no draft of, ESPN answers the last one: a list naming nobody new is that copy. */
export function draftHeld(rows: readonly DraftRow[], year: number): boolean {
    const mine = rows.filter((r) => r.season === year), before = rows.filter((r) => r.season === year - 1 && r.athlete_full_name);
    const end = mine.reduce<DraftRow | null>((a, r) => (a && a.overall_pick > r.overall_pick ? a : r), null);
    if (!end?.athlete_full_name || end.round < Math.max(1, ...before.map((r) => r.round))) return false;
    const taken = new Set(before.map((r) => r.athlete_uid ?? r.athlete_full_name));
    return mine.some((r) => r.athlete_full_name && !taken.has(r.athlete_uid ?? r.athlete_full_name));
}

/** Every player's seasons, newest first; a season listed twice (a transfer's leftovers) keeps the row with more minutes. */
export function seasonsByPlayer(rows: readonly ValueRow[]): Map<string, ValueRow[]> {
    const out = new Map<string, Map<number, ValueRow>>();
    for (const r of rows) {
        const id = String(r.player_id), mine = out.get(id) ?? new Map<number, ValueRow>();
        if (!mine.has(r.season) || mine.get(r.season)!.min < r.min) mine.set(r.season, r);
        out.set(id, mine);
    }
    return new Map([...out].map(([id, mine]) => [id, [...mine.values()].sort((a, b) => b.season - a.season)]));
}

/** A class in pick order, each pick with the college player he is and that player's last season, from the ratings of the draft's season and the two before. */
export function draftClass(league: DraftLeague, year: number, draft: readonly DraftRow[], values: readonly ValueRow[]): DraftPick[] {
    const inReach = values.filter((v) => v.season <= year && v.season >= year - LAST_SEASON_BACK);
    const byId = seasonsByPlayer(inReach);
    const words = new Map(inReach.map((v) => [v.player, nameWords(v.player)]));
    const byTeam = new Map<string, ValueRow[]>();
    for (const v of inReach) {
        const key = String(v.team_id), there = byTeam.get(key);
        if (there) there.push(v);
        else byTeam.set(key, [v]);
    }
    const link = (r: DraftRow): string | null => {
        const checked = CHECKED[league][`${year}-${r.overall_pick}`];
        if (checked) return checked.id;
        const mine = nameWords(r.athlete_full_name ?? '');
        if (!mine.length) return null;
        const uid = uidOf(r.athlete_uid);
        if (uid && byId.get(uid)?.some((v) => words.get(v.player)!.at(-1) === mine.at(-1))) return uid;
        if (r.college_id == null) return null;
        const same = (w: string[]) => w.join(' ') === mine.join(' ');
        // "Nic Claxton" for Nicolas Claxton: the same initial and a shared surname word
        const close = (w: string[]) => w[0]?.[0] === mine[0][0] && w.slice(1).some((x) => mine.slice(1).includes(x));
        const there = byTeam.get(String(r.college_id)) ?? [];
        for (const rule of [same, close]) {
            const hits = new Set(there.filter((v) => rule(words.get(v.player)!)).map((v) => String(v.player_id)));
            if (hits.size) return hits.size === 1 ? [...hits][0] : null;
        }
        return null;
    };
    return [...draft].filter((r) => r.season === year && r.athlete_full_name).sort((a, b) => a.overall_pick - b.overall_pick).map((r) => {
        const id = link(r), last = id ? byId.get(id)?.[0] ?? null : null;
        return {
            pick: r.overall_pick, round: r.round, name: CHECKED[league][`${year}-${r.overall_pick}`]?.name ?? r.athlete_full_name!.replace(/\s+/g, ' ').trim(),
            pro: r.team_abbreviation, proName: r.team_display_name, pos: r.athlete_position_abbreviation,
            height: r.athlete_height && r.athlete_height !== '0' ? r.athlete_height : null, id: last ? id : null, college: r.college_name, last,
        };
    });
}

/** The college players an upcoming board can search: those with enough minutes by box plus-minus, then the rest by minutes. */
export function draftPool(values: readonly ValueRow[], season: number): ValueRow[] {
    const rows = [...seasonsByPlayer(values.filter((v) => v.season === season)).values()].map(([v]) => v).filter((v) => v.box_bpm != null);
    const rated = (v: ValueRow) => v.min >= RATED_MINUTES;
    return rows.sort((a, b) => Number(rated(b)) - Number(rated(a)) || (rated(a) ? b.box_bpm! - a.box_bpm! : b.min - a.min)).slice(0, POOL_SIZE);
}

// The reader's board
export interface BoardPlayer {
    /** the college player id, `p<pick>` for a pick without one, `x:<name>` for a name the reader typed */
    key: string;
    name: string;
    team: string;
    bpm: number | null;
    /** where the player went, on a past class */
    pick: number | null;
}
const FIELD = '|';
/** The players as one string: an island's props are written into the page, and 1,500 objects there weigh five times as much. */
export const packPlayers = (players: readonly BoardPlayer[]): string =>
    players.map((p) => [p.key, p.name.replaceAll(FIELD, ' '), p.team, p.bpm === null ? '' : p.bpm.toFixed(1), p.pick ?? ''].join(FIELD)).join('\n');
export const unpackPlayers = (packed: string): BoardPlayer[] =>
    packed.split('\n').filter(Boolean).map((line) => {
        const [key, name, team, bpm, pick] = line.split(FIELD);
        return { key, name, team, bpm: bpm === '' ? null : Number(bpm), pick: pick === '' ? null : Number(pick) };
    });

/** The listed player a typed name belongs to, or a player of its own when it is nobody's or more than one's. */
export function typedPlayer(typed: string, listed: readonly BoardPlayer[]): BoardPlayer {
    const name = typed.replace(/\s+/g, ' ').trim().slice(0, 60), words = nameWords(name).join(' ');
    const hits = words ? listed.filter((p) => nameWords(p.name).join(' ') === words) : [];
    return hits.length === 1 ? hits[0] : { key: `x:${name.toLowerCase()}`, name, team: '', bpm: null, pick: null };
}

export const boardStore = (league: DraftLeague, year: number, upcoming: boolean) => `gop-draft-${league}-${year}${upcoming ? '-next' : ''}`;
export const writeBoard = (board: readonly BoardPlayer[]): string => JSON.stringify(board.map((p) => [p.key, p.name, p.team]));
/**
 * The order a browser kept. A past class is always whole: a pick the record lacks goes to the end, in draft order. An upcoming board holds
 * only what the reader added, and keeps a player who has since left the search list. A name typed before its player was listed becomes that player.
 */
export function readBoard(saved: string | null, players: readonly BoardPlayer[], upcoming: boolean): BoardPlayer[] {
    const known = new Map(players.map((p) => [p.key, p]));
    let from: unknown;
    try { from = JSON.parse(saved ?? '[]'); } catch { from = []; }
    const board = new Map<string, BoardPlayer>();
    for (const e of Array.isArray(from) ? from : []) {
        if (!Array.isArray(e) || !e.every((x) => typeof x === 'string') || !e[0] || !e[1]) continue;
        const typed = e[0].startsWith('x:') ? typedPlayer(e[1], players) : null;
        const p = known.get(typed?.key ?? e[0]) ?? (upcoming ? { key: e[0], name: e[1], team: e[2] ?? '', bpm: null, pick: null } : null);
        if (p && !board.has(p.key) && !(upcoming && board.size >= BOARD_SIZE)) board.set(p.key, p);
    }
    if (!upcoming) for (const p of players) if (!board.has(p.key)) board.set(p.key, p);
    return [...board.values()];
}
/** The list with one entry moved, `to` held inside it. */
export function moveTo<T>(list: readonly T[], from: number, to: number): T[] {
    const out = [...list];
    if (from < 0 || from >= out.length) return out;
    const [x] = out.splice(from, 1);
    out.splice(Math.max(0, Math.min(out.length, to)), 0, x);
    return out;
}
/** The board to paste elsewhere. */
export const boardText = (title: string, board: readonly BoardPlayer[], url: string): string =>
    [title, ...board.map((p, i) => `${i + 1}. ${p.name}${p.team ? `, ${p.team}` : ''}${p.pick === null ? '' : ` (went ${p.pick})`}`), url].join('\n');
