import { isChallenge } from './flag-evidence-checks.mjs';

// Retain only the public game state. Team order in the summary can be home first.
export function gameState(summary, id) {
    const game = summary?.header?.competitions?.[0];
    const score = side => game?.competitors?.find(team => team.homeAway === side)?.score;
    const away = score('away'), home = score('home');
    const state = game?.status?.type?.state;
    if (String(game?.id) !== id || !['post', 'in'].includes(state) || !/^\d+$/.test(away) || !/^\d+$/.test(home)) return null;
    return { state, away: Number(away), home: Number(home), clock: game.status.displayClock, period: game.status.period };
}

export function pageSample({ status, headers, body }) {
    const challenged = isChallenge({ status, headers, body });
    const info = { status, challenged, age: headers.age ?? null, cache: headers['cf-cache-status'] ?? null };
    if (challenged || status !== 200) return info;
    const scores = body.match(/<title>[^<]*? (\d+), [^<]*? (\d+) \|[^<]*Game on Paper<\/title>/);
    const version = body.match(/App version:\s*([a-f0-9]{40}-\d+)/)?.[1] ?? null;
    return { ...info, version, ...(scores && { away: Number(scores[1]), home: Number(scores[2]) }) };
}

export function compareGame(before, after, pages) {
    if (pages.some(p => p.challenged)) return 'challenged';
    if (!before || !after || pages.length !== 2) return 'unknown';
    if (before.state !== after.state || before.away !== after.away || before.home !== after.home ||
        before.period !== after.period || before.clock !== after.clock) return 'state changed';
    if (pages.some(p => p.status !== 200 || p.away == null || p.home == null)) return 'unmeasured';
    if (pages.some(p => p.away !== before.away || p.home !== before.home)) return 'score mismatch';
    return 'scores match';
}
