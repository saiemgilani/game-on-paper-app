export type FeatureState = 'off' | 'preview' | 'on';

/** Never let a later owner silently replace another owner's registration. */
export function combine<T>(groups: Record<string, Record<string, T>>): Record<string, T> {
    const result: Record<string, T> = {};
    for (const [owner, entries] of Object.entries(groups)) {
        for (const [key, value] of Object.entries(entries)) {
            if (Object.hasOwn(result, key)) throw new Error(`Duplicate flag ${key} in ${owner}`);
            result[key] = value;
        }
    }
    return result;
}
