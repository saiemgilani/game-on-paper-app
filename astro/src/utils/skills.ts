/**
 * NBA skill scores ('bball-skills', ACC-2026-0511, badges 0533, team grades 0535). Ten skills, each the average of two or three measures from the
 * league's tracking and hustle tables. A measure is a count over chances, first pulled toward the season's average by `k` chances' worth of average play,
 * then put in standard deviations among the season's regulars; a skill is the plain average of its measures.
 *
 * `k` is fitted, one a measure: the value that best predicted the same player's next season over 2013-14 to 2023-24. On 2024-25 and 2025-26, which it had
 * not seen, every pulled measure beat the league average, and all but three beat or tied the raw number (record: skills/RESULT.md, project files).
 */
export type SkillTable = 'player_stats_base' | 'player_tracking_catchshoot' | 'player_tracking_pullupshot' | 'player_tracking_drives' | 'player_tracking_passing' | 'player_tracking_possessions' | 'player_tracking_defense' | 'player_tracking_rebounding' | 'hustle_player';
export type SkillRow = Record<string, number | string | null> & { player_id: number | string };
export type SkillTables = Record<SkillTable, SkillRow[]>;

interface Measure { label: string; table: SkillTable; top: string; /** taken off `top` */ less?: string; over: string; overLess?: string; /** the chances' own table, when another */ overTable?: SkillTable; k: number; lowBetter?: boolean }
export interface Skill { key: string; label: string; short: string; measures: Measure[] }

export const SKILLS: readonly Skill[] = [
    { key: 'spot', label: 'Spot-up shooting', short: 'Spot-up', measures: [
        { label: 'catch-and-shoot 3P%', table: 'player_tracking_catchshoot', top: 'catch_shoot_fg3_m', over: 'catch_shoot_fg3_a', k: 354 },
        { label: 'catch-and-shoot threes a minute', table: 'player_tracking_catchshoot', top: 'catch_shoot_fg3_a', over: 'min', k: 185 },
        { label: 'free-throw percentage', table: 'player_stats_base', top: 'ftm', over: 'fta', k: 57 }] },
    { key: 'pullup', label: 'Pull-up shooting', short: 'Pull-up', measures: [
        { label: 'pull-up 3P%', table: 'player_tracking_pullupshot', top: 'pull_up_fg3_m', over: 'pull_up_fg3_a', k: 295 },
        { label: 'pull-up 2P%', table: 'player_tracking_pullupshot', top: 'pull_up_fgm', less: 'pull_up_fg3_m', over: 'pull_up_fga', overLess: 'pull_up_fg3_a', k: 208 },
        { label: 'pull-up shots a minute', table: 'player_tracking_pullupshot', top: 'pull_up_fga', over: 'min', k: 92 }] },
    { key: 'drive', label: 'Driving', short: 'Driving', measures: [
        { label: 'drives a minute', table: 'player_tracking_drives', top: 'drives', over: 'min', k: 92 },
        { label: 'points a drive', table: 'player_tracking_drives', top: 'drive_pts', over: 'drives', k: 56 },
        { label: 'fouls drawn a drive', table: 'player_tracking_drives', top: 'drive_pf', over: 'drives', k: 97 }] },
    { key: 'pass', label: 'Playmaking', short: 'Playmaking', measures: [
        { label: 'potential assists a pass', table: 'player_tracking_passing', top: 'potential_ast', over: 'passes_made', k: 212 },
        { label: 'points created by assists a minute', table: 'player_tracking_passing', top: 'ast_pts_created', over: 'min', k: 184 },
        { label: 'points a potential assist', table: 'player_tracking_passing', top: 'ast_pts_created', over: 'potential_ast', k: 610 }] },
    { key: 'security', label: 'Ball security', short: 'Security', measures: [
        { label: 'turnovers a touch', table: 'player_stats_base', top: 'tov', over: 'touches', overTable: 'player_tracking_possessions', k: 1067, lowBetter: true },
        { label: 'turnovers a drive', table: 'player_tracking_drives', top: 'drive_tov', over: 'drives', k: 556, lowBetter: true }] },
    { key: 'rim', label: 'Rim protection', short: 'Rim', measures: [
        { label: 'opponents\' percentage at the rim', table: 'player_tracking_defense', top: 'def_rim_fgm', over: 'def_rim_fga', k: 86, lowBetter: true },
        { label: 'rim shots defended a minute', table: 'player_tracking_defense', top: 'def_rim_fga', over: 'min', k: 92 },
        { label: 'blocks a minute', table: 'player_tracking_defense', top: 'blk', over: 'min', k: 184 }] },
    { key: 'disrupt', label: 'Disruption', short: 'Disruption', measures: [
        { label: 'steals a minute', table: 'player_tracking_defense', top: 'stl', over: 'min', k: 369 },
        { label: 'deflections a minute', table: 'hustle_player', top: 'deflections', over: 'min', k: 358 },
        { label: 'charges drawn a minute', table: 'hustle_player', top: 'charges_drawn', over: 'min', k: 626 }] },
    { key: 'oreb', label: 'Offensive rebounding', short: 'Off. reb.', measures: [
        { label: 'offensive rebound chances a minute', table: 'player_tracking_rebounding', top: 'oreb_chances', over: 'min', k: 90 },
        { label: 'offensive rebounds a chance', table: 'player_tracking_rebounding', top: 'oreb', over: 'oreb_chances', k: 66 }] },
    { key: 'dreb', label: 'Defensive rebounding', short: 'Def. reb.', measures: [
        { label: 'defensive rebound chances a minute', table: 'player_tracking_rebounding', top: 'dreb_chances', over: 'min', k: 90 },
        { label: 'defensive rebounds a chance', table: 'player_tracking_rebounding', top: 'dreb', over: 'dreb_chances', k: 202 }] },
    { key: 'hustle', label: 'Hustle', short: 'Hustle', measures: [
        { label: 'screen assists a minute', table: 'hustle_player', top: 'screen_assists', over: 'min', k: 90 },
        { label: 'box outs a minute', table: 'hustle_player', top: 'box_outs', over: 'min', k: 626 },
        { label: 'loose balls recovered a minute', table: 'hustle_player', top: 'loose_balls_recovered', over: 'min', k: 1342 }] },
];
/** Every table and the columns the skills read of it. */
export const SKILL_COLUMNS: Record<SkillTable, string[]> = (() => {
    const out = {} as Record<SkillTable, Set<string>>;
    const need = (t: SkillTable, ...cols: (string | undefined)[]) => { out[t] ??= new Set(['player_id', 'min']); for (const c of cols) if (c) out[t].add(c); };
    for (const m of SKILLS.flatMap((s) => s.measures)) { need(m.table, m.top, m.less); need(m.overTable ?? m.table, m.over, m.overLess); }
    need('player_stats_base', 'player_name', 'team_abbreviation', 'team_id');
    return Object.fromEntries(Object.entries(out).map(([t, c]) => [t, [...c]])) as Record<SkillTable, string[]>;
})();

