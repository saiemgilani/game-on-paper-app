/**
 * Page-side step of the chart builder: query parameters, the season-table read
 * and the cache policy. The template lives in `components/routes/ChartBuilderRoute.astro`.
 */
import type { AstroGlobal } from 'astro';
import { retrieveRankedRows, retrieveTeamColors, retrieveTeamSummaries } from '../resources/sdv';
import { builderTeamAxis, PLAYER_AXES, PLAYER_VOLUME, playerAxes, playerCategory, playerMinimum, playerPosition, type MarkMode } from '../utils/chartBuilder';
import { METRIC_YEAR } from '../utils/constants';
import { isFeatureEnabled } from '../utils/features';
import type { League } from '../utils/league';
import { PLAYER_NAME_FIELD, type PlayerCategory } from '../utils/players';
import { teamAbbr } from '../utils/teams';

export interface ChartPoint {
    team_id: number | string;
    pos_team: string;
    x: number;
    x_rank: number;
    y: number;
    y_rank: number;
    conference: string;
    fbs_class: string;
}

/** A player mode point: a team point plus who it is, his position group and his volume (dropbacks, carries, targets). */
export interface PlayerChartPoint extends ChartPoint {
    player_id: string | number;
    name: string;
    pos: string | null;
    vol: number | null;
}

/** What the island gets in player mode ('chart-builder-players'); absent in team mode. */
export interface PlayerModeData {
    entity: 'player';
    category: PlayerCategory;
    pos: string;
    min: number;
    /** team id -> colours, only the teams that plot */
    colors: Record<string, { color: string | null; alt_color: string | null }>;
    /** team id -> abbreviation, the table's team text on a phone; a team the site's index lacks keeps its name */
    abbrs: Record<string, string>;
    /** 'player-pages' admits the viewer, so names link to player pages */
    links: boolean;
}

export interface ChartBuilderData {
    league: League;
    season: string;
    metricX: string;
    metricY: string;
    points: ChartPoint[];
    v2: boolean;
    highlight: string;
    mode: MarkMode;
    registry: boolean;
    /** 'gop-plus' admits the viewer: the island tags the Plus stats and Players mode */
    plus?: true;
    /** 'chart-builder-players' admits the viewer: the island shows the Teams / Players select */
    players?: true;
    player?: PlayerModeData;
}

/** Four decimals is finer than any axis draws or any cell prints, and keeps a 700-point prop list small. */
const round4 = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null);

/**
 * The season's qualified players in a category (the producer ranks only the rows that clear the boards'
 * per-team-game floor, so `TEPA_rank >= 1` is "qualified"), with the two plotted columns, their ranks where
 * the column has one, and the volume column. One read, cached a day; a failed read is no points.
 */
async function loadPlayerPoints(category: PlayerCategory, season: number, x: string, y: string, league: League): Promise<PlayerChartPoint[]> {
    const axes = PLAYER_AXES[category];
    const ranked = [...new Set(['TEPA', x, y].filter((m) => !axes[m]?.counting))];
    const volume = PLAYER_VOLUME[category].column;
    const counting = [...new Set([volume, x, y].filter((m) => axes[m]?.counting))];
    const name = PLAYER_NAME_FIELD[category];
    try {
        const rows = await retrieveRankedRows({ table: category, season, metrics: ranked, league,
            idColumns: ['player_id', name, 'team_id', 'pos_team', 'position_group', 'conference', 'fbs_class', ...counting] });
        return rows.map((r) => ({
            team_id: r.team_id, pos_team: r.pos_team, conference: r.conference, fbs_class: r.fbs_class,
            x: round4(r[x]) as number, x_rank: r[`${x}_rank`] ?? null,
            y: round4(r[y]) as number, y_rank: r[`${y}_rank`] ?? null,
            player_id: r.player_id, name: r[name] ?? '', pos: r.position_group ?? null, vol: round4(r[volume]),
        }));
    } catch (e) {
        console.error(`chart builder: the ${league} ${category} ${season} player read failed: ${e}`);
        return [];
    }
}

