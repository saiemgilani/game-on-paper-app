import { NoPlaysError, ProcessorError } from './processorErrors';
import type { ProcessedGame } from './python';
import type { League } from '../utils/league';

function record(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function team(value: unknown): boolean {
    return record(value) && (typeof value.id === 'number' || typeof value.id === 'string')
        && /^\d+$/.test(String(value.id));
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
    if (!record(competition) || !record(competition.status) || !record(competition.status.type)
        || typeof competition.status.type.completed !== 'boolean') return invalid('invalid competition status');
    if (!record(game.teamInfo) || !team(game.teamInfo.home) || !team(game.teamInfo.away)) {
        return invalid('invalid team IDs');
    }
    for (const [index, play] of game.plays.entries()) {
        if (!record(play) || !record(play.winProbability)) return invalid(`invalid play at index ${index}`);
    }
    return game as unknown as ProcessedGame;
}