export interface SkillPlayer { id: string; name: string; team: string; teamId: string; minutes: number; /** by skill: standard deviations from the regulars' average */ z: Record<string, number>; /** 0 to 100 among the regulars */ pct: Record<string, number> }
/** A regular has played a fifth of the season's most minutes, whatever the date. */
export const REGULAR = 0.2;
/** The tables leave a count blank when it is none (a center's catch-and-shoot threes), so a blank on a player's own row is zero. */
const num = (v: unknown) => (v === null || v === undefined || v === '' ? 0 : Number(v));

/** Every regular's skills. A player missing from a table (never drove, never tracked) gets the season's average for its measures. */
export function skillScores(tables: SkillTables): SkillPlayer[] {
    const by = Object.fromEntries(Object.entries(tables).map(([t, rows]) => [t, new Map(rows.map((r) => [String(r.player_id), r]))])) as Record<SkillTable, Map<string, SkillRow>>;
    const top = Math.max(0, ...tables.player_stats_base.map((r) => num(r.min)));
    const people = tables.player_stats_base.filter((r) => top > 0 && num(r.min) >= REGULAR * top).map((r): SkillPlayer => ({ id: String(r.player_id), name: String(r.player_name ?? ''), team: String(r.team_abbreviation ?? ''), teamId: String(r.team_id ?? ''), minutes: num(r.min), z: {}, pct: {} }));
    if (!people.length) return [];
    const weight = people.reduce((n, p) => n + p.minutes, 0);
    for (const skill of SKILLS) {
        const parts = skill.measures.map((m) => {
            const rate = new Map<string, [number, number]>();
            for (const [id, r] of by[m.table]) {
                const o = m.overTable ? by[m.overTable].get(id) : r, x = num(r[m.top]) - (m.less ? num(r[m.less]) : 0), n = o ? num(o[m.over]) - (m.overLess ? num(o[m.overLess]) : 0) : NaN;
                if (Number.isFinite(x) && n > 0) rate.set(id, [x, n]);
            }
            const all = [...rate.values()], mean = all.reduce((s, [x]) => s + x, 0) / all.reduce((s, [, n]) => s + n, 0);
            const pulled = people.map((p) => { const [x, n] = rate.get(p.id) ?? [0, 0]; return (x + m.k * mean) / (n + m.k); });
            const avg = pulled.reduce((s, v, i) => s + v * people[i].minutes, 0) / weight, sd = Math.sqrt(pulled.reduce((s, v, i) => s + (v - avg) ** 2 * people[i].minutes, 0) / weight);
            // a measure nobody differs on yet (or a table with no rows) says nothing
            return pulled.map((v) => (sd > 0 ? ((m.lowBetter ? -1 : 1) * (v - avg)) / sd : 0));
        });
        people.forEach((p, i) => { p.z[skill.key] = parts.reduce((s, z) => s + z[i], 0) / parts.length; });
        const sorted = people.map((p) => p.z[skill.key]).sort((a, b) => a - b);
        for (const p of people) p.pct[skill.key] = people.length > 1 ? (100 * sorted.filter((v) => v < p.z[skill.key]).length) / (people.length - 1) : 50;
    }
    return people;
}

