import { readerKV } from './seasonReaderKV';

// Opt-in only. The owner seeds a new month after draining the previous
// deployment. Never recreate a missing counter or fall back to stale KV.
export async function monthlyBudget(bucket: R2Bucket, date: Date) {
    const month = date.toISOString().slice(0, 7);
    const path = 'quota/season-budget/' + month + '.json';
    const current = await readerKV(bucket.get(path));
    if (!current?.etag) throw new Error('missing monthly budget');
    const state = await readerKV(current.json<{ month: string; calls: number; microUsd: number }>());
    if (state?.month !== month || !Number.isSafeInteger(state.calls) || state.calls < 0 ||
        !Number.isSafeInteger(state.microUsd) || state.microUsd < 0) throw new Error('invalid monthly budget');
    return {
        calls: state.calls,
        usd: state.microUsd / 1e6,
        async reserve(estimate: number, limit: number) {
            const microUsd = state.microUsd + Math.ceil(estimate * 1e6);
            const calls = state.calls + 1;
            if (!(estimate > 0) || !Number.isSafeInteger(microUsd) || !Number.isSafeInteger(calls)
                || !(microUsd <= limit * 1e6) || new Date().toISOString().slice(0, 7) !== month) return false;
            // An ambiguous write keeps the debit. No refunds or retries can
            // overwrite a later reservation made by another Worker.
            const written = await readerKV(bucket.put(path, JSON.stringify({ month, microUsd, calls }),
                { onlyIf: { etagMatches: current.etag } }));
            return !!written?.etag;
        },
    };
}
