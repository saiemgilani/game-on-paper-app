// Private, read-only cross-check. No source URL is ever requested. Only
// aggregate counts leave the process, even on invalid or contradictory input.
const id = value => typeof value === 'string' && /^[1-9]\d{0,14}$/.test(value);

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
        if (a.id === b.id || a.score === b.score || winnerId !== (a.score > b.score ? a.id : b.id)
            || books.has(key)) throw new Error('Ambiguous gamebook entry');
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
