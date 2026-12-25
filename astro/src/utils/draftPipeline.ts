/**
 * Which colleges send players to the NFL ('cfb-draft-pipeline', /draft): every pick since 2008, counted by the school the player left
 * for the draft, with the round and position group, and the home states of one draft's picks. Pure; routes/draftPipeline.ts reads.
 */
import { STATE_TILES } from './hometowns';
import { numberOrNull } from './numberDisplay';

/** The first draft in the source (the league's own list). Earlier ones are not in it. */
export const DRAFT_FIRST_YEAR = 2008;
/** Rosters carry the same player id as the draft list from this draft on (90% of picks and more), so home states start here. */
export const DRAFT_HOME_FIRST_YEAR = 2018;

export type DraftGroup = 'QB' | 'RB' | 'WR' | 'TE' | 'OL' | 'DL' | 'LB' | 'DB' | 'ST';
export const DRAFT_GROUPS: readonly (readonly [DraftGroup, string])[] = [
    ['QB', 'Quarterbacks'], ['RB', 'Running Backs'], ['WR', 'Wide Receivers'], ['TE', 'Tight Ends'], ['OL', 'Offensive Line'],
    ['DL', 'Defensive Line'], ['LB', 'Linebackers'], ['DB', 'Defensive Backs'], ['ST', 'Specialists'],
];
export type DraftRounds = '1' | '2-3' | '4-7';
export const DRAFT_ROUNDS: readonly (readonly [DraftRounds, string, number, number])[] = [['1', 'Round 1', 1, 1], ['2-3', 'Rounds 2 and 3', 2, 3], ['4-7', 'Rounds 4 to 7', 4, 7]];

/** The draft list's names that are not the school's name in `cfb.team_info`, to its ESPN id. Checked by joining each pick's player id to the roster he left. */
const SCHOOL_IDS: Readonly<Record<string, number>> = {
    'Mississippi': 145, 'N.C. State': 152, 'Connecticut': 41, 'University of South Florida': 58, 'Appalachian State': 2026, 'Louisiana-Lafayette': 309,
    'Louisiana-Monroe': 2433, 'Southern Mississippi': 2572, 'San Jose State': 23, 'Hawaii': 62, 'Miami (Ohio)': 193, 'UMass Amherst': 113, 'Texas-El Paso': 2638,
    'Texas-San Antonio': 2636, 'Middle Tennessee State': 2393, 'Tennessee-Chattanooga': 236, 'Tennessee-Martin': 2630, 'Stephen F. Austin State': 2617,
    'Southern Utah State': 253, 'Sam Houston State': 2534, 'Texas State-San Marcos': 326, 'West Texas State': 2704, 'Jackson State University': 2296,
    'Grand Valley': 125, 'Northwestern State (LA)': 2466, 'Southeastern Louisiana': 2545, 'NW Missouri State University': 138, 'Nicholls State': 2447,
    'McNeese State': 2377, 'Charleston': 2128, 'Mount Union College': 426, 'Concordia College St. Paul': 3066, 'Towson State': 119, 'Cal Poly (San Luis Obispo)': 13,
    "Saint Augustine's College": 395, 'University of Arkansas at Pine Bluff': 2029, 'Colorado State (Pueblo)': 2570, 'Missouri Southern': 2403, 'Albany State (GA)': 2013,
    "St. John's (MN)": 2600, 'Indiana PA,  University of': 2291, 'Northeastern State (Ok)': 196, 'Ouachita Baptist University': 2888, 'Wheaton College Illinois': 396,
    'Albion College': 2790, 'Grambling State': 2755, 'Wisconsin-Whitewater': 2745, 'Pittsburg State (KS)': 90, 'Fayetteville State University': 2220,
    'Presbyterian College': 2506, 'Bentley College': 2060, 'Houston Christian University': 2277, 'Northern Michigan University': 128, 'Morehouse College': 60,
    'Penn': 219, 'Harding University': 2264, 'Winston Salem State University': 2736, 'Lehigh University': 2329,
};

