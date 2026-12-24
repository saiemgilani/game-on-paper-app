/** NBA and WNBA coaching staffs ('bball-coach-staff', ACC-2026-0540): the leagues' own staff lists (sdv-db `coaches`), by team for a season and by person over the years. */
export interface CoachRow { team_id: number | string; season: number | string; coach_id: number | string; coach_name: string | null; coach_type: string | null; sub_sort_sequence?: number | null }
export interface Coach { id: string; name: string; role: string }
export interface Staff { teamId: number; head: Coach[]; assistants: Coach[] }
export interface Job { season: number; teamId: number; role: string }

/** Trainers, strength coaches and scouts share the list; a title with "Assistant Coach" in it is a coach whatever follows. */
export const isHead = (role: string) => /^(interim )?head coach$/i.test(role);
export const isCoach = (role: string) => isHead(role) || /(assistant|associate head|assistant head) coach/i.test(role);
const coachOf = (r: CoachRow): Coach => ({ id: String(r.coach_id), name: r.coach_name?.trim() || `Coach ${r.coach_id}`, role: r.coach_type?.trim() ?? '' });

/** A season's staffs in the league's own order (its sort number, then the id). */
export function staffs(rows: readonly CoachRow[]): Staff[] {
    const out = new Map<number, Staff>();
    for (const r of [...rows].sort((a, b) => (a.sub_sort_sequence ?? 99) - (b.sub_sort_sequence ?? 99) || Number(a.coach_id) - Number(b.coach_id))) {
        const c = coachOf(r), id = Number(r.team_id);
        if (!isCoach(c.role)) continue;
        const s = out.get(id) ?? { teamId: id, head: [], assistants: [] };
        (isHead(c.role) ? s.head : s.assistants).push(c);
        out.set(id, s);
    }
    return [...out.values()];
}

/** One person's coaching jobs, newest first. */
export const jobsOf = (rows: readonly CoachRow[]): Job[] => rows.map((r) => ({ season: Number(r.season), teamId: Number(r.team_id), role: coachOf(r).role })).filter((j) => isCoach(j.role)).sort((a, b) => b.season - a.season || a.teamId - b.teamId);
/** The plain title is the column's heading, so only a different one is worth a word beside the name. */
export const extraTitle = (c: Coach): string | null => (/^(head|assistant) coach$/i.test(c.role) ? null : c.role);
