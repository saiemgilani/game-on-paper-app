import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import {
    filterChoice, filterChoiceSearch, filterSearch, conferenceOptions, conferenceSlug, filterQueries, isFiltered, keepRow, mergeBoard,
    parseBoardFilter, tierLabel, tierOf, type Tier,
} from '../src/utils/conferenceFilter';

// ACC-2026-0092. Every FBS team-season the producer publishes, 2004-2026: cfb.team_summaries'
// season, team_id, pos_team, conference and fbs_class (fixtures/README.md). The conference is the
// team's conference IN THAT SEASON, which is what makes the filter season-correct.
const gz = (name: string) => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/${name}.json.gz`, import.meta.url))).toString());
const fx = gz('cfb-team-conferences');
type TeamSeason = { season: number; team_id: number; pos_team: string; conference: string; fbs_class: string };
const teams: TeamSeason[] = fx.rows.map(([season, team_id, pos_team, conference, fbs_class]: any[]) => ({ season, team_id, pos_team, conference, fbs_class }));
const team = (season: number, id: number) => {
    const t = teams.find((r) => r.season === season && r.team_id === id);
    if (!t) throw new Error(`no ${season} row for team ${id}`);
    return t;
};

describe('tierOf: the owner\'s Power / Group rule, on real team-seasons', () => {
    test('a P4 team: 2024 Georgia (SEC)', () => {
        expect(team(2024, 61).conference).toBe('SEC');
        expect(tierOf(team(2024, 61), 2024)).toBe('p4');
    });
    test('a G6 team: 2024 Boise State (Mountain West)', () => {
        expect(team(2024, 68).conference).toBe('Mountain West');
        expect(tierOf(team(2024, 68), 2024)).toBe('g6');
    });
    test('Notre Dame is P4 as an independent, and in its 2020 ACC season', () => {
        for (const s of [2004, 2010, 2019, 2023, 2024, 2026]) {
            expect(team(s, 87).conference).toBe('FBS Independents');
            expect(tierOf(team(s, 87), s), String(s)).toBe('p4');
        }
        expect(team(2020, 87).conference).toBe('ACC');
        expect(tierOf(team(2020, 87), 2020)).toBe('p4');
    });
    test('other independents are G6: 2024 UConn and Massachusetts', () => {
        expect(tierOf(team(2024, 41), 2024)).toBe('g6');
        expect(tierOf(team(2024, 113), 2024)).toBe('g6');
    });
    test('before 2024 the Pac-12 counts as Power: 2023 Oregon, Washington, Washington State; the Pac-10 too', () => {
        for (const id of [2483, 264, 265, 204]) {
            expect(team(2023, id).conference).toBe('Pac-12');
            expect(tierOf(team(2023, id), 2023)).toBe('p4');
        }
        expect(team(2008, 30).conference).toBe('Pac-10'); // USC
        expect(tierOf(team(2008, 30), 2008)).toBe('p4');
    });
    test('from 2024 a former Pac-12 team is classified by its new conference', () => {
        // UCLA, Oregon, Washington: Big Ten; Utah: Big 12 -- Power 4
        for (const [id, conf] of [[26, 'Big Ten'], [2483, 'Big Ten'], [264, 'Big Ten'], [254, 'Big 12']] as const) {
            expect(team(2024, id).conference).toBe(conf);
            expect(tierOf(team(2024, id), 2024)).toBe('p4');
        }
        // the two that stayed in the 2024-25 Pac-12: Group of 6
        for (const s of [2024, 2025]) for (const id of [265, 204]) {
            expect(team(s, id).conference).toBe('Pac-12');
            expect(tierOf(team(s, id), s)).toBe('g6');
        }
        // 2026: the rebuilt Pac-12 (Boise State among its new members) is Group of 6
        expect(team(2026, 68).conference).toBe('Pac-12');
        expect(tierOf(team(2026, 68), 2026)).toBe('g6');
    });
    test('the Big East (2004-2012) is not one of the Power 5, though the producer calls it P5', () => {
        expect(team(2010, 277)).toMatchObject({ conference: 'Big East', fbs_class: 'P5' }); // West Virginia
        expect(tierOf(team(2010, 277), 2010)).toBe('g6');
    });
    test('against every published team-season, the rule matches the producer\'s fbs_class except the Big East', () => {
        const differs = teams.filter((t) => tierOf(t, t.season) !== (t.fbs_class.startsWith('P') ? 'p4' : 'g6'));
        expect(differs.length).toBeGreaterThan(0);
        expect(new Set(differs.map((t) => t.conference))).toEqual(new Set(['Big East']));
        expect(Math.max(...differs.map((t) => t.season))).toBe(2012);
    });
});

describe('filterQueries: the Data API reads behind a filter', () => {
    // the API filters a column by equality (`conference=SEC`); this applies the same rule to the fixture
    const read = (season: number, q: Record<string, string>) => teams.filter((t) => t.season === season && Object.entries(q).every(([k, v]) => String((t as any)[k]) === v));
    test('for every season and tier, the reads return exactly the teams the rule keeps', () => {
        for (const season of [...new Set(teams.map((t) => t.season))]) {
            for (const tier of ['p4', 'g6'] as Tier[]) {
                const filter = { tier };
                const want = teams.filter((t) => t.season === season && keepRow(filter, season)(t)).map((t) => t.team_id).sort();
                const returned = filterQueries(filter, season).flatMap((q) => read(season, q));
                // nothing the rule keeps is missing...
                expect([...new Set(returned.map((t) => t.team_id))].sort(), `${season} ${tier}`).toEqual(want);
                // ...and no read returns a row the rule drops: a dropped row would take one of a read's
                // 150 slots, and the filter's 150th row would fall off the board
                expect(returned.filter((t) => !keepRow(filter, season)(t)).map((t) => t.pos_team), `${season} ${tier}`).toEqual([]);
                expect(want.length, `${season} ${tier}`).toBeGreaterThan(0);
            }
        }
    });
    test('a conference is one read by its season name; no filter is no read', () => {
        expect(filterQueries({ conference: { slug: 'pac-12', name: 'Pac-12' } }, 2024)).toEqual([{ conference: 'Pac-12' }]);
        expect(filterQueries({ conference: { slug: 'sec', name: 'SEC' }, tier: 'g6' }, 2024)).toEqual([{ conference: 'SEC' }]);
        expect(filterQueries({}, 2024)).toEqual([]);
        expect(filterQueries({ tier: 'p4' }, 2023)).toEqual([{ fbs_class: 'P5' }]);
        expect(filterQueries({ tier: 'g6' }, 2010)).toEqual([{ fbs_class: 'G5' }, { conference: 'Big East' }]);
        // the Big East seasons' Power read goes by conference, so no Big East row takes a slot
        expect(filterQueries({ tier: 'p4' }, 2010)).toEqual([
            { conference: 'ACC' }, { conference: 'Big Ten' }, { conference: 'Big 12' }, { conference: 'SEC' },
            { conference: 'Pac-12' }, { conference: 'Pac-10' }, { team_id: '87' },
        ]);
    });
});

describe('conference options and the URL', () => {
    const opts = (season: number) => conferenceOptions(teams.filter((t) => t.season === season));
    test('a season offers the conferences its teams played in, by name', () => {
        expect(opts(2023).map((o) => o.name)).toContain('Pac-12');
        expect(opts(2010).map((o) => o.name)).toEqual(expect.arrayContaining(['Pac-10', 'Big East', 'Western Athletic']));
        expect(opts(2024).map((o) => o.slug)).toEqual(['acc', 'american-athletic', 'big-12', 'big-ten', 'conference-usa', 'fbs-independents', 'mid-american', 'mountain-west', 'pac-12', 'sec', 'sun-belt']);
        expect(conferenceSlug('Big 12')).toBe('big-12');
    });
    test('?conference= is a slug of that season\'s list; an unknown one is ignored', () => {
        const p = (q: string, season = 2024) => parseBoardFilter(new URLSearchParams(q), opts(season));
        expect(p('conference=pac-12')).toEqual({ conference: { slug: 'pac-12', name: 'Pac-12' } });
        expect(p('conference=PAC-12')).toEqual({ conference: { slug: 'pac-12', name: 'Pac-12' } });
        expect(p('conference=big-east')).toEqual({});
        expect(p('conference=big-east', 2010)).toEqual({ conference: { slug: 'big-east', name: 'Big East' } });
        expect(isFiltered(p('conference=nope&tier=x'))).toBe(false);
        // a conference wins over a tier, as the selects (which clear each other) would have it
        expect(p('conference=sec&tier=g6')).toEqual({ conference: { slug: 'sec', name: 'SEC' } });
        expect(p('conference=nope&tier=g6')).toEqual({ tier: 'g6' });
    });
    test('?tier= takes p4 / g6 (and the pre-2024 p5 / g5 spellings)', () => {
        const p = (q: string) => parseBoardFilter(new URLSearchParams(q), []);
        expect(p('tier=p4')).toEqual({ tier: 'p4' });
        expect(p('tier=P5')).toEqual({ tier: 'p4' });
        expect(p('tier=g6')).toEqual({ tier: 'g6' });
        expect(p('tier=g5')).toEqual({ tier: 'g6' });
        expect(p('tier=')).toEqual({});
    });
    test('labels follow the season', () => {
        expect([tierLabel('p4', 2024), tierLabel('g6', 2024), tierLabel('p4', 2023), tierLabel('g6', 2023)]).toEqual(['Power 4', 'Group of 6', 'Power 5', 'Group of 5']);
    });
    test('the query a filtered board carries to its other boards', () => {
        expect(filterSearch()).toBe('');
        expect(filterSearch('', 'g6')).toBe('&tier=g6');
        expect(filterSearch('big-ten', '')).toBe('&conference=big-ten');
    });
    // design review 2026-12-01 §16: one select, so "Sun Belt" + "Power 4" can no longer be picked
    test('the one filter select: a value per filter, and back to exactly one parameter', () => {
        expect(filterChoice()).toBe('');
        expect(filterChoice('', 'p4')).toBe('tier:p4');
        expect(filterChoice('sun-belt', '')).toBe('conference:sun-belt');
        // a conference is the narrower and wins, as parseBoardFilter decides
        expect(filterChoice('sun-belt', 'p4')).toBe('conference:sun-belt');
        expect(filterChoiceSearch('')).toBe('');
        expect(filterChoiceSearch('tier:g6')).toBe('&tier=g6');
        expect(filterChoiceSearch('conference:big-ten')).toBe('&conference=big-ten');
        expect(filterChoiceSearch('nonsense')).toBe('');
        // each round trip parses back to the filter it came from
        const options = conferenceOptions([{ conference: 'Sun Belt' }, { conference: 'SEC' }]);
        for (const [c, t] of [['', ''], ['', 'p4'], ['', 'g6'], ['sec', ''], ['sun-belt', '']]) {
            const back = parseBoardFilter(new URLSearchParams(filterChoiceSearch(filterChoice(c, t)).slice(1)), options);
            expect([back.conference?.slug ?? '', back.tier ?? '']).toEqual([c, t]);
        }
    });
});

describe('mergeBoard', () => {
    test('dedupes, keeps, orders by the sort column with nulls last, and cuts at the limit', () => {
        const a = [{ id: 1, r: 3, c: 'Big East' }, { id: 2, r: null, c: 'WAC' }, { id: 3, r: 1, c: 'WAC' }];
        const b = [{ id: 3, r: 1, c: 'WAC' }, { id: 4, r: 2, c: 'Big East' }];
        const keep = (x: any) => x.id !== 1;
        expect(mergeBoard([a, b], keep, 'r', true, 10, (x: any) => String(x.id)).map((x) => x.id)).toEqual([3, 4, 2]);
        expect(mergeBoard([a, b], () => true, 'r', false, 2, (x: any) => String(x.id)).map((x) => x.id)).toEqual([1, 4]);
    });
});
