// Opt-in finite rehearsal. Never imported by the HTTP Worker.
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { client, drainBilling } from './database.mjs';

export async function schedule({ ticks, poll, wait = sleep, emit = console.log }) {
    if (!Number.isInteger(ticks) || ticks < 1 || ticks > 120) throw new Error('Invalid tick count');
    let failed = false;
    for (let tick = 1; tick <= ticks; tick++) {
        if (tick > 1) await wait(1000);
        let results;
        try {
            results = await poll();
        } catch {
            // Never log the database error or replay an ambiguous operation.
            failed = true;
            emit({ tick, unavailable: true });
            continue;
        }
        const rejected = results.filter(status => status !== 200 && status !== 201).length;
        failed ||= rejected > 0;
        emit({ tick, processed: results.length, rejected });
    }
    return !failed;
}

async function main(env) {
    const { GOP_STAGE_PROJECT: project, GOP_STAGE_BRANCH: branch, GOP_STAGE_RUN: RUN,
        GOP_STAGE_HOST: HOST, GOP_STAGE_BILLING: BILLING } = env;
    if (env.GOP_STAGE_MODE !== 'synthetic' || !project || !branch ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(RUN)) throw new Error('Missing target');
    const sql = client(HOST, 'gop_billing11', BILLING);
    const [row] = await sql`select current_setting('neon.project_id')=${project}
        and current_setting('neon.branch_id')=${branch}
        and current_user='gop_billing11' and to_regnamespace('sdv_access') is null as ok`;
    if (!row.ok) throw new Error('Wrong staging target');
    return schedule({
        ticks: Number(env.GOP_STAGE_TICKS),
        poll: () => drainBilling({ HOST, RUN, BILLING }, 4),
        emit: event => console.log(JSON.stringify(event)),
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        if (!await main(process.env)) process.exitCode = 1;
    } catch {
        console.error('Staging billing runner unavailable');
        process.exitCode = 1;
    }
}
