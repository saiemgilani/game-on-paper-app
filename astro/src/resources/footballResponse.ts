import { NoPlaysError, ProcessorError } from './processorErrors';
import type { ProcessedGame } from './footballGame';
import type { League } from '../utils/league';

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function team(value: unknown): boolean {
    return record(value) && (typeof value.id === 'number' || typeof value.id === 'string')
        && /^\d+$/.test(String(value.id));
}

function box(value: unknown): boolean {
    return value == null || (record(value) && Object.values(value).every(rows => Array.isArray(rows) && rows.every(record)));
}

function chance(value: unknown): boolean {
    return typeof value === 'number' && value >= 0 && value <= 1;
}

// Check the fields the shared football readers dereference. Optional enrichments
// can be missing on a partial response. Do not clone the large per-play objects.
export function decodeFootballGame(content: string, league: League, gameId: string | number, forCard = false): ProcessedGame {
    function invalid(reason: string): never {
        // JSON.parse errors can include a snippet of the input. Never forward them.
        const size = new TextEncoder().encode(content).length;
        throw new ProcessorError(502, `Invalid ${league} game ${gameId} (${size} bytes): ${reason}`);
    }

    let game: unknown;
    try {
        game = JSON.parse(content);
    } catch {
        return invalid('invalid JSON');
    }
    if (!record(game) || !Array.isArray(game.plays)) return invalid('missing plays array');
    if (!game.plays.length && !forCard) throw new NoPlaysError(`Game ID ${gameId} has no PBP`);

    const header = game.header;
    const competition = record(header) && Array.isArray(header.competitions) ? header.competitions[0] : null;
    if (!record(header) || !record(competition) || !record(competition.status) || !record(competition.status.type)
        || typeof competition.status.type.completed !== 'boolean') return invalid('invalid competition status');

    for (const id of [game.gameId, game.id, header.id]) {
        if (id !== undefined && (typeof id !== 'number' && typeof id !== 'string' || String(id) !== String(gameId))) {
            return invalid('game ID mismatch');
        }
    }
    if (!record(game.teamInfo) || !team(game.teamInfo.home) || !team(game.teamInfo.away)) {
        return invalid('invalid team IDs');
    }
    const competitors = competition.competitors;
    if (!Array.isArray(competitors) || competitors.length !== 2
        || !competitors.every(c => record(c) && team(c.team))) return invalid('invalid competitors');
    if (!box(game.advBoxScore) || !box(game.advBoxScoreNonGarbage)
        || (game.advBoxScoreSpans != null && (!record(game.advBoxScoreSpans)
            || !Object.values(game.advBoxScoreSpans).every(box)))) return invalid('invalid box scores');

    for (const [index, play] of game.plays.entries()) {
        if (!record(play)) return invalid(`invalid play at index ${index}`);
        const wp = play.winProbability;
        // A card can omit WP, but a final's GEI reads every pre-play probability.
        if (wp == null && forCard) continue;
        // sportsdataverse-py leaves an overtime two-point try's WP out (null) when ESPN's score for it can't be right:
        // 401628439 carries 50-42 on tries of a shootout still level. The rest of the game stands.
        const absent = Number(play.period) >= 5 && record(play.type) && /two[- ]point|2pt/i.test(String(play.type.text))
            && record(wp) && wp.before === null && wp.added === null && (wp.after === null || chance(wp.after));
        if (!absent && (!record(wp) || !chance(wp.before) || !chance(wp.after)
            || !Number.isFinite(wp.added))) return invalid(`invalid probabilities at index ${index}`);
    }
    return game as unknown as ProcessedGame;
}
