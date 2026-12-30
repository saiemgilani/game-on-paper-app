/**
 * Game on Paper Pro, the football transfer fit report ('pro-football-fit', ACC-2026-0482): the shapes of gop-pro's
 * `pro/<season>/fit/` files. One file a player, made on request, plus an index of who has one. `season` is the season the
 * player would play next. How often past lists were right is private: the files leave it out and the page must not claim it.
 */
export interface FitIndexPlayer { espn_id: number; name: string; position: string | null; group: string; team_id: number; team: string }
export interface FitIndex { season: number; rendered: string; players: FitIndexPlayer[] }

export interface FitSchool {
    rank: number; team_id: number; team: string; conference: string | null
    /** null when the stated chances failed their test */
    chance: number | null
    /** points a game against an average FBS team; null for a school new to FBS */
    rating: number | null
    home_miles: number | null
    /** transfers a year at the player's position group, over three years */
    taken_group: number
    /** up to three, printed as they are */
    reasons: string[]
    /** expected next season there, with the range that held 80%: all three or none */
    plays?: number; plays_lo?: number; plays_hi?: number
}
export interface FitReport {
    season: number; rendered: string; data: string
    player: FitIndexPlayer & { level: string; home: string | null; plays: number | null; share: number | null; unit: string | null }
    schools: FitSchool[]
    top10_chance: number | null
    limits: string[]
}

const text = (v: unknown): v is string => typeof v === 'string' && v !== '';
const num = (v: unknown): v is number => Number.isFinite(v);
const numOrNull = (v: unknown) => v === null || num(v);
const textOrNull = (v: unknown) => v === null || text(v);
const texts = (v: unknown) => Array.isArray(v) && v.every(text);
const isPlayer = (p: FitIndexPlayer | null | undefined) => !!p && num(p.espn_id) && num(p.team_id) && text(p.name) && text(p.team) && text(p.group) && textOrNull(p.position);

/** Every field the pages print, null only where the type says so. A file that fails counts as not there. */
export const isFitIndex = (raw: unknown): raw is FitIndex => {
    const file = raw as FitIndex | null;
    return num(file?.season) && text(file.rendered) && Array.isArray(file.players) && file.players.every(isPlayer);
};
export const isFitReport = (raw: unknown): raw is FitReport => {
    const file = raw as FitReport | null;
    if (!file || !num(file.season) || !text(file.rendered) || !text(file.data) || !numOrNull(file.top10_chance) || !texts(file.limits)) return false;
    const p = file.player;
    if (!isPlayer(p) || !text(p.level) || !textOrNull(p.home) || !numOrNull(p.plays) || !numOrNull(p.share) || !textOrNull(p.unit)) return false;
    return Array.isArray(file.schools) && file.schools.length > 0 && file.schools.every((s) => !!s && num(s.rank) && num(s.team_id) && text(s.team)
        && textOrNull(s.conference) && numOrNull(s.chance) && numOrNull(s.rating) && numOrNull(s.home_miles) && num(s.taken_group) && texts(s.reasons)
        && (s.plays === undefined || (text(p.unit) && num(s.plays) && num(s.plays_lo) && num(s.plays_hi))));
};

/** /pro/fit and one player's report under it, behind their own flag inside 'pro'. */
export const isProFitPath = (path: string): boolean => /^\/pro\/fit(\/|$)/.test(path);

/** The players with a report whose name or school holds `q`, or everyone for an empty one, in the file's name order. */
export function searchFit(index: FitIndex, q: string): FitIndexPlayer[] {
    const needle = q.trim().toLowerCase();
    return index.players.filter((p) => `${p.name} ${p.team}`.toLowerCase().includes(needle));
}
