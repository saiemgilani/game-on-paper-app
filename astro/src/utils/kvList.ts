// Reading a whole KV key family from a Worker, inside its subrequest budget.

export type ListedKey = { name: string; metadata?: unknown; expiration?: number };

/** Up to `max` keys under `prefix` (KV lists 1,000 a page, one subrequest each). */
export async function listKeys(kv: KVNamespace, prefix: string, max: number): Promise<ListedKey[]> {
    const out: ListedKey[] = [];
    let cursor: string | undefined;
    do {
        const page = await kv.list({ prefix, cursor });
        out.push(...page.keys);
        cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor && out.length < max);
    return out.slice(0, max);
}

/** `fn` over `items`, `size` at a time. */
export async function inChunks<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 50): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
    return out;
}
