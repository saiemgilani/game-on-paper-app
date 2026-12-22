import { builderUrl, carriedFilters, keepPreviewSurface, PLAYER_DEFAULT_AXES, playerBuilderUrl, type MarkMode } from './chartBuilder';
import type { League } from './league';
import type { PlayerCategory } from './players';

// Team drafts have no category. The plotted data stays unchanged until the next GET.
interface ChartDraft {
    category?: PlayerCategory;
    season: string | number;
    x: string;
    y: string;
}

interface LoadedFilters {
    category?: PlayerCategory;
    pos: string;
    min: number;
    mode: MarkMode;
    hl: string;
}

export function draftAxes(draft: ChartDraft, available: readonly string[]): [string, string] {
    if (available.includes(draft.x) && available.includes(draft.y)) return [draft.x, draft.y];
    return draft.category ? [...PLAYER_DEFAULT_AXES[draft.category]] : ['adj_off_epa', 'adj_def_epa'];
}

export function plotUrl(league: League, pathname: string, draft: ChartDraft, loaded: LoadedFilters): string {
    const { season, x, y, category } = draft;
    const axes = { season, x, y, hl: loaded.hl };
    const target = category
        ? playerBuilderUrl(league, {
            ...axes, category, ...carriedFilters(category, loaded.category, loaded.pos, loaded.min),
            mode: loaded.category ? loaded.mode : 'dots',
        })
        : builderUrl(league, { ...axes, mode: loaded.category ? 'logos' : loaded.mode });
    return keepPreviewSurface(target, pathname);
}
