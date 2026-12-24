/**
 * 'cfb-follow-conferences' (ACC-2026-0509): the server half of following conferences and rivalries on the college scoreboard. What the page
 * offers and which games belong to it come from the page's own games (ESPN's conferenceId) and the season's conference list, with no new
 * read. The browser half is utils/followGroups.client.ts.
 */
import { groupsForSeason } from '../resources/schedule';
import rivalryData from '../static/cfb-rivalries.json';

export interface FollowConference { id: string; name: string; /** the page's teams in it */ teams: string[] }
export interface FollowRivalry { key: string; name: string }

/** One key for a pair of teams, whichever is at home. */
export const rivalryKey = (a: string | number, b: string | number) => [Number(a), Number(b)].sort((x, y) => x - y).join('-');

interface PageGame { competitions: readonly { competitors: readonly { id: string | number; team?: { conferenceId?: string | number | null; abbreviation?: string } | null }[] }[] }

/** ESPN's list runs all of the FBS, the top 25, the FBS conferences, then the FCS (81) and its own. */
const ALL_FBS = 80, TOP_25 = -1, ALL_FCS = 81;

export function followConferences(games: readonly PageGame[], season: number | string): FollowConference[] {
    const groups: { id: number; name: string }[] = groupsForSeason(String(season));
    const end = groups.findIndex((g) => g.id === ALL_FCS);
    const members = new Map<string, Set<string>>();
    for (const c of games.flatMap((g) => g.competitions[0]?.competitors ?? [])) {
        const conference = c.team?.conferenceId;
        if (conference == null || !Number(c.id)) continue;
        const key = String(conference);
        members.set(key, (members.get(key) ?? new Set()).add(String(c.id)));
    }
    return (end < 0 ? groups : groups.slice(0, end))
        .filter((g) => g.id !== ALL_FBS && g.id !== TOP_25)
        .map((g) => ({ id: String(g.id), name: g.name, teams: [...(members.get(String(g.id)) ?? [])] }));
}

/** The named and trophy games among the page's games, by name; two with one name (there are three Battles for the Bell) say their teams. */
export function followRivalries(games: readonly PageGame[]): FollowRivalry[] {
    const here = new Map<string, string>();
    for (const g of games) {
        const [a, b] = g.competitions[0]?.competitors ?? [];
        if (a && b) here.set(rivalryKey(a.id, b.id), [b, a].map((c) => c.team?.abbreviation ?? '').join(' vs. '));
    }
    const found = rivalryData.rivalries.map((r) => ({ key: rivalryKey(r.a, r.b), name: r.name ?? r.trophy ?? '' })).filter((r) => r.name && here.has(r.key));
    return found.map((r) => (found.some((o) => o !== r && o.name === r.name) ? { ...r, name: `${r.name} (${here.get(r.key)})` } : r))
        .sort((a, b) => a.name.localeCompare(b.name));
}
