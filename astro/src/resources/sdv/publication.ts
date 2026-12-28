// A valid empty response often precedes the first season or game load.
// Retry after one minute without shortening the life of published data.
export const publicationTTL = (seconds: number) => ({ data }: { data: unknown[] }) => data.length ? seconds : 60;
