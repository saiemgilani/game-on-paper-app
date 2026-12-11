/**
 * The target tree's receiver shading ('target-tree-epa'): each receiver's arc is tinted by his EPA per
 * target against the league's that season, green above and purple below (the site's good/bad pair, never
 * red), with up to four steps of depth on the house ramp. Each receiver is pulled toward the league figure
 * first, by a weight fit on cfb receiver-seasons (SHRINK_TARGETS), so a few lucky targets do not paint him deep green.
 */
import { isFeatureEnabled } from './features';
import type { League } from './league';

/**
 * EPA per target over the targets that name a receiver, by league and season: sum target_epa / sum targets
 * over every player of the season in espn_cfb_usage_players (2026-12-04 rebuild). It moves with how often the
 * play-by-play names the receiver on an incompletion (56-73% of them in 2005-2020, 86% in 2025), so each season
 * is measured against its own figure. The low-attribution seasons below have none. A season after the last one
 * measured uses that one's (2026: 2025's, whose attribution it shares: a receiver named on 97% of 2026's
 * targets).
 *
 * nfl: the same ratio from the play-by-play the usage box is built from (measured before the NFL usage release carried target_epa):
 * every target that stood and names a receiver (by id or name, as the box keys him) in espn_nfl_pbp (assets updated
 * 2026-12-04T18:58Z to 2026-12-05T01:08Z), franchise teams only (no Pro Bowl), measured by python/tools/target_epa_base.py.
 * Only the team-games the tree shades count (a named share of MIN_NAMED_SHARE or more): 2008's first seven weeks name a
 * receiver only on catches, as 2002-2007 do (LOW_ATTRIBUTION_SEASONS), and its later games name 98-99%; the games that
 * pass give 2008 a figure beside 2009's (named targets 62% caught). From 2009 the filter moves a figure 0.002 at most.
 */
export const TARGET_EPA_BASE: Partial<Record<League, Readonly<Record<number, number>>>> = {
    cfb: {
        2005: 0.436, 2006: 0.382, 2007: 0.355, 2009: 0.400, 2010: 0.416, 2011: 0.379, 2012: 0.355, 2013: 0.371,
        2014: 0.372, 2015: 0.376, 2016: 0.397, 2017: 0.388, 2018: 0.405, 2019: 0.403, 2020: 0.420, 2025: 0.302,
    },
    nfl: {
        2008: 0.125, 2009: 0.130, 2010: 0.144, 2011: 0.153, 2012: 0.165, 2013: 0.166, 2014: 0.168, 2015: 0.175, 2016: 0.192,
        2017: 0.160, 2018: 0.198, 2019: 0.201, 2020: 0.217, 2021: 0.180, 2022: 0.158, 2023: 0.153, 2024: 0.196, 2025: 0.176,
    },
};

/**
 * Targets' worth of the league figure blended into a receiver's own. Fit by moments on cfb receiver-seasons (cfb.pbp
 * targets, 2005-2025 less the low-attribution seasons, 42,066 receivers): (EPA per target - season figure)^2 =
 * tau^2 + s^2 / targets gives one target's spread s ~ 1.55 against a true spread tau ~ 0.17-0.20, so k = s^2 / tau^2
 * at 58-135 by specification, ~80 at its centre (ClaudeCowork notes/2026-12-04-cfb-usage-epa-rebuild-diff.md). A
 * receiver needs 80 targets before his own figure weighs as much as the league's. nfl shares it: the same fit on its
 * 2008-2025 receiver-seasons (9,917, keyed as the box keys them; python/tools/target_epa_base.py) is unstable below 10
 * targets (tau^2 <= 0 or k 266-928) and from 10 up gives s ~ 1.33-1.59 against tau ~ 0.11-0.16, k 68-209 (centre
 * ~105). 80 is at the low end of that: an nfl receiver is pulled a little less than his own league's fit would pull him.
 */
export const SHRINK_TARGETS = 80;
/**
 * EPA per target from the league figure per step of shade: a quarter of cfb's tau, so four steps reach about one tau.
 * nfl's tau is smaller (0.11-0.16), so its four steps reach 1.2-1.8 tau: its deepest shades are rarer.
 */
export const STEP_EPA = 0.05;
export const MAX_STEP = 4;
/**
 * Seasons whose play-by-play names the receiver on 55% or fewer of the incompletions, so the targets that name one
 * are mostly catches and every receiver's EPA per target runs high (the season figure is 0.47-1.06 in these). cfb
 * (espn_cfb_adv_player_usage, 2026-12-04 rebuild): incompletions naming a receiver 0.3% in 2004, 49.8% in 2008,
 * 54.1% in 2021, 19-47% in 2022-2024, against 56-73% in the other seasons to 2020 and 86% in 2025; named targets
 * 74-100% caught in these, 65-71% in the rest. nfl (espn_nfl_pbp, assets updated 2026-12-04/05), by that catch rate: named targets
 * 100% caught in 2002-2007 (none of their incompletions names a receiver), 61-68% from 2008. 2005's release holds 17
 * games and is unmeasured; it is listed with the seasons either side of it. Not shaded.
 */
