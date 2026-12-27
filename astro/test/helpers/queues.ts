// One queue's flag on, with a queue that keeps what it is sent, for the tests of each caller (resources/jobs.ts). `env` is the
// `cloudflare:workers` env the test's modules see, memKV's unless the test has its own. Call off() after each test.
import { QUEUES, type JobKind } from '../../src/resources/jobs';
import { FLAGS } from '../../src/utils/features';
import { memEnv } from './memKV';

const flag = (kind: JobKind, state: 'on' | 'off') => { (FLAGS as Record<string, string>)[QUEUES[kind].flag] = state; };
const set: [Record<string, any>, string][] = [];
export const queues = {
    flag,
    on(kind: JobKind, env: Record<string, any> = memEnv, taken = true) {
        const sent: { body: any; delay: number }[] = [];
        flag(kind, 'on');
        env[QUEUES[kind].binding] = { send: async (body: any, o: { delaySeconds: number }) => { if (!taken) throw new Error('queue down'); sent.push({ body: JSON.parse(JSON.stringify(body)), delay: o.delaySeconds }); } };
        set.push([env, QUEUES[kind].binding]);
        return sent;
    },
    off() { for (const kind of Object.keys(QUEUES) as JobKind[]) flag(kind, 'off'); for (const [env, name] of set.splice(0)) delete env[name]; },
};
