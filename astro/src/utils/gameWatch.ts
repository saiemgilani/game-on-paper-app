/**
 * Several live games on one page (/watch and /nfl/watch, 'football-game-watch', ACC-2026-0606): which of the scoreboard's games to show, from the
 * teams or the conference in the URL or the closest by ESPN's win chance, and a live game's last big play from our own win probability.
 */
import type { ESPNScheduleEvent } from '../resources/espn';
import type { ProcessedPlay } from '../resources/python';
import { followConferences } from './followGroups';
import { cleanTextForTeam } from './misc';

export const MAX_GAMES = 6;

export interface WatchOption { id: string; name: string }
export interface WatchConference extends WatchOption { teams: string[] }
export interface WatchPick { teams: WatchOption[]; conference: WatchConference | null }

const comp = (g: ESPNScheduleEvent) => g.competitions[0];
export const isLive = (g: ESPNScheduleEvent) => comp(g).status.type.state === 'in';
const isTeam = (id: string) => /^\d+$/.test(id) && Number(id) > 0;

/** The board's teams, by the name the site gives them: the school, or the NFL's nickname. */
export function watchTeams(games: readonly ESPNScheduleEvent[], league: 'cfb' | 'nfl'): WatchOption[] {
    const teams = new Map<string, string>();
    for (const c of games.flatMap((g) => comp(g).competitors)) {
        const name = (league === 'nfl' ? c.team.shortDisplayName : c.team.location) ?? c.team.displayName;
        if (isTeam(String(c.id)) && name && c.team.abbreviation !== 'TBD') teams.set(String(c.id), cleanTextForTeam(name, c.id));
    }
    return [...teams].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** ESPN's NFL scoreboard names no conference. These are the AFC's ESPN team ids; every other team is in the NFC. */
const AFC = new Set(['2', '15', '17', '20', '33', '4', '5', '23', '34', '11', '30', '10', '7', '12', '13', '24']);

/** The conferences with a team on the board. */
export function watchConferences(games: readonly ESPNScheduleEvent[], league: 'cfb' | 'nfl', season: number | string): WatchConference[] {
    if (league === 'cfb') return followConferences(games, season).filter((c) => c.teams.length > 0);
    const ids = watchTeams(games, league).map((t) => t.id);
    return [{ id: 'afc', name: 'AFC', teams: ids.filter((id) => AFC.has(id)) }, { id: 'nfc', name: 'NFC', teams: ids.filter((id) => !AFC.has(id)) }].filter((c) => c.teams.length > 0);
}

/** What the URL asks for, from what the board has: up to six ?team= in the order given, else one ?conference=. */
export function parseWatchPick(params: URLSearchParams, teams: readonly WatchOption[], conferences: readonly WatchConference[]): WatchPick {
    const picked = [...new Set(params.getAll('team'))].map((id) => teams.find((t) => t.id === id)).filter((t): t is WatchOption => t !== undefined).slice(0, MAX_GAMES);
    return { teams: picked, conference: picked.length ? null : conferences.find((c) => c.id === params.get('conference')) ?? null };
}

/** ESPN's chance that the home team wins, 0 to 1, or null when it gives none. */
export function homeChance(g: ESPNScheduleEvent): number | null {
    const p = comp(g).situation?.lastPlay?.probability?.homeWinPercentage;
    return typeof p === 'number' && p >= 0 && p <= 1 ? p : null;
}

/** Live games first, the closest before the rest; then the next kickoffs; then finals, the latest first; a game called off comes last. */
function order(a: ESPNScheduleEvent, b: ESPNScheduleEvent): number {
    const rank = (g: ESPNScheduleEvent) => {
        const { state, completed } = comp(g).status.type;
        return state === 'in' ? 0 : state === 'pre' ? 1 : completed ? 2 : 3;
    };
    const byRank = rank(a) - rank(b);
    if (byRank) return byRank;
    // a live game ESPN gives no chance for sorts after every one it does
    const gap = (g: ESPNScheduleEvent) => { const p = homeChance(g); return p === null ? 1 : Math.abs(p - 0.5); };
    const byDate = Date.parse(a.date) - Date.parse(b.date);
    return rank(a) === 0 ? gap(a) - gap(b) || byDate : rank(a) === 1 ? byDate : -byDate;
}

export function watchGames(games: readonly ESPNScheduleEvent[], pick: WatchPick): ESPNScheduleEvent[] {
    const has = (g: ESPNScheduleEvent, ids: readonly string[]) => comp(g).competitors.some((c) => ids.includes(String(c.id)));
    const sorted = [...games].sort(order);
    // a chosen team's best game, in the order chosen; two chosen teams that meet share one
    const chosen = pick.teams.length ? [...new Set(pick.teams.flatMap((t) => sorted.find((g) => has(g, [t.id])) ?? []))]
        : pick.conference ? sorted.filter((g) => has(g, pick.conference!.teams)) : sorted;
    return chosen.slice(0, MAX_GAMES);
}

/** The smallest move in a team's win chance that counts as a big play. */
export const BIG_PLAY = 0.1;
/** ESPN's rows that are no play. */
const NO_PLAY = /timeout|two-minute warning|^end\b|coin toss/i;

export interface BigPlay { text: string; period: number; clock: string | null; /** the team it helped */ team: string; /** 0 to 1 */ swing: number }

/** The latest play that moved a team's win chance by ten points or more, by our model, whichever team had the ball. */
export function lastBigPlay(plays: readonly ProcessedPlay[], homeId: string, awayId: string): BigPlay | null {
    for (let i = plays.length - 1; i >= 0; i--) {
        const p = plays[i];
        const added = Number(p.winProbability?.added), offense = String(p.pos_team), text = p.text?.trim();
        if (!text || !(Math.abs(added) >= BIG_PLAY) || NO_PLAY.test(p.type?.text ?? '') || NO_PLAY.test(text.slice(0, 20))) continue;
        if (offense !== homeId && offense !== awayId) continue;
        const team = added > 0 ? offense : offense === homeId ? awayId : homeId;
        return { text, period: Number(p.period), clock: p.clock?.displayValue ?? null, team, swing: Math.abs(added) };
    }
    return null;
}
