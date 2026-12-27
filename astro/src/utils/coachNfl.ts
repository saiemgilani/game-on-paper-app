/**
 * The NFL years of college head coaches (/head-coaches/<coach>). The two leagues' tables share no coach id, so the names were matched by hand
 * (December 27, 2026): one exact name is two people (Jim Mora and his father), so a new coach is added here after a look, never by name alone.
 */
import { retrieveAllTeams } from './teams';

/** A college coach's name -> the name in nfl.head_coach_stints. */
export const NFL_COACHES: ReadonlyMap<string, string> = new Map([
    ...['Al Groh', 'Bill Belichick', 'Bill Callahan', "Bill O'Brien", 'Bobby Petrino', 'Bobby Ross', 'Butch Davis', 'Chan Gailey', 'Chip Kelly', 'Dave Wannstedt',
        'Dennis Erickson', 'Dirk Koetter', 'Doug Marrone', 'Frank Reich', 'Freddie Kitchens', 'Greg Schiano', 'Howard Schnellenberger', 'Jeff Hafley', 'Jim Harbaugh',
        'John Robinson', 'June Jones', 'Kliff Kingsbury', 'Lane Kiffin', 'Lou Holtz', 'Lovie Smith', 'Matt Rhule', 'Mel Tucker', 'Mike Riley', 'Mike Sherman',
        'Nick Saban', 'Pete Carroll', 'Rich Brooks', 'Steve Spurrier', 'Todd Monken', 'Urban Meyer'].map((n) => [n, n] as const),
    ['Herm Edwards', 'Herman Edwards'],
    ['Jim Mora', 'Jim Mora, Jr.'],
]);
/** Howard Schnellenberger's 1973 is the oldest NFL season of any of them. */
export const NFL_COACH_FIRST_SEASON = 1973;
/** The table's team keys -> ESPN's team id today, and the name when it was not today's. */
const TEAMS: Readonly<Record<string, readonly [id: number, then?: string]>> = {
    ari: [22], atl: [1], bal: [11, 'Baltimore Colts'], buf: [2], car: [29], chib: [3], cle: [5], dal: [6], det: [8], gb: [9], hou: [34], ind: [11], jac: [30], kc: [12],
    lac: [24], larm: [14], lv: [13], mia: [15], ne: [17], nyj: [20], oak: [13, 'Oakland Raiders'], phi: [21], sd: [24, 'San Diego Chargers'], sea: [26], sf: [25],
    stl: [14, 'St. Louis Rams'], tb: [27], was: [28, 'Washington'],
};

export interface NflStintRow { season: number | string; pfa_team: string; coach_name: string; is_interim: boolean | null; wins: number | string; losses: number | string; ties: number | string }
export const NFL_STINT_COLUMNS = 'season,pfa_team,coach_name,is_interim,wins,losses,ties';
export interface NflTally { wins: number; losses: number; ties: number }
/** `linked`: the site has that team's page for the season */
export interface NflSeason extends NflTally { season: number; interim: boolean; linked: boolean }
export interface NflTeam extends NflTally { team: number; name: string; from: number; to: number; seasons: NflSeason[] }

const add = (rows: readonly NflTally[]): NflTally => rows.reduce((a, r) => ({ wins: a.wins + r.wins, losses: a.losses + r.losses, ties: a.ties + r.ties }), { wins: 0, losses: 0, ties: 0 });
export const nflTotal = (teams: readonly NflTeam[]): NflTally => add(teams);
/** W-L, with ties when there are any. */
export const nflRecord = (t: NflTally): string => `${t.wins}-${t.losses}${t.ties ? `-${t.ties}` : ''}`;

/** One college coach's NFL seasons by team, newest first; empty for a coach who never had an NFL team. */
export function nflCareer(rows: readonly NflStintRow[], coach: string): NflTeam[] {
    const as = NFL_COACHES.get(coach), index = retrieveAllTeams('nfl');
    if (as === undefined) return [];
    const runs: { key: string; seasons: NflSeason[] }[] = [];
    for (const r of rows.filter((x) => x.coach_name === as).sort((a, b) => Number(a.season) - Number(b.season))) {
        const season = Number(r.season), last = runs.at(-1);
        const one = { season, interim: r.is_interim === true, linked: false, wins: Number(r.wins), losses: Number(r.losses), ties: Number(r.ties) };
        if (last?.key === r.pfa_team && season - last.seasons.at(-1)!.season <= 1) last.seasons.push(one);
        else runs.push({ key: r.pfa_team, seasons: [one] });
    }
    return runs.reverse().map(({ key, seasons }) => {
        const known = TEAMS[key];
        if (!known) throw new Error(`no NFL team for the key ${key}`);
        const [team, then] = known, now = index.find((t) => Number(t.team_id) === team)!;
        const from = seasons[0].season, to = seasons.at(-1)!.season;
        return { team, name: then ?? now.name, from, to, ...add(seasons), seasons: seasons.map((s) => ({ ...s, linked: now.seasons.includes(s.season) })).reverse() };
    });
}
