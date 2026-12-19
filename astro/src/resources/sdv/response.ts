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
type RawTable = Row & { data: Row[] };
export type TableCheck = (table: RawTable) => boolean;

export function isRecord(value: unknown): value is Row {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasDataArray(value: unknown): value is Row & { data: unknown[] } {
    return isRecord(value) && Array.isArray(value.data);
}

function hasObjectRows(value: Row & { data: unknown[] }): value is RawTable {
    return value.data.every(isRecord);
}

/** Retain route-specific metadata. T describes the caller's columns, beyond
 * the shared object check and any endpoint-specific validation supplied. */
export function decodeTable<T>(value: unknown, endpoint: string, check?: TableCheck): TableBody<T> {
    if (!hasDataArray(value)) {
        throw new InvalidPayload(endpoint, 'no data array in the response');
    }
    if (!hasObjectRows(value) || (check && !check(value))) {
        throw new InvalidPayload(endpoint, 'invalid rows in the response');
    }
    return value as TableBody<T>;
}

/** Only GET /players/{id} returns the identity object without a table envelope. */
export function decodePlayer(value: unknown, endpoint: string) {
    if (!isRecord(value) || 'data' in value || (typeof value.espn_id !== 'string' && typeof value.espn_id !== 'number')
        || !isEspnAthleteId(String(value.espn_id))) {
        throw new InvalidPayload(endpoint, 'no player identity in the response');
    }
    if (!Array.isArray(value.seasons) || !value.seasons.every(Number.isInteger)) {
        throw new InvalidPayload(endpoint, 'invalid player seasons in the response');
    }
    return value;
}
