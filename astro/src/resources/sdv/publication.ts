// A valid empty response often precedes the first season or game load.
// Retry after one minute without shortening the life of published data.
export const PUBLICATION_RETRY_SECONDS = 60;
export const publicationTTL = (seconds: number) => ({ data }: { data: unknown[] }) =>
    data.length ? seconds : PUBLICATION_RETRY_SECONDS;
