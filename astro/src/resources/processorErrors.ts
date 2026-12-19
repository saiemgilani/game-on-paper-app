/** A processor answer that was not a 2xx (or never arrived): `status` is the HTTP status, 504 for a timeout. */
export class ProcessorError extends Error {
    /** `noRetry`: the processor's X-GOP-No-Retry, on a 503 whose cause it has already retried (an ESPN fetch failure) */
    constructor(public status: number, message: string, public noRetry = false) {
        super(message);
        this.name = 'ProcessorError';
    }
}

/** The processor's payload had no plays. The caller decides what that means (routes/game.ts: before kickoff, the pregame page). */
export class NoPlaysError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'NoPlaysError';
    }
}
