// Both workers share a start interval and a cooldown. Without pacing a fast
// runner can exhaust a minute's allowance before reaching the last league.
export function dataReadPacer() {
    let next = 0;
    let remaining = 120_000;
    return {
        get stopped() { return remaining < 0; },
        async start() {
            while (remaining >= 0) {
                const now = Date.now();
                if (now >= next) {
                    next = now + 200;
                    return true;
                }
                // A second worker may receive a 429 while this worker sleeps.
                await new Promise(resolve => setTimeout(resolve, next - now));
            }
            return false;
        },
        limited(header, fallbackMs) {
            const now = Date.now();
            const delay = /^\d+$/.test(header ?? '') ? Number(header) * 1000 : Date.parse(header ?? '') - now;
            const resume = now + (delay > 0 ? delay : fallbackMs);
            // Charge only additional time for simultaneous throttles. If the
            // server asks for longer, stop instead of retrying prematurely.
            remaining -= Math.max(0, resume - Math.max(now, next));
            next = Math.max(next, resume);
        },
    };
}
