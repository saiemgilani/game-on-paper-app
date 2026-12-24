// src/utils/reportCard.ts
// ACC-2026-0501 ('bball-report-card'): the player page's report card. One line per skill with the league percentile the
// page already shows and the letter it earns. Nothing here is a new rating and nothing is read for it: a skill the
// producer (or the page's own rank list) did not rank gets no letter.
import type { RankSummary } from '../nba/data/ranks';
import type { ImpactPanel } from './playerImpact';
import type { TeamPlayTypes, PlayTypeLine } from './playerPlayTypes';
import type { SideView } from './shotProfile';

/** `pct` is 0 to 100, higher is better at both ends. `sample` is null for a rating, which has no attempt count. */
export interface ReportSkill { key: string; label: string; hover: string; grade: string; pct: number; sample: number | null; unit: 'FGA' | '3PA' | 'poss' | null }
export interface ReportCard {
    offense: ReportSkill[];
    defense: ReportSkill[];
    /** Skills he has a number for and no league percentile: too few attempts, a season split between teams, or a rating nobody ranked. */
    ungraded: string[];
    /** The one team a traded player's play types are from. */
    playTypeTeam: string | null;
    /** Whether his play types were read, so the possession floor is worth saying even when it dropped them all. */
    playTypes: boolean;
}

/** The lowest percentile of each letter. The league's middle player sits on the B- / C+ line. */
export const GRADE_CUTS: readonly (readonly [number, string])[] = [
    [95, 'A+'], [87, 'A'], [80, 'A-'], [70, 'B+'], [60, 'B'], [50, 'B-'], [40, 'C+'], [30, 'C'], [20, 'C-'], [5, 'D'],
];
/** A play type run or guarded less than this is left off: a percentile on a dozen possessions is noise. */
export const MIN_PLAY_TYPE_POSS = 50;

export const letterGrade = (pct: number): string => GRADE_CUTS.find(([cut]) => pct >= cut)?.[1] ?? 'F';

/** A rank of N as a percentile: first is 100, last is 0 (the producer's own definition). */
export const rankPercentile = (rank: number, of: number): number | null => (of > 1 ? ((of - rank) / (of - 1)) * 100 : null);

const skill = (key: string, label: string, hover: string, pct: number, sample: number | null, unit: ReportSkill['unit']): ReportSkill =>
    ({ key, label, hover, grade: letterGrade(pct), pct, sample, unit });

export interface ReportCardReads {
    /** The page's shooting ranks (at or above the attempt bars), and the attempts behind them (eFG%'s are the season stats', as its rank's). */
    ranks: readonly RankSummary[];
    fga: number;
    fg3a: number;
    /** Absent when the panel's flag is off or its read failed. */
    zones?: SideView | null;
    playTypes?: readonly TeamPlayTypes[] | null;
    impact?: ImpactPanel | null;
}

export function reportCard({ ranks, fga, fg3a, zones, playTypes, impact }: ReportCardReads): ReportCard | null {
    const offense: ReportSkill[] = [];
    const defense: ReportSkill[] = [];
    const ungraded: string[] = [];

    // the first rating with a shipped percentile, each end on its own; the panel lists the strongest first
    for (const [key, label, list] of [['off', 'Offensive impact', offense], ['def', 'Defensive impact', defense]] as const) {
        const m = impact?.measures.find((x) => x[key]?.pct != null);
        if (m) list.push(skill(`impact-${key}`, label, `${m.label}, ${key === 'off' ? 'offense' : 'defense'}`, m[key]!.pct!, null, null));
        else if (impact?.measures.some((x) => x[key]?.value != null)) ungraded.push(label);
    }

    const ranked = (key: string, label: string, metric: RankSummary['metric'], hover: string, sample: number, unit: 'FGA' | '3PA') => {
        const r = ranks.find((x) => x.metric === metric);
        const pct = r?.me ? rankPercentile(r.me.rank, r.of) : null;
        if (pct !== null) offense.push(skill(key, label, hover, pct, sample, unit));
        else if (sample > 0) ungraded.push(label);
    };
    ranked('efficiency', 'Shooting efficiency', 'efgPct', 'eFG%', fga, 'FGA');
    for (const [key, label, hover] of [['rim', 'Rim finishing', 'FG% at the rim'], ['mid', 'Mid-range shooting', 'FG% on twos away from the rim']] as const) {
        const z = zones?.side.zones.find((x) => x.key === key);
        if (z?.fgPct.pct != null) offense.push(skill(key, label, hover, z.fgPct.pct, z.fga, 'FGA'));
        else if (z && z.fga > 0) ungraded.push(label);
    }
    ranked('three', '3-point shooting', 'fg3Pct', '3P%', fg3a, '3PA');

    const team = playTypes?.[0];
    const lines = (list: ReportSkill[], end: string, rows: readonly PlayTypeLine[], hover: string) => {
        for (const l of rows) {
            if (l.poss === null || l.poss < MIN_PLAY_TYPE_POSS || l.key === 'Misc') continue;
            if (l.pct === null) { ungraded.push(`${l.label} (${end === 'off' ? 'offense' : 'defense'})`); continue; }
            list.push(skill(`${end}-${l.key}`, l.label, hover, l.pct * 100, l.poss, 'poss'));
        }
    };
    if (team) {
        lines(offense, 'off', team.offense, 'Points per possession on this play type');
        lines(defense, 'def', team.defense, 'Points per possession allowed on this play type');
    }
    if (!offense.length && !defense.length) return null;
    return { offense, defense, ungraded, playTypeTeam: playTypes && playTypes.length > 1 ? (team?.team ?? null) : null, playTypes: team !== undefined };
}
