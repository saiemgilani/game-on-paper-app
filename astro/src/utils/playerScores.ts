/**
 * A 0 to 100 score for a college player's season ('cfb-player-scores'), from play-by-play EPA alone: his EPA above the position's
 * average on the plays he handled, per game his team played. 50 is the median starter in a power conference that season and 20
 * points are one standard deviation among those starters, so a score reads against them and not against every backup in the country.
 *
 * Which positions have one was settled by whether the number says anything about the next season. For players with both seasons
 * (seasons 2014 to 2018 to choose the form, 2019 to 2025 held out) the correlation with the next season's value was quarterbacks
 * .34 (standard error .03), running backs .31 (.08), receivers .33 (.06), punters .32 (.05). Tight ends (.08, .12) and field goals
 * (.05, .05) could not be told from zero, so they have no score. Shrinking toward the average did not help at any position, so
 * nothing is shrunk. Linemen have no numbers of their own, and a defender's need every tackle and breakup, which the plays do not
 * list for each season. Pure: resources/playerScores.ts reads the rows.
 */
import { LOW_ATTRIBUTION_SEASONS } from './targetEpaShade';

export const SCORE_FIRST_SEASON = 2014;
export type ScorePosition = 'QB' | 'RB' | 'WR' | 'P';
export type RoomPosition = ScorePosition | 'TE';

export interface ScorePassingRow { player_id: number | string; team_id: number; passer_player_name: string | null; position_group: string | null; plays: number | null; TEPA: number | null; dropbacks: number | null; sacked: number | null }
export interface ScoreUsageRow {
    player_id: number | string; pos_team_id: number; player_name: string | null; position_group: string | null; games: number | null;
    rushes: number | null; targets: number | null; rush_epa: number | null; target_epa: number | null;
}
export interface ScorePuntRow { player_id: number | string; pos_team_id: number; player_name: string | null; punts: number | null; punt_epa: number | null }
export interface ScoreTeam { team_id: number; pos_team: string | null; conference: string | null; plays_off?: number | null; playsgame_off?: number | null }
export interface ScoreRows { passing: ScorePassingRow[]; usage: ScoreUsageRow[]; punting: ScorePuntRow[]; teams: ScoreTeam[] }

/**
 * `min`: the plays a season needs for a score (the least the test above used). `starters`: how many of a team's most-used players
 * count as its starters. `plays`: what a play is called on the page.
 */
export const SCORE_SPECS: Record<ScorePosition, { title: string; min: number; starters: number; plays: string }> = {
    QB: { title: 'Quarterbacks', min: 50, starters: 1, plays: 'dropbacks and runs' },
    RB: { title: 'Running Backs', min: 20, starters: 1, plays: 'carries and targets' },
    WR: { title: 'Wide Receivers', min: 10, starters: 3, plays: 'targets and carries' },
    P: { title: 'Punters', min: 15, starters: 1, plays: 'punts' },
};
export const SCORE_POSITIONS = Object.keys(SCORE_SPECS) as ScorePosition[];
/** A line drawn from fewer starters than this is not drawn: the first weeks of a season. */
export const MIN_LINE_STARTERS = 25;

/** Standard deviation of one play's EPA, 2024 and 2025 play-by-play: what luck alone moves a season's sum by. */
const PLAY_SD = { pass: 1.69, rush: 1.18, target: 1.66, punt: 1.08 };

/** The power conferences: five until the Pac-12 broke up after 2023, four since. Notre Dame plays their schedule. */
export function isPower(conference: string | null, teamId: number, season: number): boolean {
    return teamId === 87 || ['SEC', 'Big Ten', 'Big 12', 'ACC'].includes(conference ?? '') || (conference === 'Pac-12' && season <= 2023);
}
/** Receivers' EPA is short of catches in the seasons whose incompletions rarely name the target. */
export const targetsUsable = (season: number): boolean => !(LOW_ATTRIBUTION_SEASONS.cfb as readonly number[]).includes(season);
export const scoredIn = (position: ScorePosition, season: number): boolean => season >= SCORE_FIRST_SEASON && (position !== 'WR' || targetsUsable(season));

