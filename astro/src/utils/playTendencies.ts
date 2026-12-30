/**
 * Behind 'nfl-team-tendencies' (ACC-2026-0486): the NFL team-season page's Play Tendencies panel, what a team does on
 * offense, what opponents do against its defense, and the league average. Six shares of regular-season plays:
 * - three from nflverse's play-by-play (nfl/pbp): dropbacks, no-huddle snaps and throws of 10+ air yards, 2006 on (the
 *   first season whose play text carries air yards, as Passing Direction's is)
 * - three from FTN's charting (nfl/ftn_charting, CC BY-SA 4.0, credited in the panel's subtitle): motion, play action and five or
 *   more pass rushers, 2022 on. FTN charts a game within about two days, so in a season under way the last game can be
 *   missing: a charted share divides by charted plays only, and the panel says how many games it stands on.
 * The league averages are static/nfl-play-tendencies.json, counted the same way by python/tools/build_nfl_play_tendencies.py
 * over finished seasons; keep the two in step (test/nflPlayTendencies.test.ts holds this code to numbers counted apart from both).
 */
import averages from '../static/nfl-play-tendencies.json';

export const PLAY_TENDENCIES_FIRST_SEASON = 2006;
export const FTN_FIRST_SEASON = 2022;

/** One row of nfl/pbp, the columns `retrieveTeamPlayTendencies` asks for; its 0 / 1 columns are numbers. */
export const TENDENCY_PLAY_COLUMNS = ['game_id', 'play_id', 'down', 'pass', 'rush', 'qb_dropback', 'qb_spike', 'pass_attempt', 'sack', 'two_point_attempt', 'play_type', 'no_huddle', 'air_yards'] as const;
export type TendencyPlay = { game_id: string; play_id: number; play_type: string | null }
    & Record<Exclude<typeof TENDENCY_PLAY_COLUMNS[number], 'game_id' | 'play_id' | 'play_type'>, number | null>;

/** One play of nfl/ftn_charting; both sides of a game are in it. */
export const CHARTED_PLAY_COLUMNS = ['nflverse_game_id', 'nflverse_play_id', 'is_motion', 'is_play_action', 'n_pass_rushers'] as const;
export interface ChartedPlay {
    nflverse_game_id: string;
    nflverse_play_id: number;
    is_motion: boolean | null;
    is_play_action: boolean | null;
    n_pass_rushers: number | null;
}

export interface TeamPlayTendencies {
    off: TendencyPlay[];
    /** opponents' plays against the team */
    def: TendencyPlay[];
    /** FTN's rows for the team's games: [] before 2022, null when that read failed */
    charted: ChartedPlay[] | null;
}

type TendencyKey = keyof typeof averages.seasons['2025'] & ('called_pass' | 'no_huddle' | 'downfield' | 'motion' | 'play_action_early' | 'blitz');

export interface TendencyRow {
    key: TendencyKey;
    label: string;
    off: number | null;
    def: number | null;
    league: number | null;
    samples: { off: number; def: number };
}

export interface PlayTendencyTable {
    rows: TendencyRow[];
    /** the season `league` averages: the one asked for, or the last finished one while it is under way */
    leagueSeason: number;
    /** games the team played, and how many of them FTN has charted */
    games: number;
    chartedGames: number;
}

const playKey = (gameId: string, playId: number) => `${gameId}/${Number(playId)}`;
// no two-point tries, and no play a penalty wiped out
const counts = (p: TendencyPlay) => (p.pass === 1 || p.rush === 1) && p.two_point_attempt !== 1 && p.play_type !== 'no_play';
const isDropback = (p: TendencyPlay) => p.qb_dropback === 1 && p.qb_spike !== 1;
const isThrow = (p: TendencyPlay) => p.pass_attempt === 1 && p.sack !== 1 && p.qb_spike !== 1;

const validRushers = (n: number | null) => n != null && Number.isInteger(n) && n > 0 && n <= 11;

type Joined = TendencyPlay & { chart?: ChartedPlay };

