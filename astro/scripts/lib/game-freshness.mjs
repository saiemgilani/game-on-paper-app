import { isChallenge } from './flag-evidence-checks.mjs';

// Retain only the public game state. Team order in the summary can be home first.
export function gameState(summary, id) {
    const game = summary?.header?.competitions?.[0];
    const score = side => game?.competitors?.find(team => team.homeAway === side)?.score;
    const away = score('away'), home = score('home');
    const state = game?.status?.type?.state;
    if (String(game?.id) !== id || !['post', 'in'].includes(state) || !/^\d+$/.test(away) || !/^\d+$/.test(home)) return null;
    const { displayClock: clock, period } = game.status;
    if (state === 'in' && (!Number.isInteger(period) || period < 1 || typeof clock !== 'string' || !clock.trim())) return null;
    return { state, away: Number(away), home: Number(home), clock, period };
}

// A scoreboard listing is only a discovery hint. Check the summary on both sides of the visits.
export function liveGameIds(scoreboard) {
    if (!Array.isArray(scoreboard?.events) ||
        scoreboard.events.some(event => !['pre', 'in', 'post'].includes(event?.status?.type?.state))) return null;
    const ids = scoreboard.events.filter(event => event?.status?.type?.state === 'in').map(event => String(event.id));
    if (ids.some(id => !/^\d{9}$/.test(id))) return null;
    return [...new Set(ids)];
}

export function pageSample({ status, headers, body }, path = '') {
    const challenged = isChallenge({ status, headers, body });
    const info = { status, challenged, age: headers.age ?? null, cache: headers['cf-cache-status'] ?? null };
    if (challenged || status !== 200) return info;
    // A 200 rewrite or a different game with the same score must not clear the requested route.
    if (path && !body.includes(`<link rel="canonical" href="https://gameonpaper.com${path}"`)) return info;
    const scores = path.startsWith('/nba/')
        ? body.match(/<title>[^<]*? (\d+) at [^<]*? (\d+) \| Game on Paper<\/title>/)
        : body.match(/<title>[^<]*? (\d+), [^<]*? (\d+) \|[^<]*Game on Paper<\/title>/);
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
    if (pages[0].version !== pages[1].version) return 'build changed';
    return 'scores match';
}
