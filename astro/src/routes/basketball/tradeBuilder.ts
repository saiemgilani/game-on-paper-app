/**
 * Page-side step of /nba/teams/trade ('bball-trade-builder', ACC-2026-0426): ?team= and ?with= (two teams' abbreviations), ?send= (player ids
 * the first team gives) and ?get= (the ones it gets back), over the season's latest daily ratings and minutes (utils/tradeBuilder.ts). The
 * ratings are 'bball-current-impact' numbers, which Plus sells once 'gop-plus' launches: a viewer it is locked for gets the Plus card and no read.
 */
import type { AstroGlobal } from 'astro';
import { retrieveLatestImpact } from '../../resources/currentImpact';
import { retrieveMinutes } from '../../resources/teamTonight';
import { listedSeasons } from '../../basketball/config';
import { franchiseOf } from '../../nba/data/teams';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { MOST_MOVED, tradeBuilder, type TradeTeam } from '../../utils/tradeBuilder';
import { rosters, teamRating } from '../../utils/teamTonight';
import { playerCache, setCache, uncacheable } from './cache';

export interface TradeBuilderParams { season: number; asOf: string; /** every team that has a rating */ choices: number[]; teams: [TradeTeam, TradeTeam]; send: number[]; get: number[] }
export type TradeBuilderPrep = { notFound: true } | { locked: true } | { unavailable: true } | TradeBuilderParams;

const parseIds = (raw: string | null): number[] => [...new Set((raw ?? '').split(',').filter((s) => /^[1-9]\d{0,9}$/.test(s)).map(Number))].slice(0, MOST_MOVED);

export async function prepareTradeBuilder(Astro: AstroGlobal): Promise<TradeBuilderPrep> {
    Astro.locals.league = 'nba';
    if (!isFeatureEnabled('bball-trade-builder', Astro.locals) || !isFlagLive('bball-current-impact', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a made-up trade is a query, not a page: none is indexed
    Astro.response.headers.set('X-Robots-Tag', 'noindex');
    if (!isFeatureEnabled('bball-current-impact', Astro.locals)) return { locked: true };
    const season = listedSeasons('nba').at(-1)!;
    try {
        const [latest, minutes] = await Promise.all([retrieveLatestImpact('nba', season), retrieveMinutes(season)]);
        if (!latest) throw new Error('no ratings yet');
        const teams = rosters(latest.rows, minutes);
        // strongest first: the two best teams are the page before anyone picks
        const ranked = [...teams].flatMap(([id, players]) => { const r = teamRating(players); return r === null ? [] : [{ id, r }]; }).sort((a, b) => b.r - a.r || a.id - b.id).map((t) => t.id);
        const asked = (key: string) => { const id = franchiseOf(Astro.url.searchParams.get(key) ?? ''); return id && ranked.includes(id) ? id : undefined; };
        const second = asked('with');
        const first = asked('team') ?? ranked.find((id) => id !== second)!;
        const other = second !== undefined && second !== first ? second : ranked.find((id) => id !== first)!;
        const built = tradeBuilder(teams, first, other, parseIds(Astro.url.searchParams.get('send')), parseIds(Astro.url.searchParams.get('get')));
        if (!built) throw new Error('fewer than two teams have enough players with minutes');
        setCache(Astro, playerCache('nba'));
        return { season, asOf: latest.asOf, choices: ranked, ...built };
    } catch (e: any) {
        console.error(`ERROR while loading the nba ${season} trade builder: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
