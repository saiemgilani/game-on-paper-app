// A final must agree with the schedule. Order by the repaired index while
// joining win probabilities by the original play number, never by array position.
export function verifyFinal(game, plays, probabilities, baseline) {
    const validScore = n => Number.isInteger(n) && n >= 0;
    const fail = reason => ({ passed: false, reason });
    if (game?.status_type_completed !== true || !validScore(game.home_score) || !validScore(game.away_score)) return fail('not a scored final');
    if (!plays.length || plays.length !== probabilities.length) return fail('incomplete play coverage');
    if (baseline.length !== plays.length) return fail('baseline length changed');
    const prior = new Map(baseline.map(r => [r.game_play_number, r]));
    const wp = new Map(probabilities.map(r => [r.game_play_number, r.home_win_prob]));
    const numbers = new Set(), order = new Set();
    for (const row of plays) {
        const n = row.game_play_number;
        if (!validScore(n) || numbers.has(n) || !validScore(row.order_index) || order.has(row.order_index)) {
            return fail('invalid or repeated play key');
        }
        if (!validScore(row.home_score) || !validScore(row.away_score)) return fail('missing score');
        const original = prior.get(n);
        if (!original || original.home_score !== row.home_score || original.away_score !== row.away_score) {
            return fail('baseline play changed');
        }
        const p = wp.get(n);
        if (!Number.isFinite(p) || p < 0 || p > 1) return fail('invalid or missing play probability');
        numbers.add(n);
        order.add(row.order_index);
    }
    const sorted = [...plays].sort((a, b) => a.order_index - b.order_index);
    const last = sorted.at(-1);
    if (game.home_score !== last.home_score || game.away_score !== last.away_score) return fail('final score mismatch');
    // Any remaining decrease in these control games needs review, even a scorer correction.
    const decreases = rows => rows.filter((r, i) => i && (r.home_score < rows[i-1].home_score || r.away_score < rows[i-1].away_score)).length;
    const before = decreases([...plays].sort((a, b) => a.game_play_number - b.game_play_number));
    const after = decreases(sorted);
    return { passed: after === 0, rows: plays.length, before, after,
        ...(after ? { reason: 'score decreases after ordering' } : {}) };
}

// A corrected play projection can go live before the season products rebuild.
// Require the deltas to follow that order, joined by the original play key.
export function orderedCurve(game, plays, probabilities) {
    const wp = new Map(probabilities.map(row => [row.game_play_number, row]));
    const rows = [...plays].sort((a, b) => a.order_index - b.order_index).map(row => wp.get(row.game_play_number));
    if (!rows.length || game.home_score === game.away_score) return false;
    if (rows.at(-1)?.home_win_prob !== Number(game.home_score > game.away_score)) return false;
    return rows.every((row, i) => Number.isFinite(row?.home_win_prob) && (i === 0 ||
        (Number.isFinite(row.wp_delta) &&
         Math.abs(row.home_win_prob - rows[i - 1].home_win_prob - row.wp_delta) <= 1e-6)));
}

// Check the derived story independently. These four controls all use the
// largest absolute home WP change, including the opening prior adjustment.
export function matchesStory(game, probabilities, summaries, periods, moments) {
    if (summaries?.length !== 1 || moments?.length !== 1 || !periods?.length) return false;
    const [summary] = summaries, [moment] = moments;
    if (summary.periods_agree !== true || summary.n_periods !== periods.length ||
        summary.home_score !== game.home_score || summary.away_score !== game.away_score) return false;
    let home = 0, away = 0;
    for (const [i, p] of [...periods].sort((a, b) => a.period - b.period).entries()) {
        if (p.period !== i + 1 || ![p.home_pts, p.away_pts].every(n => Number.isInteger(n) && n >= 0)) return false;
        home += p.home_pts;
        away += p.away_pts;
        if (home !== p.home_cum || away !== p.away_cum) return false;
    }
    if (home !== game.home_score || away !== game.away_score) return false;
    if (moment.rule !== 'max_abs_wpa' || !Number.isFinite(moment.wpa) || !probabilities.length ||
        !probabilities.every(r => Number.isFinite(r.wp_delta))) return false;
    const largest = Math.max(...probabilities.map(r => Math.abs(r.wp_delta)));
    return Math.abs(largest - Math.abs(moment.wpa)) <= 1e-6 &&
        probabilities.some(r => r.game_play_number === moment.order && Math.abs(r.wp_delta - moment.wpa) <= 1e-6);
}
