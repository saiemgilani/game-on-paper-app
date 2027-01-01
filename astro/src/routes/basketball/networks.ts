/** Page-side step of /<league>/teams/networks ('bball-networks'): ?team=&season=&games=, one team-season's assisted baskets and blocks. */
import type { AstroGlobal } from 'astro';
import { teamsThen } from '../../basketball/seasonTeams';
import type { Team } from '../../nba/data/teams';
import { retrieveLinks, retrievePlayerPages } from '../../resources/passingNetwork';
import { isFeatureEnabled } from '../../utils/features';
import { PRO_LEAGUES, type BasketballLeague } from '../../utils/league';
import { inGames, NETWORK_GAMES, passingNetwork, type Network, type NetworkGames } from '../../utils/passingNetwork';
import { playerCache, setCache, uncacheable } from './cache';
import { resolveBasketballSeason } from './season';
import { espnIdOf } from './team';

export interface NetworksParams {
    league: BasketballLeague; seasons: number[]; season: number; current: number; teams: Team[]; team: Team | null;
    games: NetworkGames; /** the sets with games in them; a college season is one set */ sets: NetworkGames[];
    network: Network | null; /** false when the blocks by the team could not be read */ made: boolean; /** ESPN athlete id -> page id; empty when that read failed */ pages: Map<string, string>;
}
export type NetworksPrep = { notFound: true } | { unavailable: true } | NetworksParams;

export async function prepareNetworks(Astro: AstroGlobal, league: BasketballLeague): Promise<NetworksPrep> {
    Astro.locals.league = league;
    if (!isFeatureEnabled('bball-networks', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    const { season, seasons, current } = resolveBasketballSeason(Astro, league);
    const q = Astro.url.searchParams, pro = PRO_LEAGUES.includes(league), teams = teamsThen(league, season);
    const team = teams.find((t) => String(t.team_id) === q.get('team')) ?? null;
    const base = { league, seasons, season, current, teams, team, games: 'all' as NetworkGames, sets: [] as NetworkGames[], made: true, pages: new Map<string, string>() };
    setCache(Astro, playerCache(league));
    if (!team) return { ...base, network: null };
    try {
        const espnId = espnIdOf(league, season, team.team_id);
        const pagesP = retrievePlayerPages(league, season).catch((e) => (console.error(`ERROR while loading the ${league} ${season} player pages: ${e}`), null));
        const { assists, blocks, made } = await retrieveLinks(league, season, espnId);
        const pages = await pagesP;
        const sets = pro ? NETWORK_GAMES.filter((g) => inGames([...assists, ...blocks], g).length > 0) : ['all' as const];
        const games = sets.find((g) => g === q.get('games')) ?? sets[0] ?? 'all';
        const network = passingNetwork(inGames(assists, games), inGames(blocks, games), espnId);
        if (!pages || !made || !network.assists) uncacheable(Astro);
        return { ...base, games, sets: sets.length === 2 ? [sets[0]] : sets, network, made, pages: pages ?? base.pages };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${season} networks of team ${team.team_id}: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