export interface DraftRow {
    display_name: string | null; position: string | null; position_group: string | null; espn_id: string | number | null; college_name: string | null;
    draft_year: number | string | null; draft_round: number | string | null; draft_pick: number | string | null; draft_team: string | null;
}
export interface DraftSchoolRow { team_id: number | string; school: string | null; classification: string | null }
export interface DraftHomeRow { athlete_id: number | string | null; birth_place_city: string | null; birth_place_state: string | null; birth_place_country: string | null }

export interface DraftSchool { id: number | null; name: string }
export interface DraftPick {
    year: number; round: number; pick: number; name: string; position: string; group: DraftGroup | null; nfl: string; espnId: string | null;
    /** null: the list gives no college (players who came from overseas or another league) */
    school: DraftSchool | null;
}

/** The college he left for the draft: the list puts it first ("Colorado; Jackson State University"). */
export function lastCollege(raw: string | null): string | null {
    const name = (raw ?? '').split(';')[0].trim();
    return name === '' || name === 'NA' ? null : name;
}

const GROUPS: Readonly<Record<string, DraftGroup>> = { QB: 'QB', RB: 'RB', WR: 'WR', TE: 'TE', OL: 'OL', DL: 'DL', LB: 'LB', DB: 'DB', SPEC: 'ST' };
/** The league's abbreviations as the rest of the site writes them. */
const NFL_ABBR: Readonly<Record<string, string>> = { LA: 'LAR', WAS: 'WSH' };

export interface DraftSchools { byName: ReadonlyMap<string, DraftSchool>; byId: ReadonlyMap<number, DraftSchool>; fbs: ReadonlySet<number> }
export function draftSchools(rows: readonly DraftSchoolRow[]): DraftSchools {
    const byName = new Map<string, DraftSchool>(), byId = new Map<number, DraftSchool>(), fbs = new Set<number>();
    for (const r of rows) {
        if (!r.school) continue;
        const s = { id: Number(r.team_id), name: r.school };
        byId.set(s.id, s);
        byName.set(r.school.toLowerCase(), s);
        if (r.classification === 'fbs') fbs.add(s.id);
    }
    for (const [name, id] of Object.entries(SCHOOL_IDS)) byName.set(name.toLowerCase(), byId.get(id) ?? { id, name });
    return { byName, byId, fbs };
}

/** Every pick, newest draft first and in draft order. */
export function draftPicks(rows: readonly DraftRow[], schools: DraftSchools): DraftPick[] {
    return rows.flatMap((r): DraftPick[] => {
        const year = numberOrNull(r.draft_year), round = numberOrNull(r.draft_round), pick = numberOrNull(r.draft_pick);
        if (year === null || round === null || pick === null || year < DRAFT_FIRST_YEAR) return [];
        const college = lastCollege(r.college_name);
        return [{
            year, round, pick, name: r.display_name ?? '', position: r.position ?? '', group: GROUPS[r.position_group ?? ''] ?? null,
            nfl: NFL_ABBR[r.draft_team ?? ''] ?? r.draft_team ?? '', espnId: r.espn_id === null || r.espn_id === '' ? null : String(r.espn_id),
            school: college === null ? null : schools.byName.get(college.toLowerCase()) ?? { id: null, name: college },
        }];
    }).sort((a, b) => b.year - a.year || a.pick - b.pick);
}

export interface DraftFilter { from: number; to: number; group: DraftGroup | null; rounds: DraftRounds | null; school: number | null }
export function filterPicks(picks: readonly DraftPick[], f: DraftFilter): DraftPick[] {
    const [, , low, high] = DRAFT_ROUNDS.find(([k]) => k === f.rounds) ?? ['', '', 1, 99];
    return picks.filter((p) => p.year >= f.from && p.year <= f.to && (!f.group || p.group === f.group) && p.round >= low && p.round <= high && (f.school === null || p.school?.id === f.school));
}

