/** What each queued job does (resources/jobs.ts). Loaded by worker.ts's queue handler when a batch arrives, never by a page. */
import { applyEvent, type StripeEvent } from '../pages/billing/webhook';
import { gamePurgeTags, purgeInCalls, type WorkersPurge } from '../pages/admin/api/purge-game';
import { isBasketball, LEAGUES } from '../utils/league';
import { buildBasketballPack } from './basketballPack';
import { enqueue, type JobHandlers, type Jobs, type Outcome } from './jobs';
import { buildSettledPack, type PackLeague } from './python';

/** Four hours: a job's tries then reach past the next night's file, and end within the four days a message is kept. */
const AIR_YARDS_RETRY_S = 4 * 60 * 60;

// Old messages and manual dead-letter replays cross a runtime boundary.
// Validate before touching the processor or forwarding a partial tag list.
function validRepack(job: Jobs['repack']): boolean {
    return typeof job?.league === 'string' && Object.hasOwn(LEAGUES, job.league)
        && typeof job.id === 'string' && /^[1-9]\d*$/.test(job.id) && Number.isSafeInteger(Number(job.id))
        && [job.at, job.seen].every(t => t === undefined || (Number.isSafeInteger(t) && t >= 0));
}

function validPurge(job: Jobs['purge']): boolean {
    return Array.isArray(job?.tags) && job.tags.length > 0
        && job.tags.every(tag => typeof tag === 'string' && tag.length > 0 && !/\s/.test(tag));
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `purge`: a tag purge of the site's pages, run inside its own entrypoint (worker.ts Site), the only place one reaches them. */
export function jobHandlers(purge: WorkersPurge): JobHandlers {
    async function repack({ league, id, at = 0, seen }: Jobs['repack']): Promise<Outcome> {
        const left = (at - Date.now()) / 1000;
        if (left > 0) return { wait: left, why: `${league} game ${id}: not settled yet` };
        // football's is built only when this processor has not written one; a basketball page asked because its copy is due
        const r = isBasketball(league) ? await buildBasketballPack(league, id, true, false, seen) : await buildSettledPack(league as PackLeague, id);
        if (r.state === 'fresh') return 'done'; // an earlier message, a visit or the bulk builder got there
        if (r.state !== 'built') {
            // no later try changes ESPN's word: a game called off or still open is not a job that failed
            if (r.error?.startsWith('not a settled final')) { console.warn(`${league} game ${id}: ${r.error}`); return 'done'; }
            // nor will one put a good copy in place of the one that stays (basketballPack.ts keepFinal)
            if (r.error?.startsWith("the Data API's rows no longer pass the gate")) { console.warn(`${league} game ${id}: ${r.error}`); return 'done'; }
            // the NFL's file is rebuilt nightly and can trail by days: not a job that failed either
            if (r.error?.startsWith("waiting for the NFL's air yards")) return { wait: AIR_YARDS_RETRY_S, why: `${league} game ${id}: ${r.error}` };
            return { error: `${league} game ${id}: ${r.error ?? r.state}` };
        }
        // The game's pages were drawn from what was there before. A purge that fails is not worth a second build: the page asked
        // for this one, so it is held an hour or until the game settles and turns over by itself (its share card waits for a purge).
        const tags = gamePurgeTags(league, id);
        if (!(await enqueue('purge', { tags }))) {
            const failed = await purgeInCalls(purge, tags, []);
            if (failed.size) console.warn(`${league} game ${id}: built, its pages not cleared: ${[...failed.values()][0]}`);
        }
        return 'done';
    }
    return {
        repack: async (bodies) => {
            const out: Outcome[] = [];
            for (const b of bodies) {
                if (!validRepack(b)) {
                    out.push({ error: 'invalid rebuild request' });
                    continue;
                }
                try { out.push(await repack(b)); }
                catch { out.push({ error: b.league + ' game ' + b.id + ': rebuild interrupted' }); }
            }
            return out;
        },
        // every message's tags in as few calls as they fit: calls are what is limited
        purge: async (bodies) => {
            const failed = await purgeInCalls(purge, [...new Set(bodies.filter(validPurge).flatMap((b) => b.tags))], []);
            return bodies.map((b) => {
                if (!validPurge(b)) return { error: 'invalid purge request' };
                const tag = b.tags.find((t) => failed.has(t));
                return tag ? { error: failed.get(tag)! } : 'done';
            });
        },
        // the route checked the signature and parsed it; the event is applied as if Stripe were still waiting
        webhook: async (bodies) => {
            const out: Outcome[] = [];
            for (const b of bodies) out.push(await applyEvent(b as StripeEvent).then(() => 'done' as const, (e) => ({ error: `${(b as StripeEvent).type} ${(b as StripeEvent).id}: ${text(e)}` })));
            return out;
        },
    };
}
