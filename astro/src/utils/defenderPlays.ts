/**
 * Behind 'defender-play-credits': the plays the processor credits to a defender (`advBoxScore.defensive_players`: sacks,
 * interceptions, pass breakups, forced fumbles and fumble recoveries read off the play-by-play), joined to the game
 * page's Defense lines (utils/officialBox.ts `officialDefense`).
 *
 * ESPN's defensive box has no forced fumbles, and lists recoveries (offense and defense together) apart from it, so a
 * line ESPN or the tackle text already gives gains those two. A defender no line holds gets one of his own, without
 * tackles: nothing counted them, so none are printed. That is the whole section for a team with no ESPN defensive box
 * and no tacklers in its text (a 2016 and a 2024 game among the test fixtures), and for most NFL quarter and half
 * windows, which ESPN publishes no box for.
 *
 * The processor credits a recovery to the recovering team's player, so one on a kick, or by the offense after an
 * interception, is listed here too.
 */
import { nameKey } from './officialBox';

/** One row of `advBoxScore.defensive_players`. A game's rows leave out a column no play filled (no `pass_breakups`). */
export interface DefenderRow {
    def_pos_team: number | string
    player_name?: string | null
    sacks?: number | null
    interceptions?: number | null
    pass_breakups?: number | null
    forced_fumbles?: number | null
    fumble_recoveries?: number | null
}

/** Forced fumbles and recoveries on a Defense line; `playsOnly` marks a line with no tackle count to print. */
export interface DefenderCredits {
    FF?: number
    FR?: number
    playsOnly?: boolean
}

interface LineLike { name: string }

// Half sacks are legitimate. Other defensive events are whole counts.
const count = (v: unknown, sacks: boolean): number =>
    typeof v === 'number' && v > 0 && Number.isSafeInteger(sacks ? 2 * v : v) ? v : 0;

/** The names the game's play text calls its teams by ("to the CMich 11" -> "cmich"), which are not always ESPN's
 * abbreviations (CMU). */
