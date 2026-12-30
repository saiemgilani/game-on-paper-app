/**
 * 'queue-purges', 'queue-repacks', 'queue-webhooks' (ACC-2026-0458): Cloudflare Queues for three kinds of work that today run inside someone's request, or behind it
 * in the seconds a Worker gets after its answer: building a settled final's kept copy again, clearing cached pages, and
 * applying a Stripe event. This file is the sending side and the retry rules; what each job does is in jobHandlers.ts, which
 * worker.ts loads only when a batch arrives.
 *
 * Global, never per viewer, so each flag is 'off' or 'on'. A caller asks `enqueue`, and does the work itself, as it always
 * did, when the answer is false: its flag off, its queue not declared in wrangler.jsonc, or a send that failed. Queues deliver at least once, so every job must be harmless to run twice.
 */
import { env } from 'cloudflare:workers';
import type { FlagName } from '../features/flags/registry';
import { FLAGS } from '../utils/features';
import type { League } from '../utils/league';

/** A webhook job's body is pages/billing/webhook.ts's own StripeEvent: checked and parsed there, and only read there. */
export interface Jobs {
    /** `at`: not before this time, in ms. `seen`: when the copy a page found due was written (buildBasketballPack). */
    repack: { league: League; id: string; at?: number; seen?: number };
    purge: { tags: string[] };
    webhook: unknown;
}
export type JobKind = keyof Jobs;
type QueueEnv = { REPACK_QUEUE?: Queue<Jobs['repack']>; PURGE_QUEUE?: Queue<Jobs['purge']>; WEBHOOK_QUEUE?: Queue<Jobs['webhook']> };

/** Messages that ran out of retries. Nothing consumes it: they wait there to be looked at and sent again by hand. */
export const DEAD_QUEUE = 'gop-dead';
const one = { max_batch_size: 1, max_batch_timeout: 0, max_concurrency: 1, retry_delay: 60, dead_letter_queue: DEAD_QUEUE };
/**
 * Each queue as wrangler.jsonc must declare it (test/jobs.test.ts holds the two together), and how long it waits between tries:
 * `wait` seconds, doubling, at most `cap`. One consumer at a time everywhere: a rebuild holds a processor worker, a purge
 * spends a rate limit the whole site shares, and two events of one subscription must not be applied at once.
 */
export const QUEUES: Record<JobKind, { flag: FlagName; binding: keyof QueueEnv; queue: string; wait: number; cap: number; consumer: typeof one & { max_retries: number } }> = {
    // a repack's tries also go on waiting: two for a game to settle, four hours each for an NFL final whose air yards are not in yet
    repack: { flag: 'queue-repacks', binding: 'REPACK_QUEUE', queue: 'gop-repack', wait: 60, cap: 3600, consumer: { ...one, max_retries: 8 } },
    // a batch is one purge call or a few, so messages are collected for a few seconds. About 80 minutes of tries
    purge: { flag: 'queue-purges', binding: 'PURGE_QUEUE', queue: 'gop-purge', wait: 15, cap: 300, consumer: { ...one, max_batch_size: 100, max_batch_timeout: 5, max_retries: 20 } },
    // about three days, as long as Stripe itself goes on: long enough to fix a key or deploy a fix
    webhook: { flag: 'queue-webhooks', binding: 'WEBHOOK_QUEUE', queue: 'gop-webhook', wait: 60, cap: 3600, consumer: { ...one, max_retries: 77 } },
};
/** The most a message can be delayed (Queues). */
export const MAX_DELAY_S = 86_400;
/** a page or Stripe waits no longer than this for a send; one that lands later anyway is a job done twice */
const SEND_WAIT_MS = 2000;

export const jobsOn = (kind: JobKind): boolean => (FLAGS[QUEUES[kind].flag] as string) === 'on' && !!(env as QueueEnv)[QUEUES[kind].binding];

