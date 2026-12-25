/**
 * Which high schools send players to Division I football ('cfb-high-schools', /high-schools): one season's NCAA rosters counted by high
 * school, with the colleges the players are at and who was taken in the next NFL Draft. A high school is its name plus the player's home
 * state, because the rosters give no address and many names repeat (there is a Centennial in California, Arizona and Iowa). Pure;
 * routes/highSchools.ts reads.
 */
import teamIds from '../static/ncaa-football-teams.json';
import type { DraftPick, DraftSchools } from './draftPipeline';
import { STATE_TILES } from './hometowns';
import { nameKey } from './officialBox';

/** The first season whose rosters name a high school for more than four players in five. */
export const HIGH_SCHOOL_FIRST_SEASON = 2023;

export interface NcaaRosterRow { team_name: string | null; player_name: string | null; player_class: string | null; position: string | null; hometown: string | null; high_school: string | null }

/** Schools that draw from many states and share their name with no other: every player is counted in the school's own state. */
const ONE_SCHOOL: Readonly<Record<string, string>> = {
    'img academy': 'FL', 'bishop gorman': 'NV', 'st frances academy': 'MD', 'dematha catholic': 'MD', 'gonzaga college': 'DC', 'st johns college': 'DC',
    'choate rosemary hall': 'CT', 'st thomas more school': 'CT',
};
const ENDING = /\s+(?:(?:senior|sr\.?)\s+)?(?:high school|high|h\.*\s?s\.*)$/i;
/** A row that lists two schools ("Chandler HS / Notre Dame") puts the high school he grew up at first, then a prep school or an earlier college. */
const firstOf = (raw: string) => raw.split('/')[0].trim() || raw.trim();

/** "St. John Bosco HS" and "Saint John Bosco High School" are one school. */
export function highSchoolKey(raw: string): string {
    const key = raw.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)/g, ' ').trim().replace(ENDING, '').toLowerCase().replace(/&/g, ' and ').replace(/['’.]/g, '')
        .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\bsaint\b/g, 'st').replace(/\bmount\b/g, 'mt');
    return key === 'img' ? 'img academy' : key;
}
export const highSchoolSlug = (key: string) => key.replace(/ /g, '-');

export interface HighSchoolPlayer {
    name: string; position: string; year: string; hometown: string;
    college: { id: number | null; name: string; fbs: boolean };
    /** his pick in the draft after the season */
    pick: DraftPick | null;
}
export interface HighSchool { key: string; name: string; /** a state's code, a country, or '' when the rosters give no hometown */ state: string; players: HighSchoolPlayer[]; fbs: number; picks: number; rank: number }
export interface HighSchools {
    /** most players first */
    schools: HighSchool[];
    /** roster rows, and those that name a high school */
    rows: number; named: number;
    /** picks of the next draft found on these rosters */
    picks: number;
}

const placeOf = (hometown: string | null) => { const last = (hometown ?? '').split(',').at(-1)!.trim(); return Object.hasOwn(STATE_TILES, last.toUpperCase()) ? last.toUpperCase() : last === 'AS' ? 'American Samoa' : last; };
const words = (s: string) => { const w = nameKey(s).split(' '); return { first: w[0], last: w.slice(1).join(' ') }; };

/** Each pick's roster row: the same college and name, else the only teammate with that last name whose first name starts the same way (Cam and Cameron). */
function pickRows(rows: readonly NcaaRosterRow[], college: (r: NcaaRosterRow) => number | null, picks: readonly DraftPick[]): Map<NcaaRosterRow, DraftPick> {
    const byCollege = new Map<number, NcaaRosterRow[]>();
    const wanted = new Set(picks.map((p) => p.school?.id));
    for (const r of rows) { const id = college(r); if (id !== null && wanted.has(id)) { const list = byCollege.get(id); if (list) list.push(r); else byCollege.set(id, [r]); } }
    const out = new Map<NcaaRosterRow, DraftPick>();
    for (const p of picks) {
        const team = byCollege.get(p.school?.id ?? -1) ?? [], key = nameKey(p.name), { first, last } = words(p.name);
        let own = team.filter((r) => nameKey(r.player_name) === key);
        if (!own.length && last) own = team.filter((r) => { const w = words(r.player_name ?? ''); return w.last === last && first.length > 1 && w.first.length > 1 && (w.first.startsWith(first) || first.startsWith(w.first)); });
        if (own.length === 1 && !out.has(own[0])) out.set(own[0], p);
    }
    return out;
}

