/**
 * A college player's EPA per play with the defenses he faced taken out ('cfb-player-schedule-adjustment', ACC-2026-0300).
 *
 * For each game against an FBS defense: his EPA, less his plays times (what that defense allowed a play all season, less what the
 * average FBS defense allowed). "Allowed" is `adjusted_breakdowns`' opponent-adjusted, shrunk number. A game against a team outside
 * the FBS has no such number and is left out of both versions.
 *
 * python/tools/check_player_opponent_adjustment.py wrote the rule down and scored it once on 2014 to 2026
 * (python/tests/fixtures/player_opponent_adjustment.json). Passing and rushing passed: the adjusted number repeats the next season a
 * little better than the plain one (a correlation of .376 against .361, and .374 against .361) and forecasts it a little better.
 * Keep the reads, the plays and the floors as that tool has them.
 *
 * Receiving failed there, and a second version failed on 2005 to 2013 (python/tools/check_receiver_opponent_adjustment.py and its
 * record): within a season receivers do better against weaker pass defenses (slope 1.27 +- 0.11), but the adjusted number is not a better
 * forecast. The owner chose on 2026-12-26 to show it all the same, labeled as evening out schedules: keep RECEIVING_NOTE beside it.
 * It counts only games where the play-by-play names the receiver on enough of the passes, since elsewhere it names him mostly on catches.
 */
import { roundNumber } from './misc';
import { PLAYER_NAME_FIELD, type PlayerGameRow, type SeasonRow } from './players';
import { MIN_NAMED_SHARE } from './targetEpaShade';

export type AdjustedCategory = 'passing' | 'rushing' | 'receiving';
export const SCHEDULE_FIRST_SEASON = 2014;
export const SCHEDULE_SPECS: Record<AdjustedCategory, { table: string; name: string; select: string; defense: 'epa_pass_def_shrunk' | 'epa_rush_def_shrunk'; floor: number; title: string; plays: string }> = {
    passing: { table: 'adv_passing', name: PLAYER_NAME_FIELD.passing, select: 'game_id,pos_team_id,passer_player_name,Att,Sck,EPA', defense: 'epa_pass_def_shrunk', floor: 100, title: 'Passing', plays: 'dropbacks' },
    rushing: { table: 'adv_rushing', name: PLAYER_NAME_FIELD.rushing, select: 'game_id,pos_team_id,rusher_player_name,Car,EPA', defense: 'epa_rush_def_shrunk', floor: 50, title: 'Rushing', plays: 'carries' },
    receiving: { table: 'adv_receiving', name: PLAYER_NAME_FIELD.receiving, select: 'game_id,pos_team_id,receiver_player_name,Tar,EPA', defense: 'epa_pass_def_shrunk', floor: 30, title: 'Receiving', plays: 'targets' },
};
export const RECEIVING_NOTE = 'Adjusted receiving evens out schedules, but it has not predicted the next season better than plain EPA/Play. It counts only games where the play-by-play names the receiver on most passes.';
export const DEFENSE_SELECT = 'team_id,epa_pass_def_shrunk,epa_rush_def_shrunk';

export interface DefenseRow { team_id: number | string; epa_pass_def_shrunk: number | null; epa_rush_def_shrunk: number | null }
/** a row of `adv_passing`, `adv_rushing` or `adv_receiving` */
export type AdvGameRow = Record<string, string | number | null>;
/** Whose rows to read: the school and name his season row has in that category. */
export interface AdjustedSubject { category: AdjustedCategory; teamId: string; name: string }
export interface AdjustedLine {
    category: AdjustedCategory; games: number; plays: number;
    /** EPA per play as it was, what the defenses he faced allowed above the average one, and the first less the second */
    raw: number; faced: number; adjusted: number;
}

/**
 * The categories to ask for, from his season rows. A passer's runs are left out: `adv_rushing` counts his sacks as carries but not their EPA.
 */
