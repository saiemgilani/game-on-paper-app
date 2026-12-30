/**
 * One season's playoff under other formats (/playoff/formats, 'cfb-playoff-formats'): the committee's own order cut at 4, 12, 16 and 24 teams,
 * and each team's exact chance of the title in each. Past 4 teams the top Group of 6 team (Group of 5 before 2024) always has a place, the last one
 * when its rank would not earn one (ACC-2026-0653). No other conference is guaranteed one, which the page says.
 */
import { tierOf } from './conferenceFilter';
import type { BracketSlot } from './playoff';
import { bracketChances, bracketOrder, winChance, type RatedTeam } from './whatIf';

export interface CommitteeRow { season_type: number; week: number; team_id: number | string; rank: number | null }
export const FORMATS = [4, 12, 16, 24] as const;
export type Format = (typeof FORMATS)[number];
/** Teams that skip the first round. */
export const BYE_COUNT: Record<Format, number> = { 4: 0, 12: 4, 16: 0, 24: 8 };
/** Rounds played at the better seed's home. */
export const CAMPUS_ROUNDS: Record<Format, number> = { 4: 0, 12: 1, 16: 1, 24: 2 };
export const FORMATS_FIRST_SEASON = 2014;

export interface FormatTeam extends RatedTeam { /** null: the Group of 6 team, which the committee did not rank */ rank: number | null; /** the title chance in each format, null outside the field */ title: Record<Format, number | null> }
export interface PlayoffFormats {
    teams: FormatTeam[];
    /** how the top Group of 6 team was told: by the committee's ranking, else by the real playoff field, else by its rating */
    groupBy: 'ranking' | 'playoff' | 'rating';
    /** the place a format gave that team, and whose it was; null when its rank earned one */
    given: Record<Format, { to: string; from: string } | null>;
    /** each format's bracket with the favorite of every game moving on, and its champion's title chance */
    brackets: Record<Format, { rounds: { name: string; games: [BracketSlot, BracketSlot][] }[]; champion: BracketSlot }>;
}

const NAMES = ['National Championship', 'Semifinals', 'Quarterfinals', 'Second Round', 'First Round'];
const roundNames = (count: number) => Array.from({ length: count }, (_, i) => (count === 4 && i === 0 ? 'First Round' : NAMES[count - 1 - i]));

/** The newest committee ranking among a season's rows, best first. The final one is filed under the postseason in some seasons. */
export function newestRanking(rows: readonly CommitteeRow[]): { ids: string[]; week: number; seasonType: number } | null {
    const ranked = rows.filter((r) => r.rank !== null);
    if (!ranked.length) return null;
    const at = (r: CommitteeRow) => Number(r.season_type) * 100 + Number(r.week);
    const last = Math.max(...ranked.map(at));
    const mine = ranked.filter((r) => at(r) === last).sort((a, b) => a.rank! - b.rank!);
    return { ids: mine.map((r) => String(r.team_id)), week: Number(mine[0].week), seasonType: Number(mine[0].season_type) };
}

const isGroup = (t: RatedTeam | undefined, season: number) => t !== undefined && tierOf({ team_id: t.id, conference: t.conference }, season) === 'g6';
/** Whether the committee ranked a Group of 6 team. In 2026 it ranked none, and the real field says which one it took. */
export const ranksGroup = (ids: readonly string[], rated: readonly RatedTeam[], season: number): boolean => rated.some((t) => ids.includes(t.id) && isGroup(t, season));

/** Null when the ranking is too short, or a ranked team or one of the real field has no rating: a guess would move every other team's chance. */
export function playoffFormats(ids: readonly string[], rated: readonly RatedTeam[], season: number, realField: readonly string[] = []): PlayoffFormats | null {
    const byId = new Map(rated.map((t) => [t.id, t])), most: Format = 24;
    if (ids.length < most || [...ids.slice(0, most), ...realField].some((id) => !byId.has(id))) return null;
    const none = () => ({ 4: null, 12: null, 16: null, 24: null });
    const ranked = ids.flatMap((id, i): FormatTeam[] => (byId.has(id) ? [{ ...byId.get(id)!, rank: i + 1, title: none() }] : []));
    const best = ranked.find((t) => isGroup(t, season)), took = realField.map((id) => byId.get(id)).find((t) => isGroup(t, season));
    const other = took ?? rated.filter((t) => isGroup(t, season)).toSorted((a, b) => b.rating - a.rating)[0];
    if (!best && !other) return null;
    const group: FormatTeam = best ?? { ...other, rank: null, title: none() };
    /** a format's teams by seed */
    const field = (size: Format) => (size === 4 || (group.rank !== null && group.rank <= size) ? ranked.slice(0, size) : [...ranked.slice(0, size - 1), group]);
    const given = Object.fromEntries(FORMATS.map((size) => [size, field(size).at(-1) === ranked[size - 1] ? null : { to: group.id, from: ranked[size - 1].id }])) as PlayoffFormats['given'];
    const brackets = Object.fromEntries(FORMATS.map((size) => {
        const teams = field(size);
        // four teams have always met on neutral fields; any other format's first round is at the better seed's, as today's is, and so is
        // the second round of 24, as it will be from 2027
        const beats = (a: number, b: number, round: number) => winChance(teams[a - 1].rating, teams[b - 1].rating, round > CAMPUS_ROUNDS[size] ? 'neutral' : a < b ? 'home' : 'away');
        for (const [seed, alive] of bracketChances(size, beats)) teams[seed - 1].title[size] = alive.at(-1)!;
        const slot = (seed: number, pct: number): BracketSlot => ({ seed, teamId: teams[seed - 1].id, pct });
        const rounds: { name: string; games: [BracketSlot, BracketSlot][] }[] = [];
        let left: (number | null)[] = bracketOrder(2 ** Math.ceil(Math.log2(size))).map((s) => (s <= size ? s : null));
        for (let round = 1; left.length > 1; round++) {
            const games: [BracketSlot, BracketSlot][] = [];
            left = Array.from({ length: left.length / 2 }, (_, i) => {
                const [a, b] = [left[2 * i], left[2 * i + 1]];
                if (a === null || b === null) return a ?? b;
                const p = beats(a, b, round);
                games.push([slot(a, p), slot(b, 1 - p)]);
                return p >= 0.5 ? a : b;
            });
            rounds.push({ name: '', games });
        }
        const names = roundNames(rounds.length);
        rounds.forEach((r, i) => { r.name = names[i]; });
        return [size, { rounds, champion: slot(left[0]!, teams[left[0]! - 1].title[size]!) }];
    })) as PlayoffFormats['brackets'];
    return { teams: [...ranked.slice(0, most), ...(given[most] ? [group] : [])], groupBy: best ? 'ranking' : took ? 'playoff' : 'rating', given, brackets };
}
