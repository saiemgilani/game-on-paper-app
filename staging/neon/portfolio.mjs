// Trusted offline import. Source records come from the complete purchase
// journal, never from a flattened, user-visible entitlement.
export async function loadPortfolios(sql, run, records) {
    if (!Array.isArray(records) || !records.length || new Set(records.map(r => r.actor)).size !== records.length) {
        throw new Error('Invalid grant manifest');
    }
    for (const { actor, name, day, used, grants } of records) {
        if (typeof actor !== 'string' || typeof name !== 'string' || typeof day !== 'string'
            || !/^fixture-[a-f0-9]{32}$/.test(actor) || !/^Synthetic [A-Z]{1,8}$/.test(name)
            || !Number.isInteger(used) || used < 0 || used > 100
            || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
            || !new Date(day).toISOString().startsWith(day) || day > new Date().toISOString().slice(0, 10)
            || !Array.isArray(grants) || grants.length !== new Set(grants.map(g => g.source)).size
            || grants.some(g => typeof g.source !== 'string' || g.source.split(':')[1] !== actor)) throw new Error('Invalid grant manifest');
    }
    await sql.transaction(tx => [
        tx`insert into gop_stage.runs values(${run},'loading')`,
        ...records.map(r => tx`insert into gop_stage.accounts(run,subject,profile,day,used,grant_mode)
            values(${run},${r.actor},${JSON.stringify({ name: r.name })},${r.day},${r.used},true)`),
        // Invisible outside this transaction until every purchase has been validated.
        tx`update gop_stage.runs set phase='active' where id=${run}`,
        ...records.flatMap(r => [...r.grants].sort((x, y) => Number(!!x.parent) - Number(!!y.parent))
            .map(g => tx`select gop_stage.import_grant(${run},${r.actor},${JSON.stringify(g)}::jsonb)`)),
    ]);
}

// One trusted dispatcher for the whole rehearsal. Keep one of three billing
// connections in reserve and reject excess work without retrying a write.
export function grantDispatcher() {
    let active = 0;
    const queue = [];
    function pump() {
        while (active < 2 && queue.length) {
            const { send, resolve, reject } = queue.shift();
            active++;
            Promise.resolve().then(send).then(resolve, reject).finally(() => {
                active--;
                pump();
            });
        }
    }
    return send => new Promise((resolve, reject) => {
        if (queue.length >= 4) throw new Error('Grant queue full');
        queue.push({ send, resolve, reject });
        pump();
    });
}