export function highSchools(rows: readonly NcaaRosterRow[], colleges: DraftSchools, draft: readonly DraftPick[]): HighSchools {
    const ids = teamIds as Record<string, number>;
    const collegeId = (r: NcaaRosterRow) => ids[r.team_name ?? ''] ?? null;
    const drafted = pickRows(rows, collegeId, draft);
    const by = new Map<string, HighSchool & { spellings: Map<string, number> }>();
    let named = 0, picks = 0;
    for (const r of rows) {
        const raw = firstOf(r.high_school ?? ''), key = highSchoolKey(raw);
        if (key === '') continue;
        named++;
        const state = ONE_SCHOOL[key] ?? placeOf(r.hometown), id = collegeId(r);
        let s = by.get(`${key}|${state}`);
        if (!s) by.set(`${key}|${state}`, s = { key, name: '', state, players: [], fbs: 0, picks: 0, rank: 0, spellings: new Map() });
        const spelling = raw.replace(ENDING, '');
        s.spellings.set(spelling, (s.spellings.get(spelling) ?? 0) + 1);
        const fbs = id !== null && colleges.fbs.has(id), pick = drafted.get(r) ?? null;
        if (fbs) s.fbs++;
        if (pick) { s.picks++; picks++; }
        s.players.push({
            name: r.player_name ?? '', position: r.position ?? '', year: r.player_class ?? '', hometown: r.hometown ?? '', pick,
            college: { id, fbs, name: (id !== null && colleges.byId.get(id)?.name) || (r.team_name ?? '') },
        });
    }
    const order = (a: HighSchool, b: HighSchool) => b.players.length - a.players.length || b.fbs - a.fbs;
    const schools = [...by.values()].map(({ spellings, ...s }) => ({ ...s, name: [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0] }))
        .sort((a, b) => order(a, b) || a.name.localeCompare(b.name) || a.state.localeCompare(b.state));
    for (const s of schools) s.players.sort((a, b) => (a.pick?.pick ?? 999) - (b.pick?.pick ?? 999) || Number(b.college.fbs) - Number(a.college.fbs) || a.college.name.localeCompare(b.college.name) || a.name.localeCompare(b.name));
    return { schools: ranked(schools), rows: rows.length, named, picks };
}

/** Ranks for a list already in order; schools level on players and FBS players share one. */
export function ranked(list: readonly HighSchool[]): HighSchool[] {
    let rank = 0;
    return list.map((s, i) => { const p = list[i - 1]; if (!p || p.players.length !== s.players.length || p.fbs !== s.fbs) rank = i + 1; return { ...s, rank }; });
}

/** The schools whose name holds every word typed. */
export function findHighSchools(list: readonly HighSchool[], q: string): HighSchool[] {
    const want = highSchoolKey(q).split(' ').filter(Boolean);
    return want.length ? list.filter((s) => want.every((w) => ` ${s.key}`.includes(` ${w}`))) : [];
}

/** The colleges a school's players are at, most first. */
export function collegesOf(s: HighSchool): { name: string; id: number | null; n: number }[] {
    const by = new Map<string, { name: string; id: number | null; n: number }>();
    for (const p of s.players) { const c = by.get(p.college.name); if (c) c.n++; else by.set(p.college.name, { name: p.college.name, id: p.college.id, n: 1 }); }
    return [...by.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name));
}
