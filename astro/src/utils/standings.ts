import { retrieveConferenceStandings, type ESPNConferenceStandings, type ESPNStandingsEntry } from "../resources/espn";
import type { League } from "./league";

/**
 * FBS conference group ids in display order: the P4, then the G5, then the
 * rebuilt Pac-12 and the independents. Group 80 contains the conferences in ESPN order.
 */
// Team IDs in numeric order, checked against all eleven conference feeds
// on Dec 25, 2026. Recheck membership (including both Sun Belt divisions)
// before enabling a new season. ESPN may reorder teams as results change.
const FBS_2026 = new Map<string, number[] | { east: number[]; west: number[] }>([
    ['8', [2, 8, 57, 61, 96, 99, 142, 145, 201, 238, 245, 251, 333, 344, 2579, 2633]],
    ['5', [26, 30, 77, 84, 120, 127, 130, 135, 158, 164, 194, 213, 264, 275, 356, 2294, 2483, 2509]],
    ['4', [9, 12, 38, 66, 197, 239, 248, 252, 254, 277, 2116, 2132, 2305, 2306, 2628, 2641]],
    ['1', [24, 25, 52, 59, 97, 103, 150, 152, 153, 154, 183, 221, 228, 258, 259, 2390, 2567]],
    ['151', [5, 58, 151, 202, 218, 235, 242, 249, 349, 2226, 2426, 2429, 2636, 2655]],
    ['17', [23, 62, 167, 2005, 2439, 2440, 2449, 2459, 2638, 2751]],
    ['37', { east: [256, 276, 290, 295, 324, 2026, 2247], west: [6, 309, 2032, 2348, 2433, 2572, 2653] }],
    ['15', [16, 113, 189, 193, 195, 2006, 2050, 2084, 2117, 2199, 2309, 2649, 2711]],
    ['12', [48, 55, 98, 166, 338, 2229, 2335, 2393, 2534, 2623]],
    ['9', [21, 36, 68, 204, 265, 278, 326, 328]],
    ['18', [41, 87]],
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

function hasText(value: unknown): value is string {
    return typeof value === 'string' && value.trim().length > 0;
}

function recordParts(record: unknown): number[] | null {
    if (typeof record !== 'string' || !/^\d+-\d+(?:-\d+)?$/.test(record)) return null;
    const [wins, losses, ties = 0] = record.split('-').map(Number);
    return [wins, losses, ties].every(Number.isSafeInteger) ? [wins, losses, ties] : null;
}

// Only the summary labels are unique. Scalars recur after the first block.
function validRecords(row: StandingsRow, league: League): boolean {
    const total = recordParts(row.overall), conference = recordParts(row.conference);
    if (!total || !conference || conference.some((count, i) => count > total[i])) return false;
    if (league === 'nfl') {
        const division = recordParts(row.division);
        if (!division || division.some((count, i) => count > conference[i])) return false;
    }
    if (!/^[+-]?\d+$/.test(row.pointDifferential) || Number(row.pointDifferential) !== row.pointsFor - row.pointsAgainst) return false;
    if (row.streak === '-') return true;
    const streak = /^([WLT])([1-9]\d*)$/.exec(row.streak);
    return !!streak && Number(streak[2]) <= total['WLT'.indexOf(streak[1])];
}

// The scalar stats repeat in every split. Validate the first block before
// "overall" so a valid Home total cannot mask missing or corrupt points.
function validEntry(entry: ESPNStandingsEntry, league: League = 'cfb'): boolean {
    if (!hasText(entry.team?.location) || !Array.isArray(entry.stats) || entry.stats.some(s => !s)) return false;
    const overall = entry.stats.findIndex(s => s.name === 'overall');
    const required = league === 'nfl' ? ['overall', 'vs. Conf.', 'vs. Div.'] : ['overall', 'vs. Conf.'];
    if (required.some(name => entry.stats!.filter(stat => stat.name === name).length !== 1)) return false;
    const block = entry.stats.slice(0, overall);
    for (const name of ['pointsFor', 'pointsAgainst', 'playoffSeed', 'pointDifferential', 'streak']) {
        const value = block.find(s => s.name === name)?.displayValue;
        if (!hasText(value)) return false;
        if (name === 'pointDifferential' || name === 'streak') continue;
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) return false;
    }
    return validRecords(parseStandingsEntry(entry, league), league);
}

function validField(group: ESPNConferenceStandings, expected: number[]): boolean {
    const rows = group.standings?.entries;
    if (!hasText(group.name) || group.standings?.season !== 2026 ||
        !Array.isArray(rows) || rows.length !== expected.length) return false;
    const remaining = new Set(expected.map(String));
    for (const entry of rows) {
        const team = entry?.team?.id;
        if (typeof team !== 'string' || !remaining.delete(team) || !validEntry(entry)) return false;
    }
    return remaining.size === 0;
}

// The all-FBS standings response has the same team entries as the individual
// endpoints. Only use it for a verified field. Realignment or a truncated
// response falls back to independent conference reads, never a partial cache.
async function fbsStandings(): Promise<ESPNConferenceStandings[] | null> {
    const root = await retrieveConferenceStandings('80', 'cfb', AbortSignal.timeout(2500));
    if (root?.id !== '80' || root.season?.year !== 2026 || !Array.isArray(root.children)
        || root.children.length !== STANDINGS_CONFERENCES.length) return null;
    const groups = new Map(root.children.map(group => [group?.id, group]));
    const ordered: ESPNConferenceStandings[] = [];
    for (const [id, field] of FBS_2026) {
        const group = groups.get(id);
        if (!group || !hasText(group.name)) return null;
        if (Array.isArray(field)) {
            if (!validField(group, field)) return null;
        } else {
            const divisions = group.children;
            if (group.standings?.entries?.length || !Array.isArray(divisions) || divisions.length !== 2 ||
                divisions[0]?.id !== '167' || divisions[1]?.id !== '168' ||
                !validField(divisions[0], field.east) || !validField(divisions[1], field.west)) return null;
        }
        ordered.push(group);
    }
    return ordered;
}

// Division membership from ESPN's AFC and NFC feeds, December 26, 2026.
const NFL_2026: Record<string, Record<string, number[]>> = {
    '8': { '4': [2, 20, 15, 17], '12': [33, 4, 23, 5], '13': [30, 34, 11, 10], '6': [13, 24, 7, 12] },
    '7': { '1': [6, 21, 19, 28], '10': [3, 8, 16, 9], '11': [29, 27, 1, 18], '3': [25, 22, 26, 14] },
};

// A successful HTTP response can contain an empty or truncated field. Keep
// useful rows for this request but never cache the omission for the entire slate.
function independentFields(results: (ESPNConferenceStandings | null)[], ids: string[], league: League) {
    const years = new Set(results.map(group => group?.season?.year));
    // Other seasons can still render, but we cannot prove the field complete
    // or apply this season's division IDs and roster after realignment.
    let complete = years.size === 1 && years.has(2026);
    const teams = new Set<string>();

    function block(group: ESPNConferenceStandings, year?: number, expected?: number[]) {
        const entries = group.standings?.entries;
        if (!hasText(group.name) || !Array.isArray(entries) || !entries.length ||
            !Number.isInteger(year) || group.standings?.season !== year) {
            complete = false;
            return null;
        }
        if (expected && entries.length !== expected.length) complete = false;
        const rows = entries.filter(entry => {
            const id = entry?.team?.id;
            // A realignment can move a team between two independently served
            // seasons. Deduplicate only within the same season.
            const key = typeof id === 'string' && /^[1-9]\d*$/.test(id) ? year + '/' + id : null;
            if (!key || teams.has(key) ||
                (expected && !expected.includes(Number(id))) || !validEntry(entry, league) ||
                (league === 'nfl' && (!hasText(entry.team?.shortDisplayName ?? entry.team?.displayName ?? entry.team?.abbreviation)
                    || !hasText(entry.stats?.find(s => s.name === 'vs. Div.')?.displayValue)))) {
                complete = false;
                return false;
            }
            teams.add(key);
            return true;
        });
        return rows.length ? { ...group, standings: { ...group.standings, entries: rows } } : null;
    }

    const fields = results.map((group, i) => {
        const id = ids[i];
        if (!group || group.id !== id || !hasText(group.name)) {
            complete = false;
            return null;
        }
        const year = group.season?.year;
        const field = league === 'cfb' && year === 2026 ? FBS_2026.get(id) : undefined;
        const divisions: Record<string, number[]> | undefined = league === 'nfl' && year === 2026 ? NFL_2026[id]
            : field && !Array.isArray(field) ? { '167': field.east, '168': field.west } : undefined;
        if (!divisions && (Array.isArray(field) || !group.children?.length)) return block(group, year, field && Array.isArray(field) ? field : undefined);
        const children = Array.isArray(group.children) ? group.children : [];
        const remaining = new Set(divisions ? Object.keys(divisions) : children.map(child => child?.id));
        if (group.standings?.entries?.length || !children.length) {
            complete = false;
            return null;
        }
        const valid = children.flatMap(child => {
            if (!child?.id || !remaining.delete(child.id)) {
                complete = false;
                return [];
            }
            if (league === 'nfl' && child.standings?.entries?.length !== 4) complete = false;
            const result = block(child, year, divisions?.[child.id]);
            return result ? [result] : [];
        });
        if (remaining.size) complete = false;
        return { ...group, children: valid };
    });
    return { fields, complete };
}
export async function readStandings(league: League): Promise<{ groups: StandingsGroup[]; complete: boolean }> {
    const ids = league === 'nfl' ? NFL_CONFERENCES : STANDINGS_CONFERENCES;
    const bulk = league === 'cfb' ? await fbsStandings() : null;
    const { fields: results, complete } = bulk ? { fields: bulk, complete: true }
        : independentFields(await Promise.all(ids.map(g => retrieveConferenceStandings(g, league))), ids, league);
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
        const [w, l, t] = recordParts(rec) ?? [0, 0, 0];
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
