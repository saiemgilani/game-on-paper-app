/**
 * Head coaches against their rosters' talent (/talent?view=coach, 'cfb-talent-results'): each season's distance from that season's line
 * (utils/talentResults.ts), averaged over a head coach's seasons, with the players drafted the spring after each of them. Pure;
 * routes/coachTalent.ts reads.
 */
import { DRAFT_FIRST_YEAR, type DraftPick } from './draftPipeline';
import { talentResults, type ResultTeamRow, type TalentTeamRow } from './talentResults';

/** Fewer seasons than this and an average says little about the coach. */
export const COACH_MIN_SEASONS = 3;

export type CoachTalentRow = TalentTeamRow & { season: number | string };
export type CoachResultRow = ResultTeamRow & { season: number | string };
export interface CoachSeasonRow { season: number | string; pos_team_id: number | string; coach: string | null }
export interface CoachStop { id: number; name: string; from: number; to: number; seasons: number }
export interface CoachTalent {
    coach: string; seasons: number; current: boolean;
    /** newest first */
    stops: CoachStop[];
    /** average distance from the season's line, seasons above it, and average rank in talent and in results */
    over: number; above: number; talentRank: number; netRank: number;
    /** players drafted the spring after a season he coached them; null when none of his seasons has a draft after it yet, or before the draft list starts */
    picks: number | null; pickSeasons: number;
}

/** Coaches with enough seasons, the furthest above the line first. `newestDraft` is the last draft held; null leaves every pick count null. */
export function coachTalent(talent: readonly CoachTalentRow[], results: readonly CoachResultRow[], coaches: readonly CoachSeasonRow[], draft: { picks: readonly DraftPick[]; newest: number } | null): CoachTalent[] {
    const bySeason = <T extends { season: number | string }>(rows: readonly T[]) => {
        const out = new Map<number, T[]>();
        for (const r of rows) { const s = Number(r.season), own = out.get(s); if (own) own.push(r); else out.set(s, [r]); }
        return out;
    };
    const t = bySeason(talent), r = bySeason(results), drafted = new Map<string, number>();
    for (const p of draft?.picks ?? []) if (p.school?.id != null) { const k = `${p.year - 1}|${p.school.id}`; drafted.set(k, (drafted.get(k) ?? 0) + 1); }
    interface Season { season: number; id: number; name: string; over: number; talentRank: number; netRank: number; picks: number | null }
    const by = new Map<string, Season[]>();
    let last = 0;
    for (const [season, rows] of bySeason(coaches)) {
        const board = talentResults(t.get(season) ?? [], r.get(season) ?? []);
        if (!board) continue;
        last = Math.max(last, season);
        const teams = new Map(board.teams.map((x) => [x.id, x]));
        for (const c of rows) {
            const team = teams.get(Number(c.pos_team_id));
            if (!c.coach || !team) continue;
            const held = draft !== null && season + 1 >= DRAFT_FIRST_YEAR && season + 1 <= draft.newest;
            const own = by.get(c.coach) ?? [];
            own.push({ season, id: team.id, name: team.name, over: team.over, talentRank: team.talentRank, netRank: team.netRank, picks: held ? drafted.get(`${season}|${team.id}`) ?? 0 : null });
            by.set(c.coach, own);
        }
    }
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    return [...by].flatMap(([coach, seasons]): CoachTalent[] => {
        if (seasons.length < COACH_MIN_SEASONS) return [];
        seasons.sort((a, b) => b.season - a.season);
        const stops: CoachStop[] = [];
        for (const s of seasons) {
            const stop = stops[stops.length - 1];
            if (stop?.id === s.id) { stop.from = s.season; stop.seasons++; } else stops.push({ id: s.id, name: s.name, from: s.season, to: s.season, seasons: 1 });
        }
        const held = seasons.flatMap((s) => (s.picks === null ? [] : [s.picks]));
        return [{
            coach, seasons: seasons.length, current: seasons[0].season === last, stops, over: mean(seasons.map((s) => s.over)), above: seasons.filter((s) => s.over > 0).length,
            talentRank: mean(seasons.map((s) => s.talentRank)), netRank: mean(seasons.map((s) => s.netRank)), picks: held.length ? held.reduce((a, b) => a + b, 0) : null, pickSeasons: held.length,
        }];
    }).sort((a, b) => b.over - a.over || a.coach.localeCompare(b.coach));
}