export const BADGES = [{ key: 'gold', label: 'Gold', from: 97, points: 3 }, { key: 'silver', label: 'Silver', from: 90, points: 2 }, { key: 'bronze', label: 'Bronze', from: 80, points: 1 }] as const;
export type Badge = (typeof BADGES)[number];
export const badgeOf = (pct: number): Badge | null => BADGES.find((b) => pct >= b.from) ?? null;
export const badgePoints = (p: SkillPlayer): number => SKILLS.reduce((n, s) => n + (badgeOf(p.pct[s.key])?.points ?? 0), 0);

export interface SkillTeam { teamId: string; team: string; players: number; z: Record<string, number>; rank: Record<string, number>; points: number }
/** A team's grade is its regulars' average, by minutes. A traded player counts for the team the season table has the player on, the last one. */
export function skillTeams(players: readonly SkillPlayer[]): SkillTeam[] {
    const teams = [...new Set(players.map((p) => p.teamId))].map((teamId): SkillTeam => {
        const own = players.filter((p) => p.teamId === teamId), w = own.reduce((n, p) => n + p.minutes, 0);
        return { teamId, team: own[0].team, players: own.length, z: Object.fromEntries(SKILLS.map((s) => [s.key, own.reduce((n, p) => n + p.z[s.key] * p.minutes, 0) / w])), rank: {}, points: own.reduce((n, p) => n + badgePoints(p), 0) };
    });
    for (const s of SKILLS) for (const t of teams) t.rank[s.key] = 1 + teams.filter((o) => o.z[s.key] > t.z[s.key]).length;
    return teams;
}

/**
 * What a season's skills are worth ('bball-skill-impact', ACC-2026-0532): points per 100 possessions of plain RAPM for each standard deviation of a skill,
 * from a ridge regression on the regulars of 2017-18 to 2022-23. On 2023-24 to 2025-26 it left 0.71 to 0.77 of the squared error of calling everyone
 * average, and the next season's RAPM was guessed better from this season's and the expected one together than from RAPM alone (record:
 * skills-impact/RESULT.md, project files). A refit needs seasons after 2025-26: those are used up.
 */
export const SKILL_WORTH: Readonly<Record<string, number>> = { spot: 0.8565, pullup: 0.4122, drive: 0.3732, pass: 0.7859, security: 0.1941, rim: 0.4305, disrupt: 0.4346, oreb: 0.2808, dreb: 0.2381, hustle: 0.3318 };
/** Box-outs, one of the hustle measures, were first counted in 2017-18. */
export const SKILL_IMPACT_FIRST_SEASON = 2018;
export interface RapmRow { player_id: number | string; rapm: number | null; off_poss: number | null; def_poss: number | null }
export interface SkillImpact { player: SkillPlayer; expected: number; rapm: number; gap: number }
export const SKILL_IMPACT_SORTS = ['expected', 'rapm', 'gap'] as const;
export type SkillImpactSort = (typeof SKILL_IMPACT_SORTS)[number];

/** Every regular with a RAPM. An average skill set is worth the regulars' average RAPM, by possessions. */
export function skillImpacts(players: readonly SkillPlayer[], rapm: readonly RapmRow[]): SkillImpact[] {
    const by = new Map(rapm.filter((r) => r.rapm !== null).map((r) => [String(r.player_id), { rapm: r.rapm!, poss: (r.off_poss ?? 0) + (r.def_poss ?? 0) }]));
    const rated = players.flatMap((player) => { const r = by.get(player.id); return r ? [{ player, ...r }] : []; }), poss = rated.reduce((n, r) => n + r.poss, 0);
    if (!(poss > 0)) return [];
    const mean = rated.reduce((n, r) => n + r.rapm * r.poss, 0) / poss;
    return rated.map(({ player, rapm: own }) => {
        const expected = mean + SKILLS.reduce((n, s) => n + SKILL_WORTH[s.key] * player.z[s.key], 0);
        return { player, expected, rapm: own, gap: own - expected };
    });
}