export function teamLabels(plays: { text?: unknown }[]): Set<string> {
    const out = new Set<string>();
    for (const p of plays) for (const m of String(p?.text ?? '').matchAll(/\b(?:to|at) the ([A-Z][\w&'.-]*) \d/g)) out.add(m[1].toLowerCase());
    return out;
}

/** "OKSt Devante Averette" -> "Devante Averette": the play text puts the team before a recoverer's name in older college games. */
export function withoutTeamPrefix(name: string, labels?: ReadonlySet<string>): string {
    const [first, ...rest] = name.trim().split(/\s+/);
    // a first and a last name have to be left: "Troy Pride Jr." is not Troy's "Pride Jr."
    return nameKey(rest.join(' ')).includes(' ') && labels?.has(first.toLowerCase()) ? rest.join(' ') : name.trim();
}

/** A play-text short form: "J.Parrish", "Ja.Watson", "J. Hines-Allen" (`init` and the rest), or a lone surname
 * ("CRUMBY", no `init`). A full name, and run-together initials ("D.J. Jones"), are undefined. */
function shortForm(name: string): { init: string, rest: string } | undefined {
    const m = /^([A-Za-z]{1,3})\.\s*(?![A-Za-z]\.)(\S.*)$/.exec(name.trim());
    if (m) return { init: m[1].toLowerCase(), rest: nameKey(m[2]) };
    const key = nameKey(name), words = key.split(' ');
    if (words.length === 1) return { init: '', rest: key };
    return words[0].length === 1 ? { init: words[0], rest: words.slice(1).join(' ') } : undefined;
}

/** Whether one of the two is a short form the other can be: the first name starts the same, and the surname is the
 * same, read past a middle name ("A.St. Brown" is "Amon-Ra St. Brown"). */
function shortFor(a: string, b: string): boolean {
    if (suffix(a) && suffix(b) && suffix(a) !== suffix(b)) return false;
    const s = shortForm(a), o = shortForm(b);
    if (s && o) return s.rest === o.rest && (s.init.startsWith(o.init) || o.init.startsWith(s.init));
    const short = s ?? o;
    if (!short || !short.rest) return false;
    const [first, ...rest] = nameKey(s ? b : a).split(' ');
    return first.startsWith(short.init) && (rest.join(' ') === short.rest || rest.join(' ').endsWith(` ${short.rest}`));
}

const suffix = (name: string): string => /\b(jr|sr|ii|iii|iv|v)\.?$/i.exec(name.trim())?.[1].toLowerCase() ?? '';
const sameName = (a: string, b: string): boolean => nameKey(a) === nameKey(b) && suffix(a) === suffix(b);

/** The lines that can be `name`: the same name, else (`loose`) the same but for a suffix one of the two leaves out, else
 * a short form of it. One is a match; more than one is ambiguous. */
function linesFor<T extends LineLike>(lines: T[], name: string, loose = true): T[] {
    const tiers = [
        (l: T) => sameName(l.name, name),
        (l: T) => loose && nameKey(l.name) === nameKey(name) && !(suffix(l.name) && suffix(name)),
        (l: T) => shortFor(l.name, name),
    ];
    for (const t of tiers) {
        const hits = lines.filter(t);
        if (hits.length > 0) return hits;
    }
    return [];
}

const CREDITS = [['SACK', 'sacks'], ['INT', 'interceptions'], ['PBU', 'pass_breakups'], ['FF', 'forced_fumbles'], ['FR', 'fumble_recoveries']] as const;
type Credits = { name: string } & Record<typeof CREDITS[number][0], number>;

/** The team's rows, one per player: the text can name one man two ways ("OKSt Devante Averette", "Devante Averette").
 * Two full names with different suffixes stay two players ("Michael Carter", "Michael Carter II"). */
function teamCredits(rows: DefenderRow[], teamId: string | number, lines: LineLike[], labels?: ReadonlySet<string>): Credits[] {
    const length = (name: string) => shortForm(name)?.init.length ?? 99;
    const named = rows.filter((r) => String(r?.def_pos_team) === String(teamId) && typeof r.player_name === 'string' && nameKey(r.player_name))
        .map((r) => ({ name: withoutTeamPrefix(String(r.player_name), labels), ...Object.fromEntries(CREDITS.map(([k, col]) => [k, count(r[col], k === 'SACK')])) }) as Credits)
        .filter(row => CREDITS.some(([key]) => row[key] > 0))
        // the fullest names first, so a shorter one is folded into the only fuller name it fits
        .sort((a, b) => length(b.name) - length(a.name));
    const out: Credits[] = [];
    for (const r of named) {
        // A short form may look unique in the play log only because the
        // second candidate has no logged credit. Check the box as well.
        const ambiguous = shortForm(r.name) && linesFor(lines, r.name).length > 1;
        const same = ambiguous ? out.filter(c => sameName(c.name, r.name)) : linesFor(out, r.name, false);
        if (same.length === 1) for (const [k] of CREDITS) same[0][k] += r[k];
        else out.push(r);
    }
    return out;
}

/**
 * The team's Defense lines with the processor's credits joined by name: a full-name match, else a short form, when the
 * line and the credit fit only each other. A defender no line holds is added after them with all his credits. One that
 * could be several lines, or shares a short line with another man ("J.Smith" for Jacob and Jalen), adds only his forced
 * fumbles and recoveries, which no line has: his sacks and interceptions are on one of them already.
 */
export function withDefenderCredits<T extends LineLike>(
    lines: T[],
    rows: DefenderRow[] | null | undefined,
    teamId: string | number,
    labels?: ReadonlySet<string>,
): (T & DefenderCredits)[] {
    const out: (T & DefenderCredits)[] = lines.map((l) => ({ ...l }));
    const claims = teamCredits(rows ?? [], teamId, lines, labels).map((c) => ({ c, hits: linesFor(out, c.name) }));
    const added: Credits[] = [];
    for (const { c, hits } of claims) {
        const [line] = hits;
        const rivals = claims.filter((o) => o.c !== c && hits.length === 1 && o.hits.length === 1 && o.hits[0] === line);
        if (hits.length === 1 && (rivals.length === 0 || sameName(line.name, c.name))) {
            line.FF = (line.FF ?? 0) + c.FF;
            line.FR = (line.FR ?? 0) + c.FR;
            continue;
        }
        // the line is another man's by his own full name: this one, named in full too, is not on it
        const elsewhere = rivals.some((o) => sameName(line.name, o.c.name)) && !shortForm(c.name);
        const own = hits.length === 0 || elsewhere ? c : { ...c, SACK: 0, INT: 0, PBU: 0 };
        if (CREDITS.some(([k]) => own[k] > 0)) added.push(own);
    }
    const weight = (c: Credits) => c.SACK + c.INT + c.FF + c.FR;
    added.sort((a, b) => weight(b) - weight(a) || b.PBU - a.PBU || a.name.localeCompare(b.name));
    return [...out, ...added.map((c) => ({ TOT: 0, SOLO: 0, AST: 0, TFL: 0, QBH: 0, ...c, playsOnly: true }) as unknown as T & DefenderCredits)];
}