export interface PlayerValue {
    id: string; name: string; teamId: number; position: RoomPosition;
    plays: number; epa: number;
    /** EPA above the position's average, per team game */
    value: number;
    /** the same from luck alone, one standard error */
    error: number;
    power: boolean;
}
export interface PlayerScore extends PlayerValue { score: number; band: number }
export interface PositionScores {
    /** every scored player, best first */
    players: PlayerScore[];
    /** the median power-conference starter's EPA above average per game, which is 50 */
    line: number;
    /** 20 points */
    spread: number;
    /** the position's average EPA a play */
    average: number;
}

/** One player's score and where it stands (resources/playerScores.ts retrievePlayerScore). */
export interface PlayerScoreRead extends Omit<PositionScores, 'players'> { position: ScorePosition; player: PlayerScore; rank: number; count: number }
export const scorePosition = (position: string | null | undefined): ScorePosition | null => SCORE_POSITIONS.find((p) => p === position) ?? null;

/** plays, their EPA, one play's standard deviation, and the games they came from where those are not all the team's */
type Count = [plays: number, epa: number, sd: number, games?: number];
const num = (v: number | null | undefined) => Number(v ?? 0);
export function median(values: number[]): number {
    const v = [...values].sort((a, b) => a - b), m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** Every FBS player's plays and EPA at the position, one row a player (his busier team), with his value per team game. */
export function playerValues(rows: ScoreRows, position: RoomPosition, season: number): { players: PlayerValue[]; average: number } {
    const teams = new Map(rows.teams.map((t) => [Number(t.team_id), t]));
    const games = new Map<number, number>();
    for (const u of rows.usage) games.set(Number(u.pos_team_id), Math.max(games.get(Number(u.pos_team_id)) ?? 0, num(u.games)));
    // the passing table leaves out games against FCS teams, which carries, targets, punts and `games` count: its EPA goes over its own games
    const fbsGames = (id: number) => {
        const t = teams.get(Number(id)), n = Math.round(num(t?.plays_off) / num(t?.playsgame_off));
        return n > 0 && Number.isFinite(n) ? n : undefined;
    };
    const parts: { id: string; name: string | null; teamId: number; plays: number; epa: number; counts: Count[] }[] = [];
    const add = (id: number | string, name: string | null, teamId: number, counts: Count[]) => {
        const plays = counts.reduce((n, [c]) => n + c, 0);
        // a team's plays with no player named sit under ids below zero
        if (Number(id) > 0 && plays > 0) parts.push({ id: String(id), name, teamId: Number(teamId), plays, epa: counts.reduce((n, [, e]) => n + e, 0), counts });
    };
    if (position === 'P') {
        for (const r of rows.punting) add(r.player_id, r.player_name, r.pos_team_id, [[num(r.punts), num(r.punt_epa), PLAY_SD.punt]]);
    } else if (position === 'QB') {
        const runs = new Map(rows.usage.map((u) => [`${u.player_id}|${u.pos_team_id}`, u]));
        // TEPA is over every dropback: `plays` leaves out sacks and the like
        for (const r of rows.passing) {
            if (r.position_group !== 'QB') continue;
            const u = runs.get(`${r.player_id}|${r.team_id}`);
            add(r.player_id, r.passer_player_name, r.team_id, [[num(r.dropbacks ?? r.plays), num(r.TEPA), PLAY_SD.pass, fbsGames(r.team_id)], [num(u?.rushes), num(u?.rush_epa), PLAY_SD.rush]]);
        }
    } else {
        for (const u of rows.usage) {
            if (u.position_group !== position) continue;
            const runs: [number, number, number] = [num(u.rushes), num(u.rush_epa), PLAY_SD.rush];
            // where targets are short a back is judged on his runs; receivers have nothing left to judge
            if (!targetsUsable(season)) { if (position === 'RB') add(u.player_id, u.player_name, u.pos_team_id, [runs]); continue; }
            add(u.player_id, u.player_name, u.pos_team_id, [runs, [num(u.targets), num(u.target_epa), PLAY_SD.target]]);
        }
    }
    const kept = new Map<string, typeof parts[number]>();
    for (const p of parts) {
        if (!teams.has(p.teamId) || !games.get(p.teamId)) continue;
        const had = kept.get(p.id);
        if (!had || p.plays > had.plays) kept.set(p.id, p);
    }
    const list = [...kept.values()], plays = list.reduce((n, p) => n + p.plays, 0);
    const average = plays ? list.reduce((n, p) => n + p.epa, 0) / plays : 0;
    return {
        average,
        players: list.map((p) => {
            const g = games.get(p.teamId)!;
            return {
                id: p.id, name: p.name ?? '', teamId: p.teamId, position, plays: p.plays, epa: p.epa, value: p.counts.reduce((n, [c, e, , own]) => n + (e - average * c) / (own ?? g), 0),
                error: Math.sqrt(p.counts.reduce((n, [c, , sd, own]) => n + c * (sd / (own ?? g)) ** 2, 0)), power: isPower(teams.get(p.teamId)!.conference, p.teamId, season),
            };
        }),
    };
}

/** The most-used players at each team, `n` a team. */
export function startersOf<T extends { teamId: number; plays: number; id: string }>(players: T[], n: number): T[] {
    const byTeam = new Map<number, T[]>();
    for (const p of players) byTeam.set(p.teamId, [...(byTeam.get(p.teamId) ?? []), p]);
    return [...byTeam.values()].flatMap((list) => list.sort((a, b) => b.plays - a.plays || a.id.localeCompare(b.id)).slice(0, n));
}

/** Null where the position has no score that season: not measured, or too few starters yet to draw the line. */
export function positionScores(rows: ScoreRows, position: ScorePosition, season: number): PositionScores | null {
    if (!scoredIn(position, season)) return null;
    const spec = SCORE_SPECS[position], { players, average } = playerValues(rows, position, season);
    const enough = players.filter((p) => p.plays >= spec.min);
    const bar = startersOf(enough.filter((p) => p.power), spec.starters).map((p) => p.value);
    if (bar.length < MIN_LINE_STARTERS) return null;
    const line = median(bar), mean = bar.reduce((n, v) => n + v, 0) / bar.length;
    const spread = Math.sqrt(bar.reduce((n, v) => n + (v - mean) ** 2, 0) / (bar.length - 1));
    if (!(spread > 0)) return null;
    const scored = enough.map((p) => ({ ...p, score: Math.min(100, Math.max(0, 50 + (20 * (p.value - line)) / spread)), band: (20 * p.error) / spread }));
    return { players: scored.sort((a, b) => b.value - a.value || a.id.localeCompare(b.id)), line, spread, average };
}

/** What a score says, in words. */
export function scoreWord(score: number): string {
    return score >= 80 ? 'Among the best starters' : score >= 60 ? 'Above the typical starter' : score > 40 ? 'About a typical starter' : score > 20 ? 'Below the typical starter' : 'Well below a starter';
}

export interface LineCount { above: number; scored: number }
export interface TeamLine { teamId: number; counts: Record<ScorePosition, LineCount>; above: number; scored: number }
/** Each team's starters on or above the line: its most-used players at each scored position, those without enough plays left out. */
export function teamLines(scores: Partial<Record<ScorePosition, PositionScores | null>>, teamIds: number[]): TeamLine[] {
    const starters = Object.fromEntries(SCORE_POSITIONS.map((p) => [p, startersOf(scores[p]?.players ?? [], SCORE_SPECS[p].starters)])) as Record<ScorePosition, PlayerScore[]>;
    return teamIds.map((teamId) => {
        const counts = Object.fromEntries(SCORE_POSITIONS.map((p) => {
            const mine = starters[p].filter((s) => s.teamId === teamId);
            return [p, { above: mine.filter((s) => s.score >= 50).length, scored: mine.length }];
        })) as Record<ScorePosition, LineCount>;
        const all = Object.values(counts);
        return { teamId, counts, above: all.reduce((n, c) => n + c.above, 0), scored: all.reduce((n, c) => n + c.scored, 0) };
    });
}
