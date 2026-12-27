/**
 * College football's all-conference teams (/honors?award=all-conference, 'cfb-all-conference'), from 2004: the shape of the private table
 * resources/allConference.ts reads, and what the page counts over it. It is Wikipedia's text rearranged, so it is CC BY-SA 4.0: credit it, link the
 * page and say it was changed wherever it is shown, and add no other source's numbers to it.
 */
import { schoolKey, spot, type HonorSchool } from './honors';

export const ALL_CONFERENCE = 'all-conference';
export const LICENSE_URL = 'https://creativecommons.org/licenses/by-sa/4.0/';

/** [index into schools, player, position, the teams that have him ("1", or "C1M2" where coaches and media each pick one), ESPN id when he has a page] */
export type PickRow = [number, string, string, string] | [number, string, string, string, number];
export interface AllConferenceData {
    license: string; source: string;
    /** the month of the Wikipedia copy it was read from */
    dump: string;
    /** the conferences and seasons it lacks, as a sentence */
    gaps: string;
    /** [key, name] */
    conferences: [string, string][];
    /** [name, ESPN id, plays in the FBS today] */
    schools: [string, number, boolean][];
    /** [conference key, season, the Wikipedia page, its picks] */
    teams: [string, number, string, PickRow[]][];
}

const LINE = ['QB', 'RB', 'WR', 'TE', 'OL', 'T', 'G', 'C', 'DL', 'DE', 'DT', 'LB', 'DB', 'CB', 'S', 'All-purpose', 'RS', 'K', 'P', 'LS', 'ST'];
const lineupOrder = (p: string) => LINE.indexOf(p);

/** Whether a file is the table: every part the page reads, and every pick at a school it lists and a position it knows. */
export function isAllConference(x: unknown): x is AllConferenceData {
    const d = x as AllConferenceData | null;
    return !!d && [d.license, d.gaps].every((t) => typeof t === 'string' && t !== '') && [d.conferences, d.schools, d.teams].every((l) => Array.isArray(l) && l.length > 0)
        && d.schools.every((s) => Array.isArray(s) && typeof s[0] === 'string' && Number.isInteger(s[1]) && typeof s[2] === 'boolean')
        && d.conferences.every(([k]) => d.teams.some(([c]) => c === k))
        && d.teams.every(([k, season, page, rows]) => d.conferences.some(([c]) => c === k) && Number.isInteger(season) && typeof page === 'string' && Array.isArray(rows)
            && rows.every((r) => d.schools[r[0]] !== undefined && typeof r[1] === 'string' && lineupOrder(spot(r[2]) ?? '') >= 0 && /^([CMA]?[123])+$/.test(r[3])));
}

/** Who picks a team, in the order the columns stand: [mark, name, name on a phone]. */
const SELECTORS: [string, string, string][] = [['C', 'Coaches', 'C'], ['M', 'Media', 'M'], ['A', 'AP', 'AP']];
export const ORDINALS = ['', '1st', '2nd', '3rd'];

export interface AllConferencePlayer {
    name: string; position: string; school: HonorSchool; season: number; conference: string;
    /** the best team he is on */
    best: number;
    /** selector to team; '' where the conference names one team */
    by: Record<string, number>;
    /** his ESPN id, when he has a passing, rushing or receiving row that season */
    id: number | null;
}

const schoolAt = (data: AllConferenceData, i: number): HonorSchool => {
    const [name, id, fbs] = data.schools[i];
    return { key: schoolKey(name), name, id, fbs };
};
const player = (data: AllConferenceData, conference: string, season: number, [school, name, position, marks, id]: PickRow): AllConferencePlayer => {
    const by = Object.fromEntries([...marks.matchAll(/([CMA]?)(\d)/g)].map((m) => [m[1], Number(m[2])]));
    return { name, position: spot(position)!, school: schoolAt(data, school), season, conference, best: Math.min(...Object.values(by)), by, id: id ?? null };
};

export const conferenceName = (data: AllConferenceData, key: string): string => data.conferences.find(([k]) => k === key)?.[1] ?? key;

/** A conference's seasons, newest first. */
export const conferenceSeasons = (data: AllConferenceData, key: string): number[] => data.teams.filter(([k]) => k === key).map(([, season]) => season).sort((a, b) => b - a);

