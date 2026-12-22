/**
 * Bound how long a caller waits for an already started read. The shared read
 * can still finish for other callers. Only construct the error on timeout.
 */
export async function readDeadline<T>(read: Promise<T>, ms: number, timeout: () => Error): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(timeout()), ms);
    });
    try {
        return await Promise.race([read, expired]);
    } finally {
        clearTimeout(timer);
    }
}
