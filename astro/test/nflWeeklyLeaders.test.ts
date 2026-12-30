/**
 * The NFL's week rows and division filter, unit by unit (the boards they feed: nflPlayerBoards.render.test.ts). Rows
 * are the shape the Data API returns (weekly-leaders-nfl-2026-w13.json.gz); the edge cases are cut from them.
 */
import { describe, expect, test } from 'vitest';
import { buildWeekRows } from '../src/resources/weeklyLeaders';
import { conferenceOptions, filterQueries, keepRow, parseBoardFilter } from '../src/utils/conferenceFilter';

const schedule = [{ game_id: 401873103, home_id: 7, away_id: 15, home_team: 'Denver Broncos', away_team: 'Miami Dolphins', home_abbreviation: 'DEN', away_abbreviation: 'MIA' }];
const rush = (name: string, Car: number, EPA: number, EPA_per_Play: number | null) => ({ game_id: 401873103, pos_team_id: 7, rusher_player_name: name, Car, Yds: 1, Rush_TD: 0, EPA, EPA_per_Play, SR: 0.5 });
const season = [
    { player_id: '00-0039732', rusher_player_name: 'B.Nix', team_id: 7, conference: 'AFC', division: 'AFC West' },
    { player_id: '00-0035000', rusher_player_name: 'J.Stidham', team_id: 7, conference: 'AFC', division: 'AFC West' },
    // a season row for the name the box score gives two athletes: it must not link either
    { player_id: '00-0031111', rusher_player_name: 'J.Smith', team_id: 7, conference: 'AFC', division: 'AFC West' },
];

describe('buildWeekRows, the NFL', () => {
    test('an impossible rate cannot qualify more rushes than the player carried', () => {
        const rows = buildWeekRows('rushing', schedule, [rush('Bo Nix', 2, 0.9004212472136714, 0.09)], season, [], 'nfl');
        expect(rows[0].volume).toBe(0);
    });
    test("a rusher's count is EPA over EPA/play: kneel-downs out, none when he only knelt; no sacks taken out", () => {
        const rows = buildWeekRows('rushing', schedule, [rush('Bo Nix', 2, 0.9004212472136714, 0.9004212472136714), rush('Jarrett Stidham', 2, 0, null)], season,
            [{ game_id: 401873103, pos_team_id: 7, passer_player_name: 'Bo Nix', Sck: 3 }], 'nfl', []);
        expect(rows.map((r) => [r.name, r.volume, r.line])).toEqual([['Bo Nix', 1, '2 car, 1 yds'], ['Jarrett Stidham', 0, '2 car, 1 yds']]);
        // college keeps its rule: the box score's carries less the passer's sacks
        const cfb = buildWeekRows('rushing', schedule.map((g) => ({ ...g, fbs_game: true })), [rush('Bo Nix', 5, 1, 0.5)], season,
            [{ game_id: 401873103, pos_team_id: 7, passer_player_name: 'Bo Nix', Sck: 3 }]);
        expect(cfb[0].volume).toBe(2);
    });
    test('the id is the box score\'s ESPN athlete id, else the season row\'s gsis id by team and name, else none', () => {
        const box = [
            { game_id: 401873103, team_id: 7, athlete_name: 'Bo Nix', athlete_id: 4426338 },
            // two athletes of one name on one team in one game: neither is named
            { game_id: 401873103, team_id: 7, athlete_name: 'J.Smith', athlete_id: 1 },
            { game_id: 401873103, team_id: 7, athlete_name: 'J.Smith', athlete_id: 2 },
        ];
        const rows = buildWeekRows('rushing', schedule, [rush('Bo Nix', 3, 1, 0.5), rush('J.Stidham', 3, 1, 0.5), rush('J.Smith', 3, 1, 0.5), rush('Nobody Here', 3, 1, 0.5)], season, [], 'nfl', box);
        expect(rows.map((r) => r.player_id)).toEqual([4426338, '00-0035000', null, null]);
        // conference and division are the team's that season, whoever the player is
        expect(rows[0]).toMatchObject({ conference: 'AFC', division: 'AFC West', team: 'Denver Broncos', opponent: 'MIA', home: true });
        expect(rows[3]).toMatchObject({ conference: 'AFC', division: 'AFC West' });
    });
    test('every game of the week counts (the NFL schedule has no fbs_game); college still keeps FBS vs FBS only', () => {
        expect(buildWeekRows('rushing', schedule, [rush('Bo Nix', 3, 1, 0.5)], season, [], 'nfl')).toHaveLength(1);
        expect(buildWeekRows('rushing', schedule, [rush('Bo Nix', 3, 1, 0.5)], season, [])).toHaveLength(0);
    });
    test('a season row\'s short name with a space after the initial (2002\'s "M. Faulk") still links the per-game "M.Faulk"', () => {
        const rows = buildWeekRows('rushing', schedule, [rush('M.Faulk', 20, 5, 0.25)], [{ player_id: '00-0005230', rusher_player_name: 'M. Faulk', team_id: 7, conference: 'NFC', division: 'NFC West' }], [], 'nfl', []);
        expect(rows[0].player_id).toBe('00-0005230');
    });
});

describe('the division filter', () => {
    const teams = [{ team_id: 15, conference: 'AFC', division: 'AFC East' }, { team_id: 7, conference: 'AFC', division: 'AFC West' }, { team_id: 25, conference: 'NFC', division: 'NFC West' }];
    const options = [...conferenceOptions(teams), ...conferenceOptions(teams, 'division')];
    test('options: the conferences, then the divisions, each a division naming its column; a college option has no column key', () => {
        expect(options).toEqual([
            { slug: 'afc', name: 'AFC' }, { slug: 'nfc', name: 'NFC' },
            { slug: 'afc-east', name: 'AFC East', column: 'division' }, { slug: 'afc-west', name: 'AFC West', column: 'division' }, { slug: 'nfc-west', name: 'NFC West', column: 'division' },
        ]);
        expect(Object.keys(conferenceOptions([{ team_id: 1, conference: 'SEC' }])[0])).toEqual(['slug', 'name']);
    });
    test('a division keeps and reads its column; a conference its own; no tier when tiers are off', () => {
        const f = parseBoardFilter(new URLSearchParams('conference=AFC-East'), options, false);
        expect(filterQueries(f, 2025)).toEqual([{ division: 'AFC East' }]);
        expect(keepRow(f, 2025)({ team_id: 15, conference: 'AFC', division: 'AFC East' })).toBe(true);
        expect(keepRow(f, 2025)({ team_id: 7, conference: 'AFC', division: 'AFC West' })).toBe(false);
        const afc = parseBoardFilter(new URLSearchParams('conference=afc'), options, false);
        expect(filterQueries(afc, 2025)).toEqual([{ conference: 'AFC' }]);
        expect(keepRow(afc, 2025)({ team_id: 7, conference: 'AFC', division: 'AFC West' })).toBe(true);
        expect(parseBoardFilter(new URLSearchParams('tier=g6'), options, false)).toEqual({});
        expect(parseBoardFilter(new URLSearchParams('tier=g6'), options)).toEqual({ tier: 'g6' });
    });
});
