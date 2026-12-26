import { retrieveConferenceStandings, type ESPNConferenceStandings, type ESPNStandingsEntry } from "../resources/espn";
import type { League } from "./league";

/**
 * FBS conference group ids in display order: the P4, then the G5, then the
 * rebuilt Pac-12 and the independents. Group 80 contains the conferences in ESPN order.
 */
const FBS_2026 = new Map<string, number>([
    ['8', 16], ['5', 18], ['4', 16], ['1', 17], ['151', 14], ['17', 10],
    ['37', 14], ['15', 13], ['12', 10], ['9', 8], ['18', 2],
]);
const STANDINGS_CONFERENCES = [...FBS_2026.keys()];

/**
 * NFL conference group ids, AFC then NFC. The conference itself carries no
 * entries -- its four divisions come back as `children`, so two fetches yield
 * the eight blocks the page renders.
 */
const NFL_CONFERENCES = ["8", "7"];

export interface StandingsGroup {
    groupId: string
    name: string
    shortName: string
    rows: StandingsRow[]
    /** A CFB conference with divisions (the Sun Belt) keeps them here; `rows` is every team in it. */
    divisions?: { name: string; rows: StandingsRow[] }[]
}

/** A group is renderable only once it actually has teams in it. */
function toGroup(
    c: ESPNConferenceStandings | null | undefined,
    fallbackId: string,
    league: League,
    // ESPN abbreviates an NFL division to EAST/NORTH/SOUTH/WEST, which collides
    // across the two conferences -- the dropdown would list EAST twice. The full
    // name ("AFC East") is already short, so the NFL keeps it.
    preferFullName = false,
): StandingsGroup | null {
    const entries = c?.standings?.entries ?? [];
    if (!c || entries.length === 0) return null;
    const name = c.name ?? "Conference";
    return {
        groupId: c.id ?? fallbackId,
        name,
        // the dropdown uses ESPN's short form, the standard the chart builder set
        shortName: preferFullName ? name : (c.shortName ?? c.abbreviation ?? name),
        rows: sortStandings(entries.map((e) => ({ ...parseStandingsEntry(e, league), season: c.standings?.season })), league),
    };
}

/**
 * Every standings block for a league, in display order.
 *
 * A conference without divisions carries its entries
 * on the group itself; one with divisions carries none and nests them as
 * `children` -- every NFL conference, and in CFB the Sun Belt (East/West, #334).
 * An NFL division is its own block. A CFB conference stays one block, with its
 * divisions kept for sub-headings (review on #336), so the dropdown lists the
 * Sun Belt once. A failed fetch drops its own block and costs no other.
 */
export async function loadStandings(league: League): Promise<StandingsGroup[]> {
    return (await readStandings(league)).groups;
}

// The all-FBS standings response has the same team entries as the individual
// endpoints. Only use it for a verified field. Realignment or a truncated
// response falls back to independent conference reads, never a partial cache.
async function fbsStandings(): Promise<ESPNConferenceStandings[] | null> {
    const root = await retrieveConferenceStandings('80', 'cfb', AbortSignal.timeout(2500));
    if (root?.id !== '80' || root.season?.year !== 2026 || !Array.isArray(root.children)
        || root.children.length !== STANDINGS_CONFERENCES.length) return null;
    const groups = new Map(root.children.map(group => [group?.id, group]));
    const seen = new Set<string>();
    const ordered: ESPNConferenceStandings[] = [];
    for (const id of STANDINGS_CONFERENCES) {
        const group = groups.get(id);
        if (!group?.name) return null;
        const divisions = id === '37' ? group.children : [group];
        if (!Array.isArray(divisions) || (id === '37' && (group.standings?.entries?.length ||
            divisions.length !== 2 || divisions[0]?.id !== '167' || divisions[1]?.id !== '168'))) return null;
        const expected = FBS_2026.get(id)! / divisions.length;
        for (const division of divisions) {
            const rows = division.standings?.entries;
            if (division.standings?.season !== root.season.year || !Array.isArray(rows)
                || rows.length !== expected) return null;
            for (const entry of rows) {
                const team = entry?.team?.id;
                if (typeof team !== 'string' || !/^[1-9]\d*$/.test(team) || seen.has(team)
                    || !entry.team?.location || !Array.isArray(entry.stats) || entry.stats.some(s => !s)) return null;
                const stats = new Set(entry.stats.filter(s => s.displayValue).map(s => s.name));
                if (!['overall', 'vs. Conf.', 'pointsFor', 'pointsAgainst', 'pointDifferential', 'streak', 'playoffSeed']
                    .every(field => stats.has(field))) return null;
                seen.add(team);
            }
        }
        ordered.push(group);
    }
    return ordered;
}

/**
 * loadStandings, and whether every conference's fetch came back (`complete`). A page that caches its standings
 * caches only a complete read: a partial one (a conference's fetch failed and its block was dropped) would hold
 * the missing conference out for the whole cache window.
 */
