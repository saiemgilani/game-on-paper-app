/**
 * One season's playoff under other formats (/playoff/formats, 'cfb-playoff-formats'): the committee's own order cut at 4, 12, 16 and 24 teams,
 * and each team's exact chance of the title in each. No conference is guaranteed a place here, which the page says.
 */
import type { BracketSlot } from './playoff';
import { bracketChances, bracketOrder, winChance, type RatedTeam } from './whatIf';

export interface CommitteeRow { season_type: number; week: number; team_id: number | string; rank: number | null }
export const FORMATS = [4, 12, 16, 24] as const;
export type Format = (typeof FORMATS)[number];
/** Teams that skip the first round. */
export const BYE_COUNT: Record<Format, number> = { 4: 0, 12: 4, 16: 0, 24: 8 };
export const FORMATS_FIRST_SEASON = 2014;

export interface FormatTeam extends RatedTeam { rank: number; /** the title chance in each format, null outside the field */ title: Record<Format, number | null> }
export interface PlayoffFormats {
    teams: FormatTeam[];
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

/** Null when the ranking is too short or a ranked team has no rating: a guess would move every other team's chance. */
export function playoffFormats(ids: readonly string[], rated: readonly RatedTeam[]): PlayoffFormats | null {
    const byId = new Map(rated.map((t) => [t.id, t]));
    const order = ids.slice(0, Math.max(...FORMATS)).map((id) => byId.get(id));
    if (order.length < Math.max(...FORMATS) || order.some((t) => !t)) return null;
    const teams: FormatTeam[] = order.map((t, i) => ({ ...t!, rank: i + 1, title: { 4: null, 12: null, 16: null, 24: null } }));
    const brackets = Object.fromEntries(FORMATS.map((size) => {
        // four teams have always met on neutral fields; any other format's first round is at the better seed's, as today's is
        const beats = (a: number, b: number, round: number) => winChance(teams[a - 1].rating, teams[b - 1].rating, size === 4 || round > 1 ? 'neutral' : a < b ? 'home' : 'away');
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
    return { teams, brackets };
}