// each share: the plays it is out of, and which of those count
const SHARES: { key: TendencyKey; label: string; charted?: true; of: (p: Joined) => boolean; hit: (p: Joined) => boolean }[] = [
    { key: 'called_pass', label: 'Called Pass', of: () => true, hit: isDropback },
    { key: 'no_huddle', label: 'No Huddle', of: () => true, hit: (p) => p.no_huddle === 1 },
    { key: 'downfield', label: 'Downfield Throw', of: (p) => isThrow(p) && Number.isFinite(p.air_yards), hit: (p) => p.air_yards! >= 10 },
    { key: 'motion', label: 'Motion', charted: true, of: (p) => typeof p.chart!.is_motion === 'boolean', hit: (p) => p.chart!.is_motion === true },
    { key: 'play_action_early', label: 'Play Action, 1st/2nd Down', charted: true, of: (p) => isDropback(p) && (p.down === 1 || p.down === 2) && typeof p.chart!.is_play_action === 'boolean', hit: (p) => p.chart!.is_play_action === true },
    // FTN writes 0 rushers on a dropback it did not count them on
    { key: 'blitz', label: 'Blitz', charted: true, of: (p) => isDropback(p) && validRushers(p.chart!.n_pass_rushers), hit: (p) => p.chart!.n_pass_rushers! >= 5 },
];

/** the newest averaged season up to `season` */
export function averageSeason(season: number): number {
    return Math.max(...Object.keys(averages.seasons).map(Number).filter((y) => y <= season));
}

/** The panel's rows, or null when the team has no play yet. The charted rows are left out when no play of the team's is charted. */
export function playTendencyTable({ off, def, charted }: TeamPlayTendencies, season: number): PlayTendencyTable | null {
    // FTN is optional. Conflicting copies remove only that snap's chart,
    // leaving its independent play-by-play contribution in place.
    const charts = new Map<string, ChartedPlay | null>();
    for (const row of charted ?? []) {
        const key = playKey(row.nflverse_game_id, row.nflverse_play_id);
        const prior = charts.get(key);
        if (prior === undefined) charts.set(key, row);
        else if (prior && CHARTED_PLAY_COLUMNS.some(field => prior[field] !== row[field])) charts.set(key, null);
    }
    // Count one regular-season snap once. A conflict in the primary
    // feed leaves no reliable denominator for the team's table.
    const sides: { off: Joined[]; def: Joined[] } = { off: [], def: [] };
    const seen = new Map<string, { side: 'off' | 'def'; play: TendencyPlay }>();
    for (const [side, plays] of [['off', off], ['def', def]] as const) {
        for (const play of plays) {
            const key = playKey(play.game_id, play.play_id);
            const prior = seen.get(key);
            if (prior) {
                // A revised no-play or two-point flag disputes eligibility itself.
                if (!counts(prior.play) && !counts(play)) continue;
                if (prior.side !== side || TENDENCY_PLAY_COLUMNS.some(field => prior.play[field] !== play[field])) return null;
                continue;
            }
            seen.set(key, { side, play });
            if (!counts(play)) continue;
            sides[side].push({ ...play, chart: charts.get(key) ?? undefined });
        }
    }
    const all = [...sides.off, ...sides.def];
    if (all.length === 0) return null;
    const share = (side: Joined[], { of, hit, charted: needsChart }: typeof SHARES[number]) => {
        const pool = side.filter((p) => (!needsChart || p.chart !== undefined) && of(p));
        return { value: pool.length > 0 ? pool.filter(hit).length / pool.length : null, size: pool.length };
    };
    // An empty chart row does not establish coverage. Count games only
    // when a play contributes to at least one FTN denominator.
    const chartedGames = new Set(all.filter(p => p.chart && SHARES.some(s => s.charted && s.of(p))).map(p => p.game_id)).size;
    const leagueSeason = averageSeason(season);
    const league = (averages.seasons as Record<string, Record<TendencyKey, number | null>>)[String(leagueSeason)];
    return {
        rows: SHARES.flatMap(s => {
            const off = share(sides.off, s), def = share(sides.def, s);
            if (s.charted && !off.size && !def.size) return [];
            return [{ key: s.key, label: s.label, off: off.value, def: def.value, league: league[s.key], samples: { off: off.size, def: def.size } }];
        }),
        leagueSeason,
        games: new Set(all.map((p) => p.game_id)).size,
        chartedGames,
    };
}
