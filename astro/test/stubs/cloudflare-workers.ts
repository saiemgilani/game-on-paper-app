// Test stand-in for the `cloudflare:workers` virtual module. Every *_CACHE
// binding is an always-miss KV so resource modules import and run without a
// Worker runtime; nothing else on `env` is defined unless a test sets it.
const kv = { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} };
export const env: Record<string, any> = new Proxy({}, { get: (t: Record<string | symbol, unknown>, k) => (typeof k === 'string' && k.endsWith('_CACHE')) ? kv : t[k] });
/** src/worker.ts's Site entrypoint extends this; the runtime sets ctx and env */
/** Workers Caching: no purge here (dev's case), so callers fall back to Astro's cache.invalidate; a test may set one */
export const cache: { purge?: (o: { tags: string[] }) => Promise<unknown> } = {};
export class WorkerEntrypoint<E = unknown> { constructor(public ctx: any, public env: E) {} }
/** src/resources/liveGame.ts's LiveGame extends this */
export class DurableObject<E = unknown> { constructor(public ctx: any, public env: E) {} }
