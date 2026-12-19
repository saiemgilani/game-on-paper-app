export const SNAPSHOT_TTL_SECONDS = 6 * 60 * 60;

// Daily snapshots live for six hours. Retry an empty day in one minute as it may still be loading.
export function snapshotTTL(body: { data?: unknown[] }): number {
    return body?.data?.length ? SNAPSHOT_TTL_SECONDS : 60;
}
