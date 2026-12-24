// Bound each operation individually so a late read cannot trigger a provider
// call. A timeout does not cancel an already dispatched KV write.
export async function readerKV<T>(operation: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            operation,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error('season reader storage deadline')), 2000);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
