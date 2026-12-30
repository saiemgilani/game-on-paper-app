import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import { loadStandings, parseStandingsEntry, readStandings, sortStandings } from "../src/utils/standings";

// Real ESPN `standings?group=` bodies, captured 2026-10-18 (see fixtures/README.md).
const capture = (league: string, g: string) =>
    JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/standings-${league}-${g}-2026.json.gz`, import.meta.url))).toString());
const CAPTURED: Record<string, string[]> = { cfb: ["8", "37"], nfl: ["8"] };
// The all-FBS capture supplies the actual conference fields in the independent
// fallback. NFC group 7 was captured Dec 26, 2026, reduced to team and stat fields.
const espn = vi.hoisted(() => ({ everyGroup: false, read: vi.fn(), individual: vi.fn() }));
vi.mock("../src/resources/espn", () => ({
    retrieveConferenceStandings: async (g: string, league = "cfb") => {
        if (g === '80') return espn.read() ?? null;
        const override = espn.individual(g);
        if (override !== undefined) return override;
        if (espn.everyGroup && league === 'cfb') return conference(g);
        return CAPTURED[league]?.includes(g) || espn.everyGroup ? capture(league, g) : null;
    },
}));

function conference(id: string) {
    const root = capture('cfb', '80');
    return { season: root.season, ...root.children.find((group: { id: string }) => group.id === id) };
}

// the real shape: repeated stat blocks, overall first, records named exactly
const entry = {
    team: { id: "333", location: "Alabama", abbreviation: "ALA", logos: [{ href: "x.png" }] },
    stats: [
        { name: "pointDifferential", displayValue: "+38" },
        { name: "pointsAgainst", displayValue: "10" },
        { name: "pointsFor", displayValue: "48" },
        { name: "streak", displayValue: "W1" },
        { name: "playoffSeed", displayValue: "1" },
        { name: "overall", displayValue: "1-0" },
        // Home block re-lists the same scalar names with block-local values
        { name: "pointsFor", displayValue: "999" },
        { name: "Home", displayValue: "1-0" },
        { name: "vs. Conf.", displayValue: "0-0" },
    ],
} as any;

describe("parseStandingsEntry", () => {
    it("takes scalars from the FIRST (overall) block and records by name", () => {
        const r = parseStandingsEntry(entry);
        expect(r).toEqual({
            teamId: "333",
            name: "Alabama",
            abbreviation: "ALA",
            overall: "1-0",
            conference: "0-0",
            division: "",
            pointsFor: 48,
            pointsAgainst: 10,
            pointDifferential: "+38",
            streak: "W1",
            seed: 1,
        });
    });

    it("names an NFL team by its short name, since two share a city", () => {
        const jets = { ...entry, team: { id: "2", location: "New York", shortDisplayName: "Jets", abbreviation: "NYJ" } };
        expect(parseStandingsEntry(jets, "nfl").name).toBe("Jets");
        expect(parseStandingsEntry(jets, "cfb").name).toBe("New York");
    });
});

describe("sortStandings", () => {
    it("uses ESPN's seed only once the whole group is seeded", () => {
        const rows = [
            { seed: 2, overall: "1-0", conference: "0-0", division: "", name: "B" },
            { seed: 1, overall: "1-0", conference: "0-0", division: "", name: "A" },
            { seed: 3, overall: "0-1", conference: "0-0", division: "", name: "C" },
        ] as any[];
        expect(sortStandings(rows).map((r: any) => r.name)).toEqual(["A", "B", "C"]);
    });

    it("a partially seeded group falls back to the record, not the lone seed", () => {
        // AFC East, week 2 2026: ESPN seeded the only team that had played --
        // at 0-1 -- and left the 0-0 teams at 0. Seed-first put the loser on top.
        const rows = [
            { seed: 999, overall: "0-0", conference: "0-0", division: "0-0", name: "Bills" },
            { seed: 999, overall: "0-0", conference: "0-0", division: "0-0", name: "Dolphins" },
            { seed: 1, overall: "0-1", conference: "0-0", division: "0-0", name: "Patriots" },
        ] as any[];
        expect(sortStandings(rows, "nfl").map((r: any) => r.name)).toEqual(["Bills", "Dolphins", "Patriots"]);
    });

    it("counts an NFL tie as half a win in the fallback", () => {
        const rows = [
            { seed: 999, overall: "1-0-1", conference: "0-0", division: "0-0", name: "tied" },   // .750
            { seed: 999, overall: "1-1", conference: "0-0", division: "0-0", name: "even" },     // .500
            { seed: 999, overall: "0-0-1", conference: "0-0", division: "0-0", name: "onlyTie" }, // .500, not .000
            { seed: 999, overall: "0-1", conference: "0-0", division: "0-0", name: "lost" },     // .000
        ] as any[];
        expect(sortStandings(rows, "nfl").map((r: any) => r.name)).toEqual(["tied", "even", "onlyTie", "lost"]);
    });

    it("breaks ties on the league's own record: division for the NFL, conference for CFB", () => {
        const rows = [
            { seed: 999, overall: "2-1", conference: "1-1", division: "0-1", name: "confStrong" },
            { seed: 999, overall: "2-1", conference: "0-1", division: "1-0", name: "divStrong" },
        ] as any[];
        expect(sortStandings(rows, "nfl").map((r: any) => r.name)).toEqual(["divStrong", "confStrong"]);
        expect(sortStandings(rows, "cfb").map((r: any) => r.name)).toEqual(["confStrong", "divStrong"]);
    });
});

// FBS group 80 captured Dec 25, 2026. Matched all 138 entries against the eleven
// individual groups before retaining IDs, names and the stats the page uses.
describe('the complete FBS response', () => {
    it('uses one request and keeps conference order and Sun Belt divisions', async () => {
        espn.individual.mockClear();
        espn.read.mockClear().mockReturnValueOnce(capture('cfb', '80'));
        const { groups, complete } = await readStandings('cfb');
        expect(espn.read).toHaveBeenCalledOnce();
        expect(espn.individual).not.toHaveBeenCalled();
        expect(complete).toBe(true);
        expect(groups.map(g => g.groupId)).toEqual(['8', '5', '4', '1', '151', '17', '37', '15', '12', '9', '18']);
        expect(groups.flatMap(g => g.rows)).toHaveLength(138);
        expect(groups[6].divisions?.map(d => d.rows.length)).toEqual([7, 7]);
    });
    it.each([
        'missing group', 'split season', 'duplicate', 'partial', 'division', 'null stat', 'missing record', 'bad team',
        'substitute', 'conference swap', 'division swap', 'blank location', 'non-string location',
        'bad pointsFor', 'bad pointsAgainst', 'blank points', 'unsafe points', 'missing overall points',
    ])('falls back on %s', async reason => {
        const data = capture('cfb', '80');
        const first = data.children[0].standings;
        if (reason === 'missing group') data.children.shift();
        if (reason === 'split season') first.season--;
        if (reason === 'duplicate') first.entries[0] = first.entries[1];
        if (reason === 'bad team') first.entries[0].team.id = '0';
        if (reason === 'substitute') first.entries[0].team.id = '999999';
        if (reason === 'conference swap') {
            const other = data.children[1].standings.entries;
            [first.entries[0], other[0]] = [other[0], first.entries[0]];
        }
        if (reason === 'division swap') {
            const [east, west] = data.children.at(-1).children.map((d: { standings: { entries: unknown[] } }) => d.standings.entries);
            [east[0], west[0]] = [west[0], east[0]];
        }
        const row = first.entries[0];
        if (reason === 'blank location') row.team.location = '   ';
        if (reason === 'non-string location') row.team.location = 42;
        // Home and Away repeat these stats. A later valid value cannot stand in for the first block.
        const stat = (name: string) => row.stats.find((s: { name: string }) => s.name === name);
        if (reason === 'bad pointsFor') stat('pointsFor').displayValue = 'NaN';
        if (reason === 'bad pointsAgainst') stat('pointsAgainst').displayValue = '12x';
        if (reason === 'blank points') stat('pointsFor').displayValue = ' ';
        if (reason === 'unsafe points') stat('pointsAgainst').displayValue = '99999999999999999999';
        if (reason === 'missing overall points') row.stats.splice(row.stats.indexOf(stat('pointsFor')), 1);
        if (reason === 'null stat') first.entries[0].stats.push(null);
        if (reason === 'missing record') first.entries[0].stats = first.entries[0].stats.filter((s: {name: string}) => s.name !== 'overall');
        if (reason === 'partial') first.entries.pop();
        if (reason === 'division') data.children.at(-1).children.pop();
        espn.read.mockReturnValueOnce(data);
        const { groups, complete } = await readStandings('cfb');
        expect(complete).toBe(false);
        expect(groups.map(g => g.groupId)).toEqual(['8', '37']);
    });
});

describe("loadStandings (cfb)", () => {
    it("renders the Sun Belt as one block holding its East and West divisions (#334, #336)", async () => {
        // The SEC has its 16 teams on the group itself; the Sun Belt's group has
        // none -- they sit on its two division children (167 East, 168 West).
        const groups = await loadStandings("cfb");
        expect(groups.map((g) => [g.groupId, g.shortName, g.rows.length])).toEqual([
            ["8", "SEC", 16],
            ["37", "Sun Belt", 14],
        ]);
        expect(groups[0].divisions).toBeUndefined();
        const [east, west] = groups[1].divisions!;
        expect([east.name, east.rows.length, west.name, west.rows.length]).toEqual(["Sun Belt - East", 7, "Sun Belt - West", 7]);
        expect(east.rows.map((r) => r.name)).toContain("James Madison");
        expect(west.rows.map((r) => r.name)).toContain("Louisiana");
    });
});

describe("readStandings: whether every conference came back (a partial read is never cached)", () => {
    it("a conference whose fetch failed is dropped, and the read is partial", async () => {
        const { groups, complete } = await readStandings("cfb");
        expect(groups).toEqual(await loadStandings("cfb"));
        expect(complete).toBe(false);
        expect((await readStandings("nfl")).complete).toBe(false);
    });
    it.each(['empty', 'wrong conference', 'bad entry', 'malformed children', 'missing team', 'missing division', 'mixed seasons'])(
        'keeps healthy fallback rows but never caches a CFB response with %s', async reason => {
            espn.everyGroup = true;
            const sec = conference('8');
            if (reason === 'empty') sec.standings.entries = [];
            if (reason === 'wrong conference') sec.id = '5';
            if (reason === 'bad entry') sec.standings.entries[0].stats = null;
            if (reason === 'malformed children') {
                sec.standings.entries = [null];
                sec.children = {};
            }
            if (reason === 'missing team') sec.standings.entries.pop();
            if (reason === 'mixed seasons') sec.standings.season--;
            espn.individual.mockImplementation(id => {
                if (id === '8') return sec;
                if (id === '37' && reason === 'missing division') {
                    const sun = conference(id);
                    sun.children.pop();
                    return sun;
                }
            });
            try {
                const { complete, groups } = await readStandings('cfb');
                expect(complete).toBe(false);
                expect(groups.find(g => g.groupId === '5')?.rows).toHaveLength(18);
                if (reason === 'bad entry' || reason === 'missing team') expect(groups[0].rows).toHaveLength(15);
                if (reason === 'malformed children') expect(groups.some(g => g.groupId === '8')).toBe(false);
                if (reason === 'missing division') expect(groups.find(g => g.groupId === '37')?.rows).toHaveLength(7);
            } finally { espn.individual.mockReset(); espn.everyGroup = false; }
        });
    it.each(['empty', 'truncated', 'duplicate', 'malformed', 'missing team'])(
        'preserves the other NFL conference after a %s division response', async reason => {
            const afc = capture('nfl', '8');
            if (reason === 'empty') afc.children[0].standings.entries = [];
            if (reason === 'truncated') afc.children.pop();
            if (reason === 'duplicate') afc.children[0] = afc.children[1];
            if (reason === 'malformed') afc.children = {};
            if (reason === 'missing team') afc.children[0].standings.entries.pop();
            espn.everyGroup = true;
            espn.individual.mockReturnValueOnce(afc);
            try {
                const { complete, groups } = await readStandings('nfl');
                expect(complete).toBe(false);
                expect(groups.filter(g => g.name.startsWith('NFC')).flatMap(g => g.rows)).toHaveLength(16);
                const afcRows = groups.filter(g => g.name.startsWith('AFC')).map(g => [g.groupId, g.rows.length]);
                const healthy = [['12', 4], ['13', 4], ['6', 4]];
                if (reason === 'malformed') expect(afcRows).toEqual([]);
                else if (reason === 'truncated') expect(afcRows).toEqual([['4', 4], ['12', 4], ['13', 4]]);
                else if (reason === 'missing team') expect(afcRows).toEqual([['4', 3], ...healthy]);
                else expect(afcRows).toEqual(healthy);
                expect(new Set(groups.map(g => g.groupId)).size).toBe(groups.length);
            } finally { espn.everyGroup = false; }
        });
    it('preserves both conference records when a team crosses seasons', async () => {
        const earlier = conference('8');
        const later = conference('5');
        later.season.year = later.standings.season = 2027;
        const moved = earlier.standings.entries[0];
        later.standings.entries.push(moved);
        espn.individual.mockReturnValueOnce(earlier).mockReturnValueOnce(later);
        const { groups, complete } = await readStandings('cfb');
        expect(complete).toBe(false);
        const seasons = groups.flatMap(g => g.rows).filter(r => r.teamId === moved.team.id).map(r => r.season);
        expect(seasons).toEqual([2026, 2027]);
    });
    it.each(['cfb', 'nfl'] as const)('keeps an unverified %s season visible without applying the 2026 field or caching it', async league => {
        espn.individual.mockImplementation(id => {
            const group = league === 'cfb' ? conference(id) : capture(league, id);
            group.season.year = 2027;
            for (const block of group.standings ? [group] : group.children) block.standings.season = 2027;
            if (league === 'cfb' && id === '8') group.standings.entries.pop();
            if (league === 'nfl' && id === '8') {
                group.children[0].id = '40';
                const [east, north] = group.children;
                [east.standings.entries[0], north.standings.entries[0]] = [north.standings.entries[0], east.standings.entries[0]];
            }
            return group;
        });
        try {
            const { groups, complete } = await readStandings(league);
            expect(complete).toBe(false);
            expect(groups.flatMap(g => g.rows)).toHaveLength(league === 'cfb' ? 137 : 32);
            if (league === 'nfl') expect(groups[0].groupId).toBe('40');
        } finally { espn.individual.mockReset(); }
    });
    it("every fetch answered: complete", async () => {
        espn.everyGroup = true;
        try {
            expect((await readStandings("cfb")).complete).toBe(true);
            expect((await readStandings("nfl")).complete).toBe(true);
        } finally { espn.everyGroup = false; }
    });
});

describe("loadStandings (nfl)", () => {
    it("still flattens an NFL conference into its four divisions, full names kept", async () => {
        const groups = await loadStandings("nfl");
        expect(groups.map((g) => [g.groupId, g.shortName, g.rows.length])).toEqual([
            ["4", "AFC East", 4],
            ["12", "AFC North", 4],
            ["13", "AFC South", 4],
            ["6", "AFC West", 4],
        ]);
    });
});

it.each([
    ['overall', '5-1-'], ['overall', '5-1-0-0'], ['vs. Conf.', '6-1'], ['vs. Div.', '4-0'],
    ['pointDifferential', '-26'], ['streak', 'L2'], ['streak', 'W6'], ['overall', 'duplicate'],
])('holds only the affected NFL row when %s becomes %s', async (name, value) => {
    const afc = capture('nfl', '8');
    const entry = afc.children[0].standings.entries[0];
    const stat = entry.stats.find((s: { name: string }) => s.name === name);
    if (value === 'duplicate') entry.stats.push({ ...stat, displayValue: '1-5' });
    else stat.displayValue = value;
    espn.everyGroup = true;
    espn.individual.mockReturnValueOnce(afc);
    try {
        const { complete, groups } = await readStandings('nfl');
        expect(complete).toBe(false);
        const teams = groups.flatMap(g => g.rows.map(r => r.teamId));
        expect(teams).toHaveLength(31);
        expect(teams).not.toContain(entry.team.id);
    } finally { espn.everyGroup = false; }
});