export interface SchoolTotal { school: DraftSchool; picks: number; rank: number; first: number; early: number; late: number; groups: Record<DraftGroup, number> }
/** Schools by picks, then by first-round picks, then rounds 2 and 3, then name. Schools level on all three share a rank. */
export function schoolTotals(picks: readonly DraftPick[]): SchoolTotal[] {
    const by = new Map<string, SchoolTotal>();
    for (const p of picks) {
        if (!p.school) continue;
        const key = String(p.school.id ?? p.school.name);
        let t = by.get(key);
        if (!t) by.set(key, t = { school: p.school, picks: 0, rank: 0, first: 0, early: 0, late: 0, groups: { QB: 0, RB: 0, WR: 0, TE: 0, OL: 0, DL: 0, LB: 0, DB: 0, ST: 0 } });
        t.picks++;
        if (p.round === 1) t.first++; else if (p.round <= 3) t.early++; else t.late++;
        if (p.group) t.groups[p.group]++;
    }
    const order = (a: SchoolTotal, b: SchoolTotal) => b.picks - a.picks || b.first - a.first || b.early - a.early;
    const out = [...by.values()].sort((a, b) => order(a, b) || a.school.name.localeCompare(b.school.name));
    out.forEach((t, i) => { t.rank = i > 0 && order(out[i - 1], t) === 0 ? out[i - 1].rank : i + 1; });
    return out;
}

/** One school's picks in each draft, oldest first, a year without one included. */
export function picksByYear(picks: readonly DraftPick[], from: number, to: number): { year: number; picks: number; first: number }[] {
    return Array.from({ length: to - from + 1 }, (_, i) => {
        const own = picks.filter((p) => p.year === from + i);
        return { year: from + i, picks: own.length, first: own.filter((p) => p.round === 1).length };
    });
}

export interface DraftHome { city: string | null; state: string }
export interface DraftHomes { byPlayer: ReadonlyMap<string, DraftHome>; abroad: ReadonlySet<string> }
/** Player id to his home state. A player on two rosters keeps the first that names one. */
export function draftHomes(rows: readonly DraftHomeRow[]): DraftHomes {
    const byPlayer = new Map<string, DraftHome>(), abroad = new Set<string>();
    for (const r of rows) {
        const id = r.athlete_id === null ? '' : String(r.athlete_id), state = r.birth_place_state?.trim().toUpperCase() ?? '';
        if (id === '' || byPlayer.has(id)) continue;
        const us = !r.birth_place_country || /^(USA|US|United States)$/i.test(r.birth_place_country);
        if (us && Object.hasOwn(STATE_TILES, state)) byPlayer.set(id, { city: r.birth_place_city?.trim() || null, state });
        else if (!us) abroad.add(id);
    }
    for (const id of byPlayer.keys()) abroad.delete(id);
    return { byPlayer, abroad };
}

/** `draft`: one year, or a run of them ending with the newest. */
export type DraftSpan = `${number}` | 'last5' | 'last10' | 'all';
export function draftSpan(raw: string | null, newest: number): { span: DraftSpan; from: number; to: number } {
    if (raw === 'last5') return { span: raw, from: newest - 4, to: newest };
    if (raw === 'last10') return { span: raw, from: newest - 9, to: newest };
    if (raw === 'all') return { span: raw, from: DRAFT_FIRST_YEAR, to: newest };
    const year = raw && /^\d{4}$/.test(raw) ? Number(raw) : newest, on = year >= DRAFT_FIRST_YEAR && year <= newest ? year : newest;
    return { span: `${on}`, from: on, to: on };
}
export const draftGroup = (raw: string | null): DraftGroup | null => DRAFT_GROUPS.find(([k]) => k === raw?.toUpperCase())?.[0] ?? null;
export const draftRounds = (raw: string | null): DraftRounds | null => DRAFT_ROUNDS.find(([k]) => k === raw)?.[0] ?? null;