export async function readStandings(league: League): Promise<{ groups: StandingsGroup[]; complete: boolean }> {
    const ids = league === 'nfl' ? NFL_CONFERENCES : STANDINGS_CONFERENCES;
    const bulk = league === 'cfb' ? await fbsStandings() : null;
    const results = bulk ?? await Promise.all(ids.map((g) => retrieveConferenceStandings(g, league)));
    const complete = results.every((c) => !!c);
    const groups = results.flatMap((c, i): (StandingsGroup | null)[] => {
        if (!c || c.standings?.entries?.length) return [toGroup(c, ids[i], league)];
        const divisions = (c.children ?? [])
            .map((d) => toGroup(d, `${ids[i]}-${d.id ?? ""}`, league, league === 'nfl'))
            .filter((g): g is StandingsGroup => !!g);
        if (league === 'nfl' || divisions.length === 0) return divisions;
        const name = c.name ?? "Conference";
        return [{
            groupId: c.id ?? ids[i],
            name,
            shortName: c.shortName ?? c.abbreviation ?? name,
            rows: divisions.flatMap((d) => d.rows),
            divisions: divisions.map((d) => ({ name: d.name, rows: d.rows })),
        }];
    }).filter((g): g is StandingsGroup => !!g);
    return { groups, complete };
}

export interface StandingsRow {
    teamId: string
    name: string
    abbreviation?: string
    logo?: string
    overall: string
    conference: string
    /** "vs. Div." -- the NFL's tiebreak record; empty for CFB */
    division: string
    pointsFor: number
    pointsAgainst: number
    pointDifferential: string
    streak: string
    seed: number
    /** the season ESPN's table is for (it opens on the last one until the next starts) */
    season?: number
}

/**
 * ESPN ships an entry's stats as repeated blocks (overall first, then Home /
 * Away / vs Division / vs. Conf. / ...), every block re-listing pointsFor,
 * streak, etc. with block-local values. The FIRST occurrence of each scalar is
 * the overall one; the records are addressed by their exact display names.
 */
export function parseStandingsEntry(entry: ESPNStandingsEntry, league: League = 'cfb'): StandingsRow {
    const first: Record<string, string> = {};
    let overall = "";
    let conference = "";
    let division = "";
    for (const s of entry.stats ?? []) {
        const name = s.name ?? "";
        if (name === "overall" && !overall) overall = s.displayValue ?? "";
        else if (name === "vs. Conf." && !conference) conference = s.displayValue ?? "";
        else if (name === "vs. Div." && !division) division = s.displayValue ?? "";
        else if (!(name in first)) first[name] = s.displayValue ?? "";
    }
    // CFB reads as the location ("Ohio State"). The NFL cannot: two New Yorks
    // and two Los Angeleses share a city, so it takes ESPN's short name
    // ("Jets", "Giants"), which is what every NFL standings table prints.
    const name = league === 'nfl'
        ? (entry.team?.shortDisplayName ?? entry.team?.displayName ?? entry.team?.abbreviation ?? "")
        : (entry.team?.location ?? entry.team?.abbreviation ?? "");
    return {
        teamId: String(entry.team?.id ?? ""),
        name,
        abbreviation: entry.team?.abbreviation,
        logo: entry.team?.logos?.[0]?.href,
        overall,
        conference,
        division,
        pointsFor: Number(first["pointsFor"] ?? 0),
        pointsAgainst: Number(first["pointsAgainst"] ?? 0),
        pointDifferential: first["pointDifferential"] ?? "0",
        streak: first["streak"] ?? "-",
        seed: Number(first["playoffSeed"] ?? 0) || 999,
    };
}

/**
 * ESPN's `playoffSeed` encodes the league's own tiebreak order, which is the
 * right primary key -- but only once ESPN has seeded the WHOLE group. Early in
 * a season it seeds the teams that have played and leaves the rest at 0, so a
 * 0-1 team arrives as "seed 1" above three 0-0 teams (AFC East, week 2 2026).
 * A partially seeded group therefore falls back to the record: overall win
 * percentage, then the league's tiebreak record -- division for the NFL,
 * conference for CFB -- and ESPN's own order after that (the sort is stable).
 */
export function sortStandings(rows: StandingsRow[], league: League = 'cfb'): StandingsRow[] {
    // "W-L" or, in the NFL, "W-L-T": a tie is half a win, the league's own rule
    const winPct = (rec: string) => {
        const [w, l, t = 0] = rec.split("-").map(Number);
        const games = w + l + t;
        return Number.isFinite(games) && games > 0 ? (w + t / 2) / games : 0;
    };
    const fullySeeded = rows.length > 0 && rows.every((r) => r.seed !== 999);
    if (fullySeeded) return rows.toSorted((a, b) => a.seed - b.seed);
    const tiebreak = (r: StandingsRow) => (league === 'nfl' ? r.division : r.conference);
    return rows.toSorted(
        (a, b) => winPct(b.overall) - winPct(a.overall) || winPct(tiebreak(b)) - winPct(tiebreak(a)),
    );
}
