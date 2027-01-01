/**
 * What decides a team's games ('bball-win-profile', ACC-2026-0516): of the eight four-factor numbers (its own and its opponents'),
 * the five that differ most between its wins and its losses, a target for each, and its record by how many it met. The rates
 * are the producer's (sdv-db game_team_rates). A target is the midpoint of the average in wins and the average in losses,
 * not the cut that splits this season best, which would flatter itself on so few games.
 */
import type { GameRateRow } from '../resources/teamSeason';
import type { ScheduleRow } from './teamSeason';

export type FactorKey = 'efg_pct' | 'tov_pct' | 'orb_pct' | 'ft_rate';
export type OpponentRate = Pick<GameRateRow, 'game_id' | FactorKey> & { team_id: number | string };

const FACTORS: { key: FactorKey; own: string; opp: string }[] = [
    { key: 'efg_pct', own: 'eFG%', opp: 'Opp eFG%' },
    { key: 'tov_pct', own: 'TOV%', opp: 'Opp TOV%' },
    { key: 'orb_pct', own: 'ORB%', opp: 'Opp ORB%' },
    { key: 'ft_rate', own: 'FT rate', opp: 'Opp FT rate' },
];

/** What a Division I men's team averages in its wins less its losses, 3,817 team seasons, 2015 to 2026 (sportsdataverse-py tools/models/mbb_team_insights/described.json). */
const USUAL_MEN: Record<string, number> = {
    'eFG%': 0.0848, 'TOV%': -0.0116, 'ORB%': 0.0342, 'FT rate': 0.0703, 'Opp eFG%': -0.0865, 'Opp TOV%': 0.0185, 'Opp ORB%': -0.0337, 'Opp FT rate': -0.0742,
};
export const usualGap = (league: string, label: string): number | null => (league === 'mbb' ? (USUAL_MEN[label] ?? null) : null);

export interface Target {
    label: string;
    key: FactorKey;
    /** the target is at least this (true) or at most this (false), by which side its wins fall on */
    atLeast: boolean;
    target: number;
    inWins: number;
    inLosses: number;
    met: { wins: number; losses: number };
    missed: { wins: number; losses: number };
}
export interface WinProfile {
    games: number;
    wins: number;
    losses: number;
    targets: Target[];
    /** the record with each number of targets met, all of them first; counts with no game are left out */
    byMet: { met: number; wins: number; losses: number }[];
}

export const MIN_EACH = 5;
export const TARGETS = 5;

const mean = (v: readonly number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const variance = (v: readonly number[], m: number) => v.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, v.length - 1);

/** Whether the team's own games already hold MIN_EACH wins and losses, so there is a profile to sell before the opponents' are read. */
export function enoughForProfile(schedule: readonly ScheduleRow[]): boolean {
    const played = schedule.filter((g) => g.rates && g.teamScore !== null && g.oppScore !== null);
    return played.filter((g) => g.teamScore! > g.oppScore!).length >= MIN_EACH && played.filter((g) => g.teamScore! < g.oppScore!).length >= MIN_EACH;
}

/** Null until it has MIN_EACH wins and as many losses: an average of two games is no profile. */
export function winProfile(schedule: readonly ScheduleRow[], opponents: readonly OpponentRate[]): WinProfile | null {
    const oppOf = new Map(opponents.map((r) => [`${r.game_id}:${r.team_id}`, r]));
    const games = schedule.flatMap((g) => {
        const opp = oppOf.get(`${g.gameId}:${g.oppId}`);
        if (!g.rates || !opp || g.teamScore === null || g.oppScore === null || g.teamScore === g.oppScore) return [];
        const values = [...FACTORS.map((f) => g.rates![f.key]), ...FACTORS.map((f) => opp[f.key])];
        return values.some((v) => v == null) ? [] : [{ won: g.teamScore > g.oppScore, values: values.map(Number) }];
    });
    const wins = games.filter((g) => g.won), losses = games.filter((g) => !g.won);
    if (wins.length < MIN_EACH || losses.length < MIN_EACH) return null;
    const ranked = [...FACTORS.map((f) => ({ key: f.key, label: f.own })), ...FACTORS.map((f) => ({ key: f.key, label: f.opp }))].map((f, i) => {
        const w = wins.map((g) => g.values[i]), l = losses.map((g) => g.values[i]);
        const inWins = mean(w), inLosses = mean(l);
        const spread = Math.sqrt((variance(w, inWins) + variance(l, inLosses)) / 2);
        return { ...f, i, inWins, inLosses, target: (inWins + inLosses) / 2, atLeast: inWins >= inLosses, size: spread > 0 ? Math.abs(inWins - inLosses) / spread : 0 };
    }).sort((a, b) => b.size - a.size || a.i - b.i).slice(0, TARGETS);
    const meets = (g: (typeof games)[number], t: (typeof ranked)[number]) => (t.atLeast ? g.values[t.i] >= t.target : g.values[t.i] <= t.target);
    const record = (list: typeof games) => ({ wins: list.filter((g) => g.won).length, losses: list.filter((g) => !g.won).length });
    return {
        games: games.length,
        wins: wins.length,
        losses: losses.length,
        targets: ranked.map((t) => ({
            label: t.label, key: t.key, atLeast: t.atLeast, target: t.target, inWins: t.inWins, inLosses: t.inLosses,
            met: record(games.filter((g) => meets(g, t))), missed: record(games.filter((g) => !meets(g, t))),
        })),
        byMet: Array.from({ length: ranked.length + 1 }, (_, n) => ranked.length - n)
            .map((met) => ({ met, ...record(games.filter((g) => ranked.filter((t) => meets(g, t)).length === met)) })).filter((r) => r.wins + r.losses > 0),
    };
}
