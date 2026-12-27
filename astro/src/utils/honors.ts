/**
 * College football honors (/honors, 'cfb-honors'): the national awards' winners and the consensus All-America teams, by year and by school.
 * static/cfb-honors.json holds both, from the NCAA record book (python/tools/build_cfb_honors.py). Its All-America teams end a season before
 * its award winners: `through` and `latest` say which.
 */
import kept from '../static/cfb-honors.json';

/** [season, index into schools, player, position] */
export type AwardRow = [number, number, string, string | null];
/** [season, index into schools, player, position, 1 when unanimous] */
export type AllAmericanRow = [number, number, string, string] | [number, number, string, string, number];
export interface HonorsData {
    through: number; latest: number;
    /** [name, ESPN id, plays in the FBS today] */
    schools: [string, number | null, boolean][];
    awards: { key: string; name: string; for: string; rows: AwardRow[] }[];
    allAmericans: AllAmericanRow[];
}
export const HONORS = kept as unknown as HonorsData;

export const ALL_AMERICA = 'all-america';

export interface HonorSchool { key: string; name: string; id: number | null; fbs: boolean }
export interface Winner { year: number; name: string; position: string | null; school: HonorSchool }
export interface AllAmerican extends Winner { unanimous: boolean }
export interface SchoolCount { school: HonorSchool; n: number; unanimous: number; last: number; rank: number }
export interface SchoolHonors {
    school: HonorSchool;
    awards: { key: string; name: string; winner: Winner }[];
    /** a player once for each season, newest first */
    allAmericans: AllAmerican[];
}

export const schoolKey = (name: string): string => name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const schoolAt = (data: HonorsData, i: number): HonorSchool => {
    const [name, id, fbs] = data.schools[i];
    return { key: schoolKey(name), name, id, fbs };
};
/** The book writes one returner's spot six ways. */
export const spot = (p: string | null): string | null => (p === null ? null : /^(AP|KR\/AP|AP\/KR|RS\/AP|All-Purpose)$/.test(p) ? 'All-purpose' : p === 'RB/AP' ? 'RB' : p);

const winner = (data: HonorsData, [year, school, name, position]: AwardRow): Winner => ({ year, name, position: spot(position), school: schoolAt(data, school) });
const allAmerican = (data: HonorsData, r: AllAmericanRow): AllAmerican => ({ year: r[0], name: r[2], position: spot(r[3]), school: schoolAt(data, r[1]), unanimous: r[4] === 1 });

/** Every school with an honor, by name. */
export const honorSchools = (data: HonorsData): HonorSchool[] => data.schools.map((_, i) => schoolAt(data, i)).sort((a, b) => a.name.localeCompare(b.name));

/** One award's winners, newest first. A tie leaves two rows for its season. */
export const winners = (data: HonorsData, key: string): Winner[] => (data.awards.find((a) => a.key === key)?.rows ?? []).map((r) => winner(data, r)).sort((a, b) => b.year - a.year);

/** The seasons with a consensus team, newest first. */
export const allAmericaSeasons = (data: HonorsData): number[] => [...new Set(data.allAmericans.map((r) => r[0]))].sort((a, b) => b - a);

const LINE = ['QB', 'RB', 'HB', 'FB', 'B', 'WR', 'E', 'TE', 'OL', 'T', 'G', 'C', 'DL', 'LB', 'DB', 'All-purpose', 'KR', 'PK', 'P'];
const order = (p: string | null) => { const i = LINE.indexOf(p ?? ''); return i < 0 ? LINE.length : i; };

/** One season's consensus team, in the order a lineup is read. */
export const allAmericaTeam = (data: HonorsData, season: number): AllAmerican[] => data.allAmericans.filter((r) => r[0] === season).map((r) => allAmerican(data, r))
    .sort((a, b) => order(a.position) - order(b.position) || a.school.name.localeCompare(b.school.name));

/** Schools by how many of these they hold; equal counts share a rank. */
export function bySchool(rows: (Winner & { unanimous?: boolean })[]): SchoolCount[] {
    const counts = new Map<string, SchoolCount>();
    for (const r of rows) {
        const c = counts.get(r.school.key) ?? { school: r.school, n: 0, unanimous: 0, last: 0, rank: 0 };
        c.n++;
        if (r.unanimous) c.unanimous++;
        c.last = Math.max(c.last, r.year);
        counts.set(r.school.key, c);
    }
    const out = [...counts.values()].sort((a, b) => b.n - a.n || b.unanimous - a.unanimous || a.school.name.localeCompare(b.school.name));
    out.forEach((c, i) => { c.rank = i && out[i - 1].n === c.n ? out[i - 1].rank : i + 1; });
    return out;
}

export const allAmericaTotals = (data: HonorsData): SchoolCount[] => bySchool(data.allAmericans.map((r) => allAmerican(data, r)));

/** Everything one school's players have won. */
export function schoolHonors(data: HonorsData, key: string): SchoolHonors | null {
    const i = data.schools.findIndex(([name]) => schoolKey(name) === key);
    if (i < 0) return null;
    return {
        school: schoolAt(data, i),
        awards: data.awards.flatMap((a) => a.rows.filter((r) => r[1] === i).map((r) => ({ key: a.key, name: a.name, winner: winner(data, r) }))).sort((a, b) => b.winner.year - a.winner.year),
        allAmericans: data.allAmericans.filter((r) => r[1] === i).map((r) => allAmerican(data, r)).sort((a, b) => b.year - a.year || order(a.position) - order(b.position)),
    };
}

/** What the address asks for: a known award or the All-America teams, one of their seasons, a known school. Anything else is the default. */
export function honorsPick(q: URLSearchParams, data: HonorsData): { award: string; season: number; school: string | null } {
    const award = q.get('award') ?? '', season = Number(q.get('season')), school = q.get('school') ?? '';
    return {
        award: award === ALL_AMERICA || data.awards.some((a) => a.key === award) ? award : data.awards[0].key,
        season: allAmericaSeasons(data).includes(season) ? season : data.through,
        school: data.schools.some(([name]) => schoolKey(name) === school) ? school : null,
    };
}
