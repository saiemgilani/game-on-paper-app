/**
 * Freshman classes ('cfb-freshman-classes', /recruiting): the freshmen on each FBS roster who were on no Division I roster the season
 * before, counted by team, position and home state. The NCAA's rosters, with ESPN's for a hometown or class they leave out: no commitments,
 * stars or signing dates. Pure; routes/freshmanClasses.ts reads.
 */
import teamIds from '../static/ncaa-football-teams.json';
import type { NcaaRosterRow } from './highSchools';
import { STATE_TILES } from './hometowns';
import { nameKey } from './officialBox';

/** The rosters list hometowns from 2023, and a class needs the season before to tell a freshman who transferred from a new one. */
export const FRESHMAN_FIRST_SEASON = 2024;

export const FRESHMAN_GROUPS = ['QB', 'RB', 'WR', 'TE', 'OL', 'DL', 'LB', 'DB', 'ST'] as const;
export type FreshmanGroup = typeof FRESHMAN_GROUPS[number];
const GROUP_OF: Readonly<Record<string, FreshmanGroup>> = {
    QB: 'QB', RB: 'RB', FB: 'RB', WR: 'WR', TE: 'TE', OL: 'OL', OT: 'OL', OG: 'OL', C: 'OL', DL: 'DL', DE: 'DL', DT: 'DL', NT: 'DL',
    LB: 'LB', DB: 'DB', CB: 'DB', S: 'DB', K: 'ST', P: 'ST', LS: 'ST',
};
export const GROUP_NAMES: Readonly<Record<FreshmanGroup, string>> = {
    QB: 'Quarterbacks', RB: 'Running backs', WR: 'Wide receivers', TE: 'Tight ends', OL: 'Offensive linemen', DL: 'Defensive linemen',
    LB: 'Linebackers', DB: 'Defensive backs', ST: 'Kickers, punters and long snappers',
};

/** From 2023 to 2025 every FBS team but two listed 98 players or more. A shorter list (Memphis had 82 in 2023) would make last season's redshirts look new. */
const MIN_LAST_ROSTER = 95;
/** A team with no class for more players than this has too many freshmen we can't see. */
const MAX_NO_CLASS = 0.1;
/** The least of a team's class with a listed hometown for an in-state share. */
const MIN_HOMES = 0.75;

/** ESPN's row for a player of the season. It knows 96 in 100 of the hometowns the NCAA's lists leave out, and where both have a state they agree 98 times in 100. */
export interface EspnRosterRow { team_id: number | string; full_name: string | null; birth_place_city: string | null; birth_place_state: string | null; birth_place_country: string | null; experience_abbreviation: string | null }
export interface FreshmanTeam { id: number; name: string; state: string | null }
export interface Freshman { team: number; group: FreshmanGroup | null; /** a state's code, `abroad`, or null when no hometown is listed */ home: string | null }
export const ABROAD = 'abroad';
export interface FreshmanClasses {
    players: Freshman[];
    /** the teams whose class can be counted */
    teams: FreshmanTeam[];
    /** the teams left out, by name */
    left: FreshmanTeam[];
}

/** A state's code or its full name ("Warner Robins, Georgia"); every other ending on the rosters of 2024 to 2026 is a country or a territory. */
const CODE_OF = new Map(Object.entries(STATE_TILES).flatMap(([code, [name]]) => [[code, code], [name.toUpperCase(), code]] as [string, string][]));
interface Home { /** a state's code or `abroad` */ at: string; /** the town too, for telling two players of one name apart */ town: string }
const homeOf = (hometown: string | null): Home | null => {
    const parts = (hometown ?? '').split(','), last = parts.pop()!.trim();
    if (last === '') return null;
    const at = CODE_OF.get(last.toUpperCase()) ?? ABROAD;
    return { at, town: `${parts.join('')}|${at === ABROAD ? last : at}`.toLowerCase().replace(/[^a-z|]/g, '') };
};
const espnHome = (r: EspnRosterRow): Home | null => {
    const foreign = r.birth_place_country && !/^(USA|US|United States)$/i.test(r.birth_place_country) ? r.birth_place_country : null;
    return homeOf(foreign || r.birth_place_state ? `${r.birth_place_city ?? ''},${foreign ?? r.birth_place_state}` : null);
};
const IDS = teamIds as Record<string, number>;