export function adjustedSubjects(rows: SeasonRow[], season: number): AdjustedSubject[] {
    const mine = rows.filter((r) => Number(r.season) === season && r.team_id != null);
    const sacked = mine.some((r) => r.category === 'passing' && Number(r.sacked ?? 0) > 0);
    return (Object.keys(SCHEDULE_SPECS) as AdjustedCategory[]).flatMap((category) => {
        if (category === 'rushing' && sacked) return [];
        const row = mine.filter((r) => r.category === category).toSorted((a, b) => Number(b.plays ?? 0) - Number(a.plays ?? 0))[0];
        const name = row?.[SCHEDULE_SPECS[category].name as keyof SeasonRow];
        // half the floor: the season's plays count games against teams outside the FBS and are counted a little differently
        if (!row || !name || Number(row.plays ?? 0) < SCHEDULE_SPECS[category].floor / 2) return [];
        return [{ category, teamId: String(row.team_id), name: String(name) }];
    });
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function count(value: unknown): number {
    if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) return NaN;
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : NaN;
}

/** The team's games where the play-by-play names the receiver on MIN_NAMED_SHARE of the pass attempts, from its receiving and passing rows. */
export function wellNamedGames(receiving: AdvGameRow[], passing: AdvGameRow[]): Set<string> {
    const total = (rows: AdvGameRow[], plays: string) => rows.reduce((m, r) => m.set(String(r.game_id), (m.get(String(r.game_id)) ?? 0) + count(r[plays])), new Map<string, number>());
    const attempts = total(passing, 'Att');
    const named = total(receiving.filter((r) => String(r[SCHEDULE_SPECS.receiving.name] ?? '').trim()), 'Tar');
    return new Set([...named].filter(([game, n]) => {
        const total = attempts.get(game);
        return total !== undefined && total > 0 && n <= total && n / total >= MIN_NAMED_SHARE;
    }).map(([game]) => game));
}

/** One category's season, or null under the floor, or where two players of the school share the name in a game. `only` keeps to those games. */
export function adjustedLine(subject: AdjustedSubject, rows: AdvGameRow[], games: PlayerGameRow[], defenses: DefenseRow[], only?: Set<string>): AdjustedLine | null {
    const spec = SCHEDULE_SPECS[subject.category];
    // Each defense gets one vote in the FBS average. A contradictory
    // rating affects every opponent adjustment for this category.
    const allowed = new Map<string, number>();
    for (const d of defenses) {
        const id = String(d.team_id), rate = d[spec.defense];
        if (!finite(rate) || !(count(id) > 0)) continue;
        if (allowed.has(id) && allowed.get(id) !== rate) return null;
        allowed.set(id, rate);
    }
    if (!allowed.size) return null;
    const average = [...allowed.values()].reduce((sum, rate) => sum + rate, 0) / allowed.size;
    const opponent = new Map<string, string | null>();
    for (const g of games) {
        const game = String(g.game_id), id = String(g.opponent_id);
        const conflict = opponent.has(game) && opponent.get(game) !== id;
        opponent.set(game, conflict || id === subject.teamId ? null : id);
    }
    const seen = new Set<string>();
    let [n, epa, faced] = [0, 0, 0];
    for (const r of rows) {
        if (r[spec.name] !== subject.name || String(r.pos_team_id) !== subject.teamId) continue;
        const game = String(r.game_id);
        if (only && !only.has(game)) continue;
        // The scorer fills a null sack cell with zero, but still requires the column.
        const plays = subject.category === 'passing' ? count(r.Att) + (r.Sck === null ? 0 : count(r.Sck)) : count(subject.category === 'rushing' ? r.Car : r.Tar);
        const defense = allowed.get(opponent.get(game) ?? '');
        if (!(plays > 0) || !finite(r.EPA) || defense === undefined) continue;
        if (seen.has(game)) return null;
        seen.add(game);
        n += plays; epa += r.EPA; faced += plays * (defense - average);
    }
    if (n < spec.floor) return null;
    return { category: subject.category, games: seen.size, plays: n, raw: epa / n, faced: faced / n, adjusted: (epa - faced) / n };
}

/** The same thing in words, and which way it moves his number. */
export function facedSentence(line: AdjustedLine): string {
    const doing = line.category === 'rushing' ? 'run' : 'pass';
    if (Math.abs(line.faced) < 0.005) return `The ${doing} defenses he faced were about average.`;
    const [than, moves] = line.faced > 0 ? ['more', 'drops'] : ['less', 'rises'];
    return `The ${doing} defenses he faced allowed ${roundNumber(Math.abs(line.faced), 2, 2)} ${than} EPA/Play than the FBS average, so his number ${moves}.`;
}
