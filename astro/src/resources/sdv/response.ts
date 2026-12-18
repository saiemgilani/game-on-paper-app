import { isEspnAthleteId } from '../../utils/players';

export class SDVRequestError extends Error {
    constructor(public status: number, public endpoint: string, message: string) {
        super(message);
        this.name = 'SDVRequestError';
    }
}

/** Distinct from an HTTP 502 returned by the service itself. */
export class InvalidPayload extends SDVRequestError {
    constructor(endpoint: string, message: string) {
        super(502, endpoint, message);
    }
}

export type Row = Record<string, unknown>;
export type TableBody<T> = { data: T[]; count?: number; next?: unknown };
export type RowCheck = (row: Row) => boolean;

export function isRecord(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Retain route-specific metadata. T describes the caller's columns, beyond
 * the shared object check and any endpoint-specific validation supplied. */
export function decodeTable<T>(value: unknown, endpoint: string, check?: RowCheck): TableBody<T> {
    if (!isRecord(value) || !Array.isArray(value.data)) {
        throw new InvalidPayload(endpoint, 'no data array in the response');
    }
    if (!value.data.every(row => isRecord(row) && (!check || check(row)))) {
        throw new InvalidPayload(endpoint, 'invalid row in the response');
    }
    return value as TableBody<T>;
}

/** Only GET /players/{id} returns the identity object without a table envelope. */
export function decodePlayer(value: unknown, endpoint: string) {
    if (!isRecord(value) || 'data' in value || (typeof value.espn_id !== 'string' && typeof value.espn_id !== 'number')
        || !isEspnAthleteId(String(value.espn_id))) {
        throw new InvalidPayload(endpoint, 'no player identity in the response');
    }
    return value;
}
