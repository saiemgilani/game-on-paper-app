// A partial read can look like a valid, smaller counter. Never replace the
// stored balance or charge a download using only a slice of the object.
export function wholeObject(obj: Pick<R2Object, 'size' | 'range'>): boolean {
    if (!Number.isSafeInteger(obj.size) || obj.size <= 0) return false;
    const range = obj.range;
    if (range === undefined) return true;
    // workerd can expose an unset suffix getter even on a complete offset range.
    if (!range || typeof range !== 'object' || ('suffix' in range && range.suffix !== undefined)) return false;
    return 'offset' in range && range.offset === 0 && 'length' in range && range.length === obj.size;
}

type Versioned = Pick<R2Object, 'key' | 'etag' | 'range' | 'size'>;

/** A conditional quota write needs the requested object and a usable version on reads and acknowledgments. */
export function versionedObject(object: Versioned | null, path: string, priorEtag?: string): boolean {
    // Every claim changes the stored bytes. An echo of the prior version
    // cannot confirm the change, and '*' is a condition, never a version.
    return object?.key === path && wholeObject(object) && typeof object.etag === 'string'
        && /^\S+$/.test(object.etag) && object.etag !== '*' && object.etag !== priorEtag;
}

/** A fresh version alone cannot attest to a complete reservation write. */
export function reservationWritten(object: Versioned, path: string, body: string, priorEtag?: string): boolean {
    return versionedObject(object, path, priorEtag) && object.size === new TextEncoder().encode(body).byteLength;
}