export function freshmanClasses(now: readonly NcaaRosterRow[], last: readonly NcaaRosterRow[], espn: readonly EspnRosterRow[], fbs: readonly FreshmanTeam[]): FreshmanClasses {
    // two teammates of one name can't be told apart
    const fill = new Map<string, EspnRosterRow | null>();
    for (const r of espn) { const key = `${Number(r.team_id)}|${nameKey(r.full_name)}`; fill.set(key, fill.has(key) ? null : r); }
    const wanted = new Map(fbs.map((t) => [t.id, t]));
    const sizeWas = new Map<number, number>(), sameTeam = new Set<string>(), elsewhere = new Set<string>();
    for (const r of last) {
        const id = IDS[r.team_name ?? ''], key = nameKey(r.player_name), home = homeOf(r.hometown);
        if (id !== undefined) { sizeWas.set(id, (sizeWas.get(id) ?? 0) + 1); sameTeam.add(`${id}|${key}`); }
        // a name repeats too often, even within a state: of the 45 freshmen since 2024 who shared only that much with a player elsewhere and have an ESPN id, 44 were new
        if (home) elsewhere.add(`${key}|${home.town}`);
    }
    const size = new Map<number, { all: number; none: number }>(), found: Freshman[] = [];
    for (const r of now) {
        const id = IDS[r.team_name ?? ''];
        if (id === undefined || !wanted.has(id)) continue;
        const t = size.get(id) ?? { all: 0, none: 0 };
        size.set(id, t);
        t.all++;
        const key = nameKey(r.player_name), own = fill.get(`${id}|${key}`);
        const year = [r.player_class, own?.experience_abbreviation].find((c) => /^(Fr|So|Jr|Sr|Gr)/i.test(c ?? ''));
        if (!year) t.none++;
        if (!year || !/^Fr/i.test(year)) continue;
        const home = homeOf(r.hometown) ?? (own ? espnHome(own) : null);
        if (sameTeam.has(`${id}|${key}`) || (home && elsewhere.has(`${key}|${home.town}`))) continue;
        found.push({ team: id, group: GROUP_OF[(r.position ?? '').trim().toUpperCase()] ?? null, home: home?.at ?? null });
    }
    const counted = (id: number) => { const t = size.get(id); return !!t && t.none / t.all <= MAX_NO_CLASS && (sizeWas.get(id) ?? 0) >= MIN_LAST_ROSTER; };
    const byName = (a: FreshmanTeam, b: FreshmanTeam) => a.name.localeCompare(b.name);
    const teams = fbs.filter((t) => counted(t.id)).sort(byName), ids = new Set(teams.map((t) => t.id));
    return { players: found.filter((p) => ids.has(p.team)), teams, left: fbs.filter((t) => !ids.has(t.id)).sort(byName) };
}

export type FreshmanSort = 'size' | 'home' | Lowercase<FreshmanGroup>;
export interface FreshmanPick { group: FreshmanGroup | null; state: string | null; team: number | null; sort: FreshmanSort }
/** The picks an address asks for; anything else reads as no pick. */
export function freshmanPick(params: URLSearchParams, teams: readonly FreshmanTeam[]): FreshmanPick {
    const group = FRESHMAN_GROUPS.find((g) => g === params.get('group')?.toUpperCase()) ?? null;
    const code = params.get('state')?.toUpperCase() ?? '', state = Object.hasOwn(STATE_TILES, code) ? code : null;
    const asked = params.get('sort'), byGroup = FRESHMAN_GROUPS.find((g) => g.toLowerCase() === asked);
    // a column the picks take away can't be the order
    const sort: FreshmanSort = asked === 'home' && !state ? 'home' : byGroup && !group ? byGroup.toLowerCase() as FreshmanSort : 'size';
    return { group, state, team: teams.find((t) => String(t.id) === params.get('team'))?.id ?? null, sort };
}

export interface FreshmanTeamRow extends FreshmanTeam {
    rank: number; n: number; groups: Record<FreshmanGroup, number>;
    /** share from the school's own state, of those with a listed hometown; null when too few of the class have one */
    home: number | null;
}
export interface FreshmanStateRow { code: string; n: number; /** share at a school in the state; null when no FBS school is there, or one of them can't be judged */ stayed: number | null; /** the team that took the most, when it took more than one */ top: { team: FreshmanTeam; n: number; tied: boolean } | null }
export interface FreshmanBoard {
    /** the freshmen every pick leaves */
    total: number;
    /** of the position and team picked, any home state */
    positions: { group: FreshmanGroup; n: number; /** the average counted FBS team, same home state */ average: number }[];
    /** freshmen by home state, of the position and team picked */
    byState: Map<string, number>; states: FreshmanStateRow[]; abroad: number; noHome: number;
    /** the teams by the freshmen of the position and state picked */
    teams: FreshmanTeamRow[];
    /** share at a school in their own state, of those with a listed hometown, every pick applied; null when the picked team or state can't be judged */
    stayed: number | null;
    /** the counted FBS average of the position and state picked */
    average: number;
}

