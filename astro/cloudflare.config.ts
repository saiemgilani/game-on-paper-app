import { readFileSync } from 'node:fs';
import { parse, type ParseError } from 'jsonc-parser';
import type { WorkerConfig } from '@cloudflare/config/public';

// Keep Wrangler's deploy, types and local tooling on the same bindings as Vite.
const errors: ParseError[] = [];
const source = parse(readFileSync(new URL('./wrangler.jsonc', import.meta.url), 'utf8'), errors, { allowTrailingComma: true });
if (errors.length) throw new Error(`Invalid wrangler.jsonc at offset ${errors[0].offset}`);

const env: NonNullable<WorkerConfig['env']> = { [source.assets.binding]: { type: 'assets' } };
for (const [name, value] of Object.entries<string>(source.vars)) env[name] = { type: 'text', value };
for (const name of source.secrets.required) env[name] = { type: 'secret' };
for (const { binding, id } of source.kv_namespaces) env[binding] = { type: 'kv', id };
for (const { binding, bucket_name } of source.r2_buckets) env[binding] = { type: 'r2', name: bucket_name };
for (const { name, namespace_id, simple } of source.ratelimits) env[name] = { type: 'rate-limit', namespace: namespace_id, simple };

const worker: WorkerConfig = {
    name: source.name,
    entrypoint: source.main,
    compatibilityDate: source.compatibility_date,
    compatibilityFlags: source.compatibility_flags,
    workersDev: source.workers_dev,
    assets: { notFoundHandling: source.assets.not_found_handling },
    cache: source.cache,
    exports: source.exports,
    observability: {
        enabled: source.observability.enabled,
        logs: { enabled: source.observability.logs.enabled, invocationLogs: source.observability.logs.invocation_logs },
        traces: source.observability.traces,
    },
    triggers: source.triggers.crons.map((schedule: string) => ({ type: 'scheduled', schedule })),
    env,
};

export default { worker };
