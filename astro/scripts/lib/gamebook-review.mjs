// Private, read-only cross-check. No source URL is ever requested. Only
// aggregate counts leave the process, even on invalid or contradictory input.
const id = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value);

// Some school books supply a line score. Verify the transcription before
// comparing the final. Overtime periods must be present for both teams.
function validPeriods(league, teams) {
    if (!teams.some(t => Object.hasOwn(t, 'periods'))) return true;
    const regulation = league === 'mbb' ? 2 : 4;
    const [a, b] = teams.map(t => t.periods);
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length < regulation) return false;
    let margin = 0;
    for (let i = 0; i < a.length; i++) {
        if (i >= regulation && margin !== 0) return false;
        if (![a[i], b[i]].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
        margin += a[i] - b[i];
    }
    return teams.every(t => t.periods.reduce((sum, n) => sum + n, 0) === t.score);
}

export function gamebookIndex(rows, leagues) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 500) throw new Error('Invalid gamebook list');
    const books = new Map();
    for (const row of rows) {
        const { league, gameId, teams, source, winnerId } = row ?? {};
        if (!leagues.has(league) || !id(gameId) || typeof source !== 'string' || !source.trim()
            || !Array.isArray(teams) || teams.length !== 2 || !teams.every(t => id(t?.id)
                && Number.isSafeInteger(t.score) && t.score >= 0)) throw new Error('Invalid gamebook entry');
        const [a, b] = teams;
        const key = league + '/' + gameId;
        if (!validPeriods(league, teams) || a.id === b.id || a.score === b.score || winnerId !== (a.score > b.score ? a.id : b.id)
            || books.has(key)) throw new Error('Ambiguous gamebook entry');
        // An optional opposing school result is corroboration only. Never
        // use it to replace an incomplete book or identify a private game.
        if (Object.hasOwn(row, 'confirmation')) {
            const other = row.confirmation;
            if (typeof other?.source !== 'string' || !other.source.trim() || other.source.trim() === source.trim()
                || !Array.isArray(other.teams) || other.teams.length !== 2
                || !teams.every(t => other.teams.some(c => c?.id === t.id && c.score === t.score)))
                throw new Error('Conflicting gamebook confirmation');
        }
        books.set(key, teams);
    }
    return books;
}

export function gamebookReview(books, league, gameId, competitors) {
    const teams = books.get(league + '/' + gameId);
    if (!teams) return 'missing';
    // reviewFinal already verified a public final. A home/away designation
    // change must not transfer either team's points to the other.
    return teams.every(t => competitors.some(c => t.id === c.team.id && t.score === Number(c.score)))
        ? 'agreed' : 'conflicting';
}
