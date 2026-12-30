/** A conditional quota write needs the requested object and a usable version on reads and acknowledgments. */
export function versionedObject(object: Pick<R2Object, 'key' | 'etag'> | null, path: string, priorEtag?: string): boolean {
    // Every claim changes the stored bytes. An echo of the prior version
    // cannot confirm the change, and '*' is a condition, never a version.
    return object?.key === path && typeof object.etag === 'string'
        && /^\S+$/.test(object.etag) && object.etag !== '*' && object.etag !== priorEtag;
}

/** A fresh version alone cannot attest to a complete reservation write. */
export function reservationWritten(object: Pick<R2Object, 'key' | 'etag' | 'size'>, path: string, body: string, priorEtag?: string): boolean {
    return versionedObject(object, path, priorEtag) && object.size === new TextEncoder().encode(body).byteLength;
}
