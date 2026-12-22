import { gopStorage } from '../utils/telemetry';

/** Share identical, read-only game inputs within one render. Workers cannot
 * await another request's I/O. Each reader has its own key space and a failed
 * attempt is removed so a later request or retry is independent. */
export function shareGameRead<A extends (string | number)[], T>(read: (...args: A) => Promise<T>) {
    const requests = new WeakMap<object, Map<string, Promise<T>>>();
    return (...args: A): Promise<T> => {
        const request = gopStorage.getStore();
        if (!request) return read(...args);
        const reads = requests.get(request) ?? new Map<string, Promise<T>>();
        requests.set(request, reads);
        const key = JSON.stringify(args);
        const current = reads.get(key);
        if (current) return current;
        const pending = read(...args).catch(error => {
            reads.delete(key);
            throw error;
        });
        reads.set(key, pending);
        return pending;
    };
}