/** The seasons between a conference's first and last here that have no team. */
export const missingSeasons = (data: AllConferenceData, key: string): number[] => {
    const have = conferenceSeasons(data, key);
    return Array.from({ length: have[0] - have.at(-1)! + 1 }, (_, i) => have.at(-1)! + i).filter((y) => !have.includes(y));
};

/** The conference and season the address asks for; a season the conference has no team for gives its newest. */
export function allConferencePick(q: URLSearchParams, data: AllConferenceData): { conference: string; season: number } {
    const asked = q.get('conference') ?? '', conference = data.conferences.some(([k]) => k === asked) ? asked : data.conferences[0][0];
    const seasons = conferenceSeasons(data, conference), season = Number(q.get('season'));
    return { conference, season: seasons.includes(season) ? season : seasons[0] };
}

/** The Wikipedia pages behind some seasons, newest first: `shown` says which conference and season. */
export const wikipediaPages = (data: AllConferenceData, shown: (conference: string, season: number) => boolean): { season: number; page: string }[] =>
    data.teams.filter(([k, y]) => shown(k, y)).map(([, season, page]) => ({ season, page })).sort((a, b) => b.season - a.season);

/** One season's team: the players by the best team they are on, each in the order a lineup is read, and the selectors that have a column. */
export function allConferenceTeam(data: AllConferenceData, conference: string, season: number): { page: string; selectors: [string, string, string][]; players: AllConferencePlayer[] } {
    const [, , page, rows] = data.teams.find(([k, y]) => k === conference && y === season) ?? ['', 0, '', []];
    const players = rows.map((r) => player(data, conference, season, r))
        .sort((a, b) => a.best - b.best || lineupOrder(a.position) - lineupOrder(b.position) || a.school.name.localeCompare(b.school.name) || a.name.localeCompare(b.name));
    return { page, selectors: SELECTORS.filter(([k]) => players.some((p) => k in p.by)), players };
}

/** First-team players by school over a conference's seasons here, a player once for each season; equal counts share a rank. */
export function firstTeamTotals(data: AllConferenceData, conference: string): { school: HonorSchool; n: number; last: number; rank: number }[] {
    const seen = new Set<string>(), counts = new Map<number, { school: HonorSchool; n: number; last: number; rank: number }>();
    for (const [key, season, , rows] of data.teams) {
        if (key !== conference) continue;
        for (const r of rows) {
            if (!r[3].includes('1') || seen.has(`${season}|${r[0]}|${r[1]}`)) continue;
            seen.add(`${season}|${r[0]}|${r[1]}`);
            const c = counts.get(r[0]) ?? { school: schoolAt(data, r[0]), n: 0, last: 0, rank: 0 };
            c.n++;
            c.last = Math.max(c.last, season);
            counts.set(r[0], c);
        }
    }
    const out = [...counts.values()].sort((a, b) => b.n - a.n || a.school.name.localeCompare(b.school.name));
    out.forEach((c, i) => { c.rank = i && out[i - 1].n === c.n ? out[i - 1].rank : i + 1; });
    return out;
}

/** Every school on a team here, by name. */
export const allConferenceSchools = (data: AllConferenceData): HonorSchool[] => data.schools.map((_, i) => schoolAt(data, i));

/** The first season with a team from any conference the school was in, or null when it is on none. */
export function schoolSince(data: AllConferenceData, key: string): number | null {
    const i = data.schools.findIndex(([name]) => schoolKey(name) === key), seasons = data.teams.filter(([, , , rows]) => rows.some((r) => r[0] === i)).map(([, y]) => y);
    return i < 0 || !seasons.length ? null : Math.min(...seasons);
}

/** One school's first-team players, newest first, each once a season (a returner who also starts keeps his first spot). */
export function schoolFirstTeam(data: AllConferenceData, key: string): AllConferencePlayer[] {
    const i = data.schools.findIndex(([name]) => schoolKey(name) === key), seen = new Set<string>();
    if (i < 0) return [];
    return data.teams.flatMap(([conference, season, , rows]) => rows.filter((r) => r[0] === i && r[3].includes('1')).map((r) => player(data, conference, season, r)))
        .sort((a, b) => b.season - a.season || lineupOrder(a.position) - lineupOrder(b.position) || a.name.localeCompare(b.name))
        .filter((p) => !seen.has(`${p.season}|${p.name}`) && !!seen.add(`${p.season}|${p.name}`));
}

export const wikipediaUrl = (page: string): string => `https://en.wikipedia.org/wiki/${encodeURIComponent(page.replace(/ /g, '_'))}`;
