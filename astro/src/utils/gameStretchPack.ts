/**
 * The server's half of a game's stretch picker (ACC-2026-0717, 'bball-game-stretch'): every score and every drawn shot with the minute it counts
 * in, by the same rule as the player lines' (utils/minutesBox.ts), so the parts of a stretch always add up to each other.
 */
import type { NbaGame } from '../resources/nbaGame';
import type { Court } from '../basketball/config';
import { clockSeconds } from '../basketball/shotFilters';
import { onDrawnCourt } from '../nba/charts/gameShotChart';
import { gameMinutes, isThree, playCounts } from './minutesBox';
import type { MinutesPack } from './minutesLines';
import type { StretchScore } from './gameStretch';

export interface StretchShot { minute: number; side: 'away' | 'home'; x: number; y: number; made: boolean; label: string }
export interface StretchPack { scores: StretchScore[]; shots: StretchShot[] }

/** Null when the scores do not come to the final score: a point no player is named for. */
export function packStretch(game: NbaGame, pack: MinutesPack, court: Court, periodMinutes: number): StretchPack | null {
    const { tip, length, minuteOf } = gameMinutes(game, periodMinutes);
    const at = new Map(pack.players.map((p) => [Number(p.id), p]));
    const scores: StretchScore[] = [], shots: StretchShot[] = [];
    for (const p of game.plays) {
        const minute = minuteOf(p), player = p.athleteId == null ? undefined : at.get(p.athleteId);
        if (minute == null || !player) continue;
        const pts = playCounts(p, court, false).reduce((t, [id, stat, n]) => t + (stat === 'pts' && id === p.athleteId ? n : 0), 0);
        if (pts) scores.push([minute, tip[p.period] + length(p.period) - clockSeconds(p.clock)!, player.side === 'home' ? 1 : 0, pts]);
        if (!p.shootingPlay || /^free throw/i.test(p.typeText ?? '') || p.xLegacy == null || p.yLegacy == null) continue;
        const value = isThree(p, court) ? 3 : 2;
        if (onDrawnCourt({ x: p.xLegacy, y: p.yLegacy, made: p.scoringPlay, value, label: '', period: p.period }, court))
            shots.push({ minute, side: player.side, x: p.xLegacy, y: p.yLegacy, made: p.scoringPlay, label: `${p.clock} ${player.short}: ${p.scoringPlay ? 'made' : 'missed'} ${value === 3 ? 'three' : 'two'}` });
    }
    const points = [0, 0];
    for (const [, , side, pts] of scores) points[side] += pts;
    return points[0] === game.away.score && points[1] === game.home.score ? { scores, shots } : null;
}