export const LOW_ATTRIBUTION_SEASONS: Partial<Record<League, readonly number[]>> = {
    cfb: [2004, 2008, 2021, 2022, 2023, 2024],
    nfl: [2002, 2003, 2004, 2005, 2006, 2007],
};
/**
 * The share of the team's targets that must name a receiver before the arcs are shaded, for one game whose
 * play-by-play lost its receivers. Some targets never have one (a throwaway, a spike): a 2019 cfb team season,
 * whose named targets are 68% caught, names 83-93% (10th-90th percentile); 2025 92-97%; a 2026 game 90% or more
 * in 95 of 100. An nfl team-game names 89-96% or more (10th percentile) from 2009; 2008's run from 2% to 100%.
 */
export const MIN_NAMED_SHARE = 0.8;

/** Whether the league has target EPA figures at all (the read selects target_epa only then). */
export const hasTargetEpa = (league: League | undefined): boolean => league != null && TARGET_EPA_BASE[league] != null;

/**
 * Leagues whose season tree selects target_epa from the Data API's adv_player_usage. nfl's column comes from the
 * espn_nfl_adv_player_usage release's rev16 rebuild (assets updated 2026-12-05); its colouring also needs
 * 'target-tree-epa-nfl' (on since 2026-12-10). Where the table has not been reloaded with the column yet, the select answers 400 and
 * retrieveTeamSeasonUsage reads again without it: the grey tree, as with the flag off.
 */
export const SEASON_TARGET_EPA: readonly League[] = ['cfb', 'nfl'];

/** A league whose colouring has a flag of its own beside 'target-tree-epa': a per-league switch (nfl's is on). */
export const TARGET_EPA_LEAGUE_FLAG: Partial<Record<League, string>> = { nfl: 'target-tree-epa-nfl' };

/** Whether the trees colour this league's receivers for this viewer: 'target-tree-epa', the league's own flag, figures. */
export function targetEpaEnabled(league: League | undefined, locals: Parameters<typeof isFeatureEnabled>[1]): boolean {
    if (!hasTargetEpa(league) || !isFeatureEnabled('target-tree-epa', locals)) return false;
    const own = TARGET_EPA_LEAGUE_FLAG[league!];
    return own == null || isFeatureEnabled(own, locals);
}

/**
 * Why a tree's arcs are not shaded, or null when they are. `missing`: a targeted receiver has no target EPA while
 * others do (one game's row without it), so a neutral arc would read as average; rows that carry none at all never
 * reach here (TargetTree.astro draws them grey, with no note). `totalKnown`
 * false: the team's target count is missing (for a season, from a game with a named target), so `total` is only the
 * named targets and the share proves nothing.
 */
export function shadeBlock(league: League | undefined, year: number | undefined, named: number, total: number, totalKnown = true, missing = false): 'season' | 'missing' | 'total' | 'named' | null {
    if (league && year != null && LOW_ATTRIBUTION_SEASONS[league]?.includes(year)) return 'season';
    if (missing) return 'missing';
    if (!totalKnown) return 'total';
    return total > 0 && named / total >= MIN_NAMED_SHARE ? null : 'named';
}

/**
 * The league figure for a season and the season it was measured in: its own, or for a season after the last measured,
 * that one's (the key names it). Null with no league figures, no season, a low-attribution season or one before the
 * first measured.
 */
export function targetEpaFigure(league: League | undefined, year: number | undefined): { base: number, season: number } | null {
    const bySeason = league ? TARGET_EPA_BASE[league] : undefined;
    if (!bySeason || year == null || !Number.isFinite(year)) return null;
    if (bySeason[year] != null) return { base: bySeason[year], season: year };
    const last = Math.max(...Object.keys(bySeason).map(Number));
    return year > last ? { base: bySeason[last], season: last } : null;
}

/** The league figure alone (targetEpaFigure's `base`). */
export const targetEpaBase = (league: League | undefined, year: number | undefined): number | null => targetEpaFigure(league, year)?.base ?? null;

/** EPA per target after the pull toward the league figure. */
export function shrunkEpaPerTarget(targetEpa: number, targets: number, base: number): number {
    return (targetEpa + SHRINK_TARGETS * base) / (targets + SHRINK_TARGETS);
}

/**
 * The shade step, -MAX_STEP..MAX_STEP: one per STEP_EPA the shrunk EPA per target sits from the league figure,
 * positive above it. Null with no league figure, no target EPA or no targets.
 */
export function targetEpaStep(targetEpa: number | null | undefined, targets: number, base: number | null): number | null {
    if (base == null || targetEpa == null || !Number.isFinite(targetEpa) || !(targets > 0)) return null;
    const diff = shrunkEpaPerTarget(targetEpa, targets, base) - base;
    // the epsilon keeps a value exactly on a step boundary (0.4 - 0.3) from rounding down a step
    const step = Math.min(MAX_STEP, Math.floor(Math.abs(diff) / STEP_EPA + 1e-9));
    return step === 0 ? 0 : Math.sign(diff) * step;
}

/**
 * The arc's fill for a step: the house good/bad ramp (hulk-bg-level-6..9 / 3..0, the end colour at 25 / 50 / 75 /
 * 100%) drawn as the end colour (hulk-text-green / -purple, level 9 / 0 in both themes) at that opacity, since an SVG
 * path takes `fill`, not the ramp's `background`. Null keeps the neutral fill.
 */
export function stepFill(step: number | null): { cls: 'hulk-text-green' | 'hulk-text-purple', opacity: number } | null {
    if (step == null || step === 0) return null;
    return { cls: step > 0 ? 'hulk-text-green' : 'hulk-text-purple', opacity: 0.25 * Math.abs(step) };
}