/** Hand a job to its queue. False: it was not taken, and the caller does the work itself. Never throws. */
export async function enqueue<K extends JobKind>(kind: K, body: Jobs[K], delaySeconds = 0): Promise<boolean> {
    if (!jobsOn(kind) || !Number.isFinite(delaySeconds)) return false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            ((env as QueueEnv)[QUEUES[kind].binding] as Queue<Jobs[K]>).send(body, { delaySeconds: Math.min(MAX_DELAY_S, Math.max(0, Math.ceil(delaySeconds))) }),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`took over ${SEND_WAIT_MS} ms`)), SEND_WAIT_MS); }),
        ]);
        return true;
    } catch (e) {
        console.error(`${kind} job not queued, doing it here: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    } finally { clearTimeout(timer); }
}

/**
 * Ask for one game's copy to be built, once in `forSeconds`: every location's page of a game asks, and if that game can't be
 * built each message would go through all its tries, one after another, ahead of every other game's. The mark is a KV key, so a
 * few that ask within the same minute still send; those find the copy fresh. True: it is asked for. Never throws.
 */
export async function askRepack(body: Jobs['repack'], forSeconds: number, delaySeconds = 0): Promise<boolean> {
    if (!jobsOn('repack')) return false;
    const key = `repack-asked:${body.league}:${body.id}`;
    // The marker is advisory. A missing binding, a synchronous failure, or
    // a corrupted value must not suppress the only request for this game.
    try {
        if (await env.ESPN_API_CACHE?.get(key) === '1') return true;
    } catch { /* try the queue without a marker */ }
    if (!(await enqueue('repack', body, delaySeconds))) return false;
    try {
        if (Number.isFinite(forSeconds)) {
            await env.ESPN_API_CACHE?.put(key, '1', { expirationTtl: Math.max(60, Math.ceil(forSeconds)) });
        }
    } catch { console.warn(key + ' not kept'); }
    return true;
}

/** What a job came to: done, `wait` seconds before it can be done, or why it failed (it is tried again). */
export type Outcome = 'done' | { wait: number; why: string } | { error: string };
/** One outcome for each body, in order. A handler that throws has failed every one. */
export type JobHandlers = { [K in JobKind]: (bodies: Jobs[K][]) => Promise<Outcome[]> };

/** A failure is reported on this try and when the last one is spent: soon enough to act on, and once more when nothing will try again. */
export const REPORT_AT = 5;

/** The Worker's queue handler: runs a batch and answers each message by itself, so one failure never repeats the others. */
export async function runJobs(batch: MessageBatch, handlers: JobHandlers, report: (message: string) => Promise<void>): Promise<void> {
    const kind = (Object.keys(QUEUES) as JobKind[]).find((k) => QUEUES[k].queue === batch.queue);
    if (!kind) throw new Error(`no job reads the queue ${batch.queue}`);
    const { wait, cap, consumer } = QUEUES[kind];
    const run = handlers[kind] as (bodies: unknown[]) => Promise<Outcome[]>;
    let outcomes: Outcome[];
    try {
        outcomes = await run(batch.messages.map((m) => m.body));
    } catch (e) {
        outcomes = batch.messages.map(() => ({ error: e instanceof Error ? e.message : String(e) }));
    }
    const reports = new Set<string>();
    batch.messages.forEach((m, i) => {
        const result = outcomes[i];
        const o = result && typeof result === 'object' && 'wait' in result && !Number.isFinite(result.wait)
            ? { error: 'invalid retry delay' } : result ?? { error: 'no outcome' };
        if (o === 'done') return m.ack();
        // a wait spends a try too, and the last one ends in the dead-letter queue: say so
        if ('wait' in o && m.attempts > consumer.max_retries) reports.add(`${kind} job given up after ${m.attempts} tries, kept in ${DEAD_QUEUE}: ${o.why}`);
        if ('wait' in o) return m.retry({ delaySeconds: Math.min(MAX_DELAY_S, Math.max(1, Math.ceil(o.wait))) });
        console.warn(`${kind} job failed, try ${m.attempts} of ${consumer.max_retries + 1}: ${o.error}`);
        if (m.attempts > consumer.max_retries) reports.add(`${kind} job given up after ${m.attempts} tries, kept in ${DEAD_QUEUE}: ${o.error}`);
        else if (m.attempts === REPORT_AT) reports.add(`${kind} job failed on try ${REPORT_AT} and is still being tried: ${o.error}`);
        m.retry({ delaySeconds: Math.min(cap, wait * 2 ** (m.attempts - 1)) });
    });
    if (kind === 'purge' && batch.messages.length) {
        // Report only observed deliveries. This is neither the full queue depth
        // nor evidence that a fresh page has been served after a successful purge.
        const now = Date.now();
        let acknowledged = 0, recovered = 0, exhausted = 0, oldestSeconds: number | null = null;
        batch.messages.forEach((message, i) => {
            if (outcomes[i] === 'done') {
                acknowledged++;
                if (message.attempts > 1) recovered++;
            } else if (message.attempts > consumer.max_retries) exhausted++;
            if (!(message.timestamp instanceof Date)) return;
            const sent = message.timestamp.getTime();
            if (Number.isFinite(sent) && sent <= now) {
                oldestSeconds = Math.max(oldestSeconds ?? 0, Math.floor((now - sent) / 1000));
            }
        });
        // The consumer build can differ from the publisher after a retry.
        // Include only a deployment ID, never arbitrary environment values.
        const version = (env as { APP_VERSION?: string }).APP_VERSION;
        const consumerBuild = typeof version === 'string' && /^[a-f0-9]{40}-\d+$/.test(version) ? version : null;
        console.info('purge-batch', { observedAtMs: now, consumerBuild, acknowledged, recovered, exhausted, oldestSeconds,
            retrying: batch.messages.length - acknowledged - exhausted });
    }
    // one row for each different failure, not one for each message of a batch
    await Promise.all([...reports].map(report));
}
