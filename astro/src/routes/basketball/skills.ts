/** Page-side step of /nba/players/skills ('bball-skills', ACC-2026-0511): ?season=&view=players|badges|teams&team=&sort=, over one season's tracking and hustle tables. */
import type { AstroGlobal } from 'astro';
import { listedSeasons } from '../../basketball/config';
import { retrieveSkillTables } from '../../resources/skills';
import { isFeatureEnabled } from '../../utils/features';
import { badgePoints, SKILLS, skillScores, skillTeams, type SkillPlayer, type SkillTeam } from '../../utils/skills';
import { seasonCache, setCache, uncacheable } from './cache';

/** The hustle table's first full regular season: 2015-16's was two games. */
export const SKILLS_FIRST_SEASON = 2017;
export const SKILL_VIEWS = ['players', 'badges', 'teams'] as const;
export type SkillView = (typeof SKILL_VIEWS)[number];
/** The most players the board lists; a team's whole list is always shown. */
export const SKILL_ROWS = 100;

export interface SkillParams { seasons: number[]; season: number; view: SkillView; sort: string; team: string | null; teams: { id: string; name: string }[]; regulars: number; players: SkillPlayer[]; grades: SkillTeam[] }
export type SkillPrep = { notFound: true } | { unavailable: true } | SkillParams;

export async function prepareSkills(Astro: AstroGlobal): Promise<SkillPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-skills', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const q = Astro.url.searchParams, seasons = listedSeasons('nba').filter((s) => s >= SKILLS_FIRST_SEASON), asked = Number(q.get('season')), season = seasons.includes(asked) ? asked : seasons.at(-1)!;
    const view = SKILL_VIEWS.find((v) => v === q.get('view')) ?? 'players', sort = SKILLS.find((s) => s.key === q.get('sort'))?.key ?? 'badges';
    try {
        const all = skillScores(await retrieveSkillTables(season));
        const teams = [...new Map(all.map((p) => [p.teamId, { id: p.teamId, name: p.team }])).values()].sort((a, b) => a.name.localeCompare(b.name)), team = teams.find((t) => t.id === q.get('team'))?.id ?? null;
        const value = (p: SkillPlayer) => (sort === 'badges' ? badgePoints(p) : p.z[sort]);
        const players = all.filter((p) => !team || p.teamId === team).sort((a, b) => value(b) - value(a) || b.minutes - a.minutes);
        const grades = skillTeams(all).sort((a, b) => (sort === 'badges' ? b.points - a.points : a.rank[sort] - b.rank[sort]) || a.team.localeCompare(b.team));
        if (all.length) setCache(Astro, seasonCache('nba'));
        else uncacheable(Astro);
        return { seasons, season, view, sort, team, teams, regulars: all.length, players: view === 'players' && !team ? players.slice(0, SKILL_ROWS) : players, grades };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} skills: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