export async function loadChartBuilder(Astro: AstroGlobal, league: League): Promise<ChartBuilderData> {
    Astro.locals.league = league;
    const query = Astro.url.searchParams;
    const season = query.get("season") || `${METRIC_YEAR}`;
    // v2-only view state (highlight, marks): read for a viewer the flag admits, empty for everyone else
    const v2 = isFeatureEnabled('chart-builder-v2', Astro.locals);
    const highlight = v2 ? (query.get('hl') ?? '').slice(0, 60) : '';
    const registry = isFeatureEnabled('metric-registry', Astro.locals);
    const plus = isFeatureEnabled('gop-plus', Astro.locals) ? { plus: true as const } : {};
    // 'chart-builder-players': ?entity= is read only for a viewer the flag admits (and only on v2)
    const players = v2 && isFeatureEnabled('chart-builder-players', Astro.locals);
    if (players && query.get('entity') === 'player') {
        const category = playerCategory(query.get('category'));
        const [metricX, metricY] = playerAxes(category, query.get('x'), query.get('y'));
        const [points, allColors] = await Promise.all([
            loadPlayerPoints(category, Number(season), metricX, metricY, league),
            retrieveTeamColors(league),
        ]);
        const teamIds = [...new Set(points.map((p) => String(p.team_id)))];
        const colors = Object.fromEntries(teamIds.filter((id) => allColors[id]).map((id) => [id, allColors[id]]));
        const abbrs = Object.fromEntries(teamIds.map((id) => [id, teamAbbr(league, id)]).filter(([, abbr]) => abbr));
        // a preview render is never cached (withPreviewCacheGuard); this is the policy once the flag is on
        Astro.cache.set(points.length > 0 ? { maxAge: 60 * 60 * 24, tags: ['chart', 'favorites-enabled'] } : false);
        // player marks default to dots (a few hundred logos crowd the chart); ?mode=logos asks for logos
        const mode: MarkMode = query.get('mode') === 'logos' ? 'logos' : 'dots';
        return {
            league, season, metricX, metricY, points, v2, highlight, mode, registry, players: true, ...plus,
            player: {
                entity: 'player', category, pos: playerPosition(query.get('pos')), min: playerMinimum(query.get('min')), colors, abbrs,
                links: isFeatureEnabled('player-pages', Astro.locals),
            },
        };
    }
    const metricX = builderTeamAxis(query.get("x"), "adj_off_epa");
    const metricY = builderTeamAxis(query.get("y"), "adj_def_epa");
    // an axis off the dropdown was replaced by the default: render it, but don't cache the default chart under every
    // made-up ?x=/?y= (x and y are cache-key params, utils/cacheKey.ts), where junk names would crowd out real charts
    const replaced = [[query.get("x"), metricX], [query.get("y"), metricY]].some(([asked, used]) => !!asked && asked !== used);
    const teamData = await retrieveTeamSummaries({ season: Number(season), columns: [metricX, metricY], maxLookback: Number(season), league })
    const points: ChartPoint[] = teamData.map((t: any) => {
        return {
            team_id: t.team_id,
            pos_team: t.pos_team,
            x: t[metricX],
            x_rank: t[`${metricX}_rank`],
            y: t[metricY],
            y_rank: t[`${metricY}_rank`],
            conference: t.conference,
            fbs_class: t.fbs_class
        }
    })
    if (points.length > 0 && !replaced) {
        Astro.cache.set({
            maxAge: 60 * 60 * 24, // one day
            tags: ['chart', "favorites-enabled"],
        })
    } else {
        Astro.cache.set(false);
    }
    const mode: MarkMode = v2 && query.get('mode') === 'dots' ? 'dots' : 'logos';
    return { league, season, metricX, metricY, points, v2, highlight, mode, registry, ...(players ? { players: true as const } : {}), ...plus };
}
