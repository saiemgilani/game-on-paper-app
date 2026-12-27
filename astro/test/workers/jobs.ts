// The Worker test/jobs.test.ts runs: resources/jobs.ts sending and running real queues, with stand-ins for what the jobs do. A second
// Worker on the dead-letter queue says what landed there.
import { FLAGS } from '../../src/utils/features';
import { DEAD_QUEUE, enqueue, QUEUES, runJobs, type JobKind, type Outcome } from '../../src/resources/jobs';

const ran: { kind: string; bodies: any[] }[] = [];
const reports: string[] = [];
const note = (kind: string, outcome: (b: any) => Outcome) => async (bodies: any[]) => { ran.push({ kind, bodies }); return bodies.map(outcome); };

export default {
    async fetch(request) {
        for (const { flag } of Object.values(QUEUES)) Object.assign(FLAGS, { [flag]: 'on' });
        const url = new URL(request.url);
        if (url.pathname === '/ran') return Response.json({ ran, reports });
        return Response.json(await enqueue(url.pathname.slice(1) as JobKind, await request.json()));
    },
    async queue(batch) {
        if (batch.queue === DEAD_QUEUE) { ran.push({ kind: 'dead', bodies: batch.messages.map((m) => m.body) }); return; }
        await runJobs(batch, {
            repack: note('repack', () => 'done'), purge: note('purge', (b) => (b.tags[0] === 'bad' ? { error: 'refused' } : 'done')), webhook: note('webhook', () => 'done'),
        }, async (m) => { reports.push(m); });
    },
} satisfies ExportedHandler;
