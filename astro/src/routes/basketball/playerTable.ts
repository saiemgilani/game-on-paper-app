/**
 * Page-side step of /<nba|wnba>/players/table ('bball-player-table', ACC-2026-0512): ?seasons=&stats=&show=&min=&team=&role=&age=&height=&sort=&dir=,
 * and ?format=csv for every row as a file. A Plus page (BBALL_PLUS_FLAGS): once 'gop-plus' launches a viewer without it gets the card and no read.
 */
import type { AstroGlobal } from 'astro';
import { listedSeasons, seasonLabelFor } from '../../basketball/config';
import { retrievePlayerTable } from '../../resources/playerTable';
import { toCsv } from '../../utils/csv';
import { isFeatureEnabled, isFlagLive } from '../../utils/features';
import { metricOf, parseSeasons, parseTableControls, playerTable, type TableControls, type TableLeague, type TableRow } from '../../utils/playerTable';
import { seasonCache, setCache, uncacheable } from './cache';

export interface PlayerTableParams { league: TableLeague; seasons: number[]; listed: number[]; controls: TableControls; rows: TableRow[]; /** the teams and roles the filters offer */ teams: string[]; roles: string[] }
export type PlayerTablePrep = { notFound: true } | { locked: true } | { unavailable: true } | { csv: string; name: string } | PlayerTableParams;

export async function preparePlayerTable(Astro: AstroGlobal, league: TableLeague): Promise<PlayerTablePrep> {
    Astro.locals.league = league;
    if (!isFlagLive('bball-player-table', Astro.locals)) {
        uncacheable(Astro);
        return { notFound: true };
    }
    // a query, not a page: only the bare address is indexed
    if (Astro.url.search) Astro.response.headers.set('X-Robots-Tag', 'noindex');
    if (!isFeatureEnabled('bball-player-table', Astro.locals)) return { locked: true };
    const q = Astro.url.searchParams, listed = listedSeasons(league), seasons = parseSeasons(q.get('seasons'), listed);
    const controls = parseTableControls(q, league, seasons.includes(listed.at(-1)!));
    try {
        const past = controls.show === 'change' ? seasons.map((s) => s - 1).filter((s) => s >= listed[0]) : [];
        const [tables, before] = await Promise.all([seasons, past].map((list) => Promise.all(list.map((s) => retrievePlayerTable(league, s, controls)))));
        const rows = playerTable(tables, controls, league, before);
        if (q.get('format') === 'csv') {
            const head = ['player_id', 'player', 'team', 'season', 'minutes', ...controls.metrics.map((k) => metricOf(k).label)];
            return { csv: toCsv([head, ...rows.map((r) => [r.id, r.name, r.team, seasonLabelFor(league, r.season), Math.round(r.minutes), ...controls.metrics.map((k) => { const v = r.cells[k][controls.show === 'change' ? 'value' : controls.show]; return v === null ? null : Number(v.toFixed(4)); })])]), name: `${league}-players-${seasons.join('-')}.csv` };
        }
        const values = (pick: 'advanced' | 'roles', col: string) => [...new Set(tables.flatMap((t) => t[pick].map((r) => r[col])).filter((v): v is string => typeof v === 'string' && v !== ''))].sort();
        if (tables.every((t) => t.advanced.length)) setCache(Astro, seasonCache(league));
        else uncacheable(Astro);
        return { league, seasons, listed, controls, rows, teams: values('advanced', 'team_abbreviation'), roles: values('roles', 'off_archetype') };
    } catch (e: any) {
        console.error(`ERROR while loading the ${league} ${seasons.join(',')} player table: ${e}, ${e?.stack}`);
        uncacheable(Astro);
        return { unavailable: true };
    }
}