const tally = <K>(keys: Iterable<K>) => { const m = new Map<K, number>(); for (const k of keys) m.set(k, (m.get(k) ?? 0) + 1); return m; };

/** Each table ignores the pick it lists: positions for the team and state, states for the team and position, teams for the position and state. */
export function freshmanBoard(c: FreshmanClasses, pick: FreshmanPick): FreshmanBoard {
    const by = new Map(c.teams.map((t) => [t.id, t]));
    const isGroup = (p: Freshman) => !pick.group || p.group === pick.group, isState = (p: Freshman) => !pick.state || p.home === pick.state, isTeam = (p: Freshman) => pick.team === null || p.team === pick.team;
    const inState = (p: Freshman) => p.home !== null && p.home === by.get(p.team)!.state;
    const shown = c.players.filter((p) => isGroup(p) && isState(p) && isTeam(p));

    const fromState = c.players.filter(isState), everyone = tally(fromState.map((p) => p.group)), own = tally(fromState.filter(isTeam).map((p) => p.group));
    const positions = FRESHMAN_GROUPS.map((group) => ({ group, n: own.get(group) ?? 0, average: c.teams.length ? (everyone.get(group) ?? 0) / c.teams.length : 0 }));

    const ofPosition = c.players.filter((p) => isGroup(p) && isTeam(p));
    const homes = tally(ofPosition.map((p) => p.home)), abroad = homes.get(ABROAD) ?? 0, noHome = homes.get(null) ?? 0;
    const byState = new Map([...homes].filter((h): h is [string, number] => h[0] !== null && h[0] !== ABROAD));
    // whether a team's hometowns are listed well enough is judged on its whole class
    const listed = new Map<number, [number, number]>();
    for (const p of c.players) { const l = listed.get(p.team) ?? [0, 0]; l[0]++; if (p.home !== null) l[1]++; listed.set(p.team, l); }
    const sure = (id: number) => { const [n, known] = listed.get(id) ?? [0, 0]; return n > 0 && known / n >= MIN_HOMES; };
    // a school left out, or without hometowns, would read as players who left the state
    const unsure = new Set([...c.left, ...c.teams.filter((t) => !sure(t.id))].map((t) => t.state));
    const judged = new Set(c.teams.map((t) => t.state).filter((s) => !unsure.has(s)));
    const states = [...byState].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([code, n]): FreshmanStateRow => {
        const from = ofPosition.filter((p) => p.home === code), went = [...tally(from.map((p) => p.team))].sort((a, b) => b[1] - a[1] || by.get(a[0])!.name.localeCompare(by.get(b[0])!.name));
        return { code, n, stayed: judged.has(code) ? from.filter(inState).length / n : null, top: went[0][1] > 1 ? { team: by.get(went[0][0])!, n: went[0][1], tied: went[1]?.[1] === went[0][1] } : null };
    });

    const rows = new Map(c.teams.map((t): [number, Omit<FreshmanTeamRow, 'rank' | 'home'> & { near: number; placed: number }] => [t.id, { ...t, n: 0, near: 0, placed: 0, groups: Object.fromEntries(FRESHMAN_GROUPS.map((g) => [g, 0])) as Record<FreshmanGroup, number> }]));
    for (const p of c.players) {
        if (!isGroup(p) || !isState(p)) continue;
        const r = rows.get(p.team)!;
        r.n++;
        if (p.group) r.groups[p.group]++;
        if (p.home !== null) { r.placed++; if (inState(p)) r.near++; }
    }
    const all = [...rows.values()].map(({ near, placed, ...r }): FreshmanTeamRow => ({ ...r, rank: 0, home: placed && sure(r.id) ? near / placed : null }));
    const value = (r: FreshmanTeamRow) => (pick.sort === 'size' ? r.n : pick.sort === 'home' ? r.home ?? -1 : r.groups[pick.sort.toUpperCase() as FreshmanGroup]);
    const teams = all.filter((r) => !pick.state || r.n > 0).sort((a, b) => value(b) - value(a) || b.n - a.n || a.name.localeCompare(b.name));
    teams.forEach((r, i) => { r.rank = i && value(teams[i - 1]) === value(r) ? teams[i - 1].rank : i + 1; });

    const known = shown.filter((p) => p.home !== null), open = (pick.team === null || sure(pick.team)) && (!pick.state || judged.has(pick.state));
    return {
        total: shown.length, positions, byState, states, abroad, noHome, teams,
        stayed: open && known.length ? known.filter(inState).length / known.length : null,
        average: c.teams.length ? all.reduce((n, r) => n + r.n, 0) / c.teams.length : 0,
    };
}
