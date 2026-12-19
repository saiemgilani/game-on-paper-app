export type FeatureState = 'off' | 'preview' | 'on';

/** Never let a later owner silently replace another owner's registration. */
export function combine<T>(groups: Record<string, Record<string, T>>): Record<string, T> {
    const result = new Map<string, T>();
    for (const [owner, entries] of Object.entries(groups)) {
        for (const [key, value] of Object.entries(entries)) {
            if (result.has(key)) throw new Error(`Duplicate flag ${key} in ${owner}`);
            result.set(key, value);
        }
    }
    // Define own data properties even for names like __proto__, keeping the
    // mutable plain object used by preview tools.
    return Object.fromEntries(result);
}
