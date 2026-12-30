import { reservationWritten, versionedObject } from '../utils/r2Quota';
import { throttled } from './seasonReadReservation';
import { readerKV } from './seasonReaderKV';

// Opt-in only. The owner seeds the counter after draining the previous
// deployment. Never recreate a missing counter or fall back to stale KV.
export async function monthlyBudget(bucket: R2Bucket, date: Date) {
    const initial = await readBudget(bucket, date);
    return {
        calls: initial.calls,
        usd: initial.usd,
        async reserve(estimate: number, limit: number, startBy: number) {
            // Neither an unbounded deadline nor a limit that overflows in
            // microdollars can authorize a paid call.
            if (!Number.isFinite(startBy) || !Number.isFinite(limit) || !Number.isFinite(limit * 1e6)) return false;
            let snapshot = initial;
            let delayed = false;
            for (let attempt = 0; attempt < 3 && Date.now() < startBy; attempt++) {
                if (attempt) snapshot = await readBudget(bucket, date);
                if (Date.now() >= startBy) return false;
                try {
                    const result = await snapshot.write(estimate, limit);
                    // A late acknowledgement keeps its debit, but no longer
                    // authorizes a call against this reservation.
                    if (result !== null) return result && Date.now() < startBy
                        && new Date().toISOString().slice(0, 7) === date.toISOString().slice(0, 7);
                } catch (error) {
                    // Only a definite rejection is safe to retry. A lost
                    // acknowledgement may already have consumed the budget.
                    if (!throttled(error) || delayed || attempt === 2 || Date.now() + 1050 >= startBy) throw error;
                    delayed = true;
                    await new Promise(resolve => setTimeout(resolve, 1050));
                }
            }
            return false;
        },
    };
}

async function readBudget(bucket: R2Bucket, date: Date) {
    const month = date.toISOString().slice(0, 7);
    const path = 'quota/season-budget/current.json';
    const current = await readerKV(bucket.get(path));
    if (!current || !versionedObject(current, path)) throw new Error('missing monthly budget');
    const state = await readerKV(current.json<{ month: string; calls: number; microUsd: number }>());
    if (typeof state?.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(state.month) || state.month > month ||
        !Number.isSafeInteger(state.calls) || state.calls < 0 ||
        !Number.isSafeInteger(state.microUsd) || state.microUsd < 0) throw new Error('invalid monthly budget');
    // Start a new month only as part of the first acknowledged debit.
    // A stale writer cannot reset a newer month because the ETag changed.
    if (state.month < month) {
        state.calls = 0;
        state.microUsd = 0;
    }
    return {
        calls: state.calls,
        usd: state.microUsd / 1e6,
        async write(estimate: number, limit: number) {
            const microUsd = state.microUsd + Math.ceil(estimate * 1e6);
            const calls = state.calls + 1;
            if (!(estimate > 0) || !Number.isSafeInteger(microUsd) || !Number.isSafeInteger(calls)
                || !(microUsd <= limit * 1e6) || new Date().toISOString().slice(0, 7) !== month) return false;
            // An ambiguous write keeps the debit. No refunds or retries can
            // overwrite a later reservation made by another Worker.
            const body = JSON.stringify({ month, microUsd, calls });
            const written = await readerKV(bucket.put(path, body,
                { onlyIf: { etagMatches: current.etag } }));
            return written === null ? null : reservationWritten(written, path, body, current.etag);
        },
    };
}
