/** A conditional quota write needs the requested object and a usable version on reads and acknowledgments. */
export function versionedObject(object: Pick<R2Object, 'key' | 'etag'> | null, path: string): boolean {
    return object?.key === path && typeof object.etag === 'string' && object.etag.trim() !== '';
}
